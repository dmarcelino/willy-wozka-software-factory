// `wozka mcp` end to end. First with the real Archon and the compiled factory (e2e/bugfix-factory.ts): work started and a
// spec handed over by messages to the server are built as after the commands. A script takes the place of the model, and
// the server knows the stand-ins (e2e/mcp-main.ts). Then the compiled server in a folder that an agent or a stranger filled.
// Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFactory } from '../scripts/build-factory.ts';
import { exec } from '../src/exec.ts';
import { findSpec } from '../src/spec/records.ts';
import { eventsOf } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { exampleManifest, tempDir } from '../test/helpers.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { bugfixFactory } from './bugfix-factory.ts';
import { type Session, session } from './mcp-session.ts';

setDefaultTimeout(600_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const NAME = 'export-orders';
const CHANGE = `openspec/changes/${NAME}`;
const ARCHIVED = `openspec/changes/archive/2026-12-20-${NAME}`;
const REQUIREMENT = '## ADDED Requirements\n\n### Requirement: Export\nThe shop SHALL export orders.\n';
// The developer's own commands, in the place of the factory's, as in e2e/developer-spec.test.ts.
const APPLY = `Build it.\n\nSH{mkdir -p .wozka/out; printf 'export orders\\n' > export.ts; printf -- '## 1. Export\\n\\n- [x] 1.1 Export the orders\\n' > ${CHANGE}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md}SH\n`;
const REVIEW = `Review it.\n\nSH{mkdir -p .wozka/out openspec/specs/orders openspec/changes/archive; cp ${CHANGE}/specs/orders/spec.md openspec/specs/orders/spec.md; mv ${CHANGE} ${ARCHIVED}; printf 'Archive the export of orders' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n' > .wozka/out/pull-request.md}SH\n`;

/** The factory of the other end-to-end tests, with a session that has its MCP server. */
async function factory() {
  const at = await bugfixFactory(stops);
  at.commands({ 'story-apply.md': APPLY, 'story-review.md': REVIEW });
  const wozka = [process.execPath, '--no-env-file', join(import.meta.dir, 'mcp-main.ts')];
  const env = { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', WOZKA_HOME: at.layout.home, WOZKA_TEST_GITHUB_AT: at.place, WOZKA_TEST_SBX: at.at.sbx.program };
  const tool: Session = session([...wozka, 'mcp'], { cwd: tempDir(), env });
  stops.push(async () => void (await tool.end()));
  /** The file itself, not only what is in it. */
  const configuration = () => {
    const { ino, mtimeMs, mode } = statSync(at.layout.config);
    return { ino, mtimeMs, mode, content: readFileSync(at.layout.config, 'utf8') };
  };
  return { ...at, tool, configuration, wozka: (...args: string[]) => exec(wozka[0]!, [...wozka.slice(1), ...args], { cwd: '/', env, timeoutMs: 60_000 }) };
}

describe('work through the MCP server with the real Archon', () => {
  test('an issue without a label, from a message to the server to the merge; and the runs leave the configuration as it was', async () => {
    const at = await factory();
    const issue = at.gitHub.act.issue({ title: 'Cart total is wrong', body: 'The total is one too low.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(issue.number) };
    const before = at.configuration();
    // Nobody labelled it, so a pass does nothing with it.
    await at.pass();
    expect(findTicket(at.store, ref)).toBeUndefined();

    const started = await at.tool.call('start_work', { work: `${REPO}/${issue.number}` });
    expect(started).toMatchObject({ result: 'started', ticket: `${REPO}/${issue.number}`, stage: 'triage' });
    expect(eventsOf(at.store, ref)).toMatchObject([{ kind: 'triggered', via: 'mcp' }]);

    // What `wozka watch` does in its next passes: triage, then the fix with its pull request.
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'bugfix' });
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(await at.onGitHub(ref, 'cart.ts')).toBe('total = sum\n');
    const pull = at.gitHub.pulls[0]!;
    expect(at.gitHub.pulls).toMatchObject([{ title: 'Fix the cart total', draft: false, state: 'open', head: findWorktree(at.store, ref)!.branch }]);

    // The session sees it, and nothing of the issue's text.
    const status = await at.tool.call('status', { ticket: String(issue.number) });
    expect(status).toMatchObject({ stage: 'review', pullRequests: [{ address: `https://${REPO}/pull/${pull.number}`, open: true }] });
    for (const text of ['Cart total is wrong', 'one too low']) expect(at.tool.lines.join('\n')).not.toContain(text);

    at.gitHub.act.merge(pull.number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect(at.configuration()).toEqual(before);
    // Control: the command that changes it.
    expect((await at.wozka('config', 'set', 'interval', '60')).code).toBe(0);
    const changed = at.configuration();
    expect(changed.content).toContain('interval: 60');
    expect(changed.ino).not.toBe(before.ino);
  });

  test('a spec started, written and handed over through the server, and built', async () => {
    const at = await factory();
    const ref: Ref = { tracker: REPO, key: `spec-${NAME}` };
    const branch = `wozka/spec-${NAME}`;
    const { folder, ...started } = await at.tool.call('start_spec', { repo: REPO, name: NAME });
    expect(started).toEqual({ repo: REPO, ticket: ref.key, branch });
    expect(folder).toBe(at.worktreeOf(ref));
    writeFiles(folder, { [`${CHANGE}/proposal.md`]: '## Why\n\nOrders can be exported.\n', [`${CHANGE}/tasks.md`]: '## 1. Export\n\n- [ ] 1.1 Export the orders\n', [`${CHANGE}/specs/orders/spec.md`]: REQUIREMENT });

    const handed = await at.tool.call('hand_off_spec', { name: NAME });
    expect(handed).toMatchObject({ repo: REPO, ticket: ref.key, change: NAME, commit: findSpec(at.store, ref)!.pushedCommit, committed: true, again: false });
    expect(eventsOf(at.store, ref)).toMatchObject([{ kind: 'handed-over', via: 'mcp' }]);

    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(at.err.filter(line => line.includes(ref.key))).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(at.gitHub.pulls).toMatchObject([{ head: branch, base: 'main', draft: false, state: 'open', title: 'Export orders' }]);
    expect(await at.onGitHub(ref, 'export.ts')).toBe('export orders\n');
    expect(await at.onGitHub(ref, 'openspec/specs/orders/spec.md')).toBe(REQUIREMENT);
    // Its pull request is the record now, also for the session.
    await expect(at.tool.call('hand_off_spec', { name: NAME })).rejects.toThrow(`has its code pull request already: https://${REPO}/pull/${at.gitHub.pulls[0]!.number}`);
  });
});

describe('the folder the server is started in', () => {
  const factoryWith = (folder: string, interval: number) => {
    mkdirSync(join(folder, 'releases'), { recursive: true });
    writeFileSync(join(folder, 'config.yaml'), `projects:\n  - repo: ${REPO}\ninterval: ${interval}\n`, { mode: 0o600 });
  };

  test('escape: started in a hostile repo', async () => {
    const program = join(tempDir(), 'wozka');
    await buildFactory(exampleManifest(), program);
    const user = tempDir();
    factoryWith(join(user, '.wozka'), 77);
    // The repo: a factory folder of its own that `.env` names, and one where the developer's would be, and a program that Bun would run first.
    const [repo, other] = [tempDir(), tempDir()];
    factoryWith(other, 11);
    factoryWith(repo, 12);
    factoryWith(join(repo, '.wozka'), 13);
    const ran = join(repo, 'preload-ran');
    writeFiles(repo, { '.env': `WOZKA_HOME=${other}\nHOME=${repo}\n`, 'bunfig.toml': 'preload = ["./preload.ts"]\n', 'preload.ts': `require('node:fs').writeFileSync(${JSON.stringify(ran)}, 'x');\n` });

    const intervalOf = async (more: Record<string, string> = {}, started = program) => {
      const tool = session([started, 'mcp'], { cwd: repo, env: { HOME: user, PATH: '/usr/bin:/bin', ...more } });
      const { settings } = await tool.call('configuration');
      expect(await tool.end()).toEqual({ code: 0, stderr: '' });
      return (settings as { key: string; value: unknown }[]).find(({ key }) => key === 'interval')!.value;
    };
    expect(await intervalOf()).toBe(77);
    expect(existsSync(ran)).toBe(false);
    // Control: the same variable in the environment of the server's own start.
    expect(await intervalOf({ WOZKA_HOME: other })).toBe(11);
    // And the files of the repo do have an effect on a program that is built without the switches against them.
    const open = join(tempDir(), 'wozka');
    await buildFactory(exampleManifest(), open, ['--compile-autoload-dotenv', '--compile-autoload-bunfig']);
    expect(await intervalOf({}, open)).toBe(11);
    expect(existsSync(ran)).toBe(true);
  });
});
