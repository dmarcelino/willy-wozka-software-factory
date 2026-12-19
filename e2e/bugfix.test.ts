// The factory's workflow `bugfix` with the real Archon and the compiled factory: the poller against the stand-in for
// GitHub, the dispatcher of `wozka watch`, and a script in the place of the model (test/stand-in-claude.py), which the
// developer's own commands give it. The workflow itself is the factory's: docs/workflows.md. Needs no Docker and uses no
// model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { claudeProgram } from '../src/layout.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { latestRun } from '../src/state/runs.ts';
import { findThread } from '../src/state/threads.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { TOKEN } from '../test/stand-in-github.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { until } from '../test/triage-at.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** What the stand-in for Claude Code and the commands below leave is not part of the work. */
const FILES = { 'README.md': 'example\n', 'cart.ts': 'total = sum - 1\n', '.gitignore': 'started.jsonl\nseen/\n' };
// The developer's own commands, in the place of the factory's: the stand-in for Claude Code runs what is between SH{
// and }SH. Triage picks bugfix.
const TRIAGE = `Triage.\n\nSH{printf 'Something that worked is broken.' > ../answer/why.md; printf '{"workflow": "bugfix", "why": "why.md"}' > ../answer/answer.json}SH\n`;
/** The fix: a test and the change, and what it read. `before` runs first. */
const FIX = (before = '') =>
  `Fix it.\n\nSH{${before}mkdir -p seen .wozka/out; cp .wozka/in/ticket.json seen/; printf 'total = sum\\n' > cart.ts; printf 'expect(total).toBe(sum)\\n' > cart.test.ts; printf 'Fix the cart total' > .wozka/out/commit.md}SH\n`;
/** The review: resolves a conflict when there is one, keeps what it read, and writes the pull request. */
const REVIEW = `Review.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/change.diff seen/; if [ -f .wozka/in/conflict.json ]; then cp .wozka/in/conflict.json seen/; printf 'total = sum\\nshipping = 0\\n' > cart.ts; fi; printf 'Fix the cart total\\n\\n## Summary\\n\\nThe total was one too low.\\n\\n## Changed files\\n\\n| File | Change |\\n|---|---|\\n| cart.ts | The total |\\n| cart.test.ts | A test of it |\\n\\n## Tests\\n\\ncart.test.ts passes.\\n\\n## Against the ticket\\n\\nThe total is right.\\n' > .wozka/out/pull-request.md}SH\n`;

async function bugfixFactory() {
  const made = await ticketAtGitHub({ files: FILES });
  stops.push(made.gitHub.stop);
  const { at, gitHub } = made;
  const { layout, store } = at;
  await installAgents(layout, at.sbx.program);
  writeFiles(layout.commands, { 'triage.md': TRIAGE, 'bugfix.md': FIX(), 'review-change.md': REVIEW });
  writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\ntrigger: { mode: label }\nauthor: { name: Ana Lima, email: ana@acme.example }\n`, { mode: 0o600 });
  // The release has no way to be pointed at another server than GitHub: its host steps get a `wozka` that knows the stand-in.
  const bin = tempDir();
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${made.place}'\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const archon = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const engine = new ArchonEngine({ ...made.options, archon, sbx: at.sbx.program, pollMs: 200, graceMs: 30_000, raiseAgain: false });
  const out: string[] = [];
  const err: string[] = [];
  const dispatcher = new Dispatcher({ ...made.options, engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  stops.push(() => dispatcher.stop());
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
  };
  await readRepo(reader);
  const start = async () => {
    await readRepo(reader);
    await dispatcher.pass();
  };
  /** A ticket, triaged and routed to bugfix. */
  const routed = async () => {
    const issue = gitHub.act.issue({ title: 'Cart total is wrong', body: 'The total is one too low.', by: 'ana' });
    const ref: Ref = { tracker: REPO, key: String(issue.number) };
    gitHub.act.label(issue.number, 'wozka', 'ana');
    await start();
    await dispatcher.settled();
    expect(latestRun(store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', routedTo: 'bugfix' });
    return { number: issue.number, ref };
  };
  const worktreeOf = (ref: Ref) => join(layout.worktrees, findWorktree(store, ref)!.folder);
  return {
    ...made, layout, store, out, err, dispatcher, start, routed, worktreeOf,
    marks: tempDir(),
    /** A pass of the poller, then of the dispatcher, and waits until what it started has ended. */
    pass: async () => {
      await start();
      await dispatcher.settled();
    },
    commands: (files: Record<string, string>) => writeFiles(layout.commands, files),
    comments: (number: number) =>
      gitHub.comments
        .filter(comment => comment.number === number && isOwnComment(store, { tracker: REPO, key: String(number) }, { id: `comment-${comment.id}`, fingerprint: commentFingerprint(comment.body) }))
        .map(({ body }) => body),
    onGitHub: async (ref: Ref, file: string) => (await gitHub.git.run(['show', `refs/heads/${findWorktree(store, ref)!.branch}:${file}`], { accept: [0, 128] })).stdout,
    parents: async (ref: Ref) => (await gitHub.git.text(['rev-list', '--parents', '-n', '1', `refs/heads/${findWorktree(store, ref)!.branch}`])).trim().split(' ').length - 1,
    subjects: async (ref: Ref) => (await gitHub.git.text(['log', '--format=%s', `refs/heads/${findWorktree(store, ref)!.branch}`])).trim().split('\n'),
  };
}

describe('bugfix with the real Archon', () => {
  test('a routed ticket ends with an open pull request that is no draft, and the ticket in review', async () => {
    const at = await bugfixFactory();
    const { number, ref } = await at.routed();
    await at.pass();
    const run = latestRun(at.store, ref)!;
    expect(run).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    // What the agents read: the ticket, then the whole change against the base branch.
    const worktree = at.worktreeOf(ref);
    expect(JSON.parse(readFileSync(join(worktree, 'seen', 'ticket.json'), 'utf8'))).toMatchObject({ title: 'Cart total is wrong', workflow: { name: 'bugfix', by: 'triage' } });
    const diff = readFileSync(join(worktree, 'seen', 'change.diff'), 'utf8');
    expect(diff).toContain('+total = sum');
    expect(diff).toContain('cart.test.ts');
    expect(existsSync(join(worktree, 'seen', 'conflict.json'))).toBe(false);
    // On GitHub: the fix and its test, and the pull request.
    expect(await at.onGitHub(ref, 'cart.ts')).toBe('total = sum\n');
    expect(await at.onGitHub(ref, 'cart.test.ts')).toBe('expect(total).toBe(sum)\n');
    expect(await at.onGitHub(ref, '.wozka/in/ticket.json')).toBe('');
    expect(at.gitHub.pulls).toMatchObject([{ title: 'Fix the cart total', draft: false, state: 'open', head: findWorktree(at.store, ref)!.branch }]);
    const body = at.gitHub.pulls[0]!.body;
    for (const part of ['## Summary', '| cart.ts | The total |', '## Tests', '## Against the ticket', 'opened by the Willy Wozka software factory', `Closes #${number}`]) expect(body).toContain(part);
    expect(findThread(at.store, { tracker: REPO, key: String(at.gitHub.pulls[0]!.number) })).toMatchObject({ kind: 'pull-request' });
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toEqual([]);
  });

  test('a base branch that conflicts: resolved by the review, committed as a merge, and pushed without force', async () => {
    const at = await bugfixFactory();
    const { ref } = await at.routed();
    // The fix waits until the base branch on GitHub has moved under it.
    at.commands({ 'bugfix.md': FIX(`touch '${join(at.marks, 'fixing')}'; while [ ! -f '${join(at.marks, 'go')}' ]; do sleep 0.1; done; `) });
    await at.start();
    await until(() => existsSync(join(at.marks, 'fixing')), 120_000);
    await commit(at.at.upstream.dir, { 'cart.ts': 'total = sum - 1 + 0\n' });
    await at.publish();
    writeFileSync(join(at.marks, 'go'), '');
    await at.dispatcher.settled();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(JSON.parse(readFileSync(join(at.worktreeOf(ref), 'seen', 'conflict.json'), 'utf8'))).toEqual({ files: ['cart.ts'] });
    expect(await at.onGitHub(ref, 'cart.ts')).toBe('total = sum\nshipping = 0\n');
    expect(await at.parents(ref)).toBe(2);
    expect((await at.subjects(ref))[0]).toBe(`Merge branch 'main' into ${findWorktree(at.store, ref)!.branch}`);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(findWorktree(at.store, ref)?.state).toBe('ready');
  });

  test('an agent step that fails: said, told on the issue once, and started again by a comment of the developer', async () => {
    const at = await bugfixFactory();
    const { number, ref } = await at.routed();
    at.commands({ 'bugfix.md': 'Give up.\n\nSH{echo left > seen-before.txt}SH EXIT{1}EXIT\n' });
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'failed' });
    expect(at.err.filter(line => line.startsWith(`${REPO} #${number}: bugfix failed. `))).toHaveLength(1);
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toHaveLength(1);
    expect(findTicket(at.store, ref)?.stage).toBe('build');
    expect(at.gitHub.pulls).toEqual([]);
    // Nothing by itself.
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'failed' });
    // The developer comments, and the work starts again in the same worktree.
    at.commands({ 'bugfix.md': FIX() });
    at.gitHub.act.comment(number, 'Try again, please.', 'ana');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded', continues: null });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(at.gitHub.pulls).toMatchObject([{ draft: false, state: 'open' }]);
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toHaveLength(1);
  });
});
