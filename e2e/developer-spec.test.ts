// A spec the developer wrote, with the real Archon and the compiled factory (e2e/bugfix-factory.ts): the factory's
// `story-build` for a spec pull request and for a spec from the terminal (`wozka spec start` and `hand-off`), the
// stand-in for GitHub, and a script in the place of the model, which the developer's own commands give the stand-in for
// Claude Code. docs/stories.md, "A spec you wrote yourself", says what it does. Needs no Docker and uses no model:
// docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { specCommand } from '../src/cli/spec.ts';
import { Git } from '../src/git.ts';
import type { SpecInput } from '../src/spec/input.ts';
import { findSpec } from '../src/spec/records.ts';
import { eventsOf } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { commit } from '../test/git-repos.ts';
import { exampleManifest, tempDir } from '../test/helpers.ts';
import { REPO, writeFiles } from '../test/ticket-factory.ts';
import { bugfixFactory } from './bugfix-factory.ts';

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
const SPEC_BRANCH = 'ana/export-orders';
const PROPOSAL = '## Why\n\nOrders can be exported.\n';
const TASKS = '## 1. Export\n\n- [ ] 1.1 Export the orders\n';
const REQUIREMENT = '## ADDED Requirements\n\n### Requirement: Export\nThe shop SHALL export orders.\n';

// The developer's own commands, in the place of the factory's. Each keeps what it read in `seen/`, which `.gitignore`
// keeps out of commits.
const APPLY = `Build it.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/spec.json seen/build-spec.json; [ ! -f .wozka/in/ticket.json ] || cp .wozka/in/ticket.json seen/; printf 'export orders\\n' > export.ts; printf -- '## 1. Export\\n\\n- [x] 1.1 Export the orders\\n' > ${CHANGE}/tasks.md; printf 'Export the orders' > .wozka/out/commit.md}SH\n`;
/** The review: archives the change last, as `openspec archive -y` does, and writes the pull request. */
const REVIEW = `Review it.\n\nSH{mkdir -p seen .wozka/out openspec/specs/orders openspec/changes/archive; cp .wozka/in/change.diff seen/; cp ${CHANGE}/specs/orders/spec.md openspec/specs/orders/spec.md; mv ${CHANGE} ${ARCHIVED}; printf 'Archive the export of orders' > .wozka/out/commit.md; printf 'Export orders\\n\\n## Summary\\n\\nOrders can be exported.\\n\\n## Changed files\\n\\n| File | Change |\\n|---|---|\\n| export.ts | The export |\\n\\n## Tests\\n\\nNone.\\n\\n## Against the spec\\n\\nExport: export.ts.\\n' > .wozka/out/pull-request.md}SH\n`;

async function factory() {
  const at = await bugfixFactory(stops);
  at.commands({ 'story-apply.md': APPLY, 'story-review.md': REVIEW });
  const upstream = at.at.upstream.dir;
  const upstreamGit = new Git(join(upstream, '.git'), { worktree: upstream, protocol: 'file' });
  /** A commit with `files` on `onto` of GitHub's repo, put on GitHub as `branch`. */
  const pushed = async (files: Record<string, string>, branch: string, onto = 'main'): Promise<string> => {
    await upstreamGit.text(['fetch', '--quiet', at.gitHub.dir, `+refs/heads/${onto}:refs/heads/scratch-base`]);
    await upstreamGit.text(['branch', '--force', 'scratch', 'scratch-base']);
    const made = await commit(upstream, files, { branch: 'scratch' });
    await upstreamGit.text(['checkout', '--quiet', 'main']);
    await upstreamGit.text(['push', '--quiet', '--force', at.gitHub.dir, `${made}:refs/heads/${branch}`]);
    return made;
  };
  const git = (args: string[]) => at.gitHub.git.run(args, { accept: [0, 1, 128] });
  const onBranch = async (name: string) => (await git(['show-ref', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
  const show = async (name: string, file: string) => (await git(['show', `refs/heads/${name}:${file}`])).stdout;
  const headOf = async (branch: string) => (await at.gitHub.git.text(['rev-parse', `refs/heads/${branch}`])).trim();
  const isIn = async (commit: string, branch: string) => (await git(['merge-base', '--is-ancestor', commit, `refs/heads/${branch}`])).code === 0;
  const workflows = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[])
      .map(({ workflow, state }) => `${workflow} ${state}`);
  const archonProjects = () => {
    const root = join(at.layout.archonHome, 'workspaces');
    return (existsSync(root) ? readdirSync(root) : []).flatMap(kind => readdirSync(join(root, kind)).map(name => `${kind}/${name}`)).sort();
  };
  return { ...at, pushed, git, onBranch, show, headOf, isIn, workflows, archonProjects };
}

describe('a spec pull request with the real Archon', () => {
  test('a failed check, passed after a push and a comment; its build on the factory\'s branch; the spec pull request closed and its branch left; the merge', async () => {
    const at = await factory();
    // The developer's branch, first without `tasks.md`.
    const first = await at.pushed({ [`${CHANGE}/proposal.md`]: PROPOSAL, [`${CHANGE}/specs/orders/spec.md`]: REQUIREMENT }, SPEC_BRANCH);
    const spec = at.gitHub.act.pull({ head: SPEC_BRANCH, by: 'ana', title: 'Export orders', draft: true });
    const ref: Ref = { tracker: REPO, key: String(spec.number) };
    const at12 = `${REPO} #${spec.number}`;
    at.gitHub.act.label(spec.number, 'wozka', 'ana');
    await at.pass();

    // The check fails: one comment that names what is missing, nothing runs, and the ticket stays in triage.
    expect(at.workflows(ref)).toEqual([]);
    expect(at.comments(spec.number)).toEqual([expect.stringContaining('- The change has no `tasks.md`.')]);
    expect(at.comments(spec.number)[0]!.startsWith('This spec cannot be built yet')).toBe(true);
    expect(findTicket(at.store, ref)?.stage).toBe('triage');
    // A push alone checks nothing again.
    const second = await at.pushed({ [`${CHANGE}/tasks.md`]: TASKS }, SPEC_BRANCH, SPEC_BRANCH);
    await at.pass();
    expect(at.workflows(ref)).toEqual([]);
    expect(at.comments(spec.number)).toHaveLength(1);

    // A comment of the developer checks the head again, and the build starts.
    at.gitHub.act.comment(spec.number, 'Please build', 'ana');
    await at.pass();
    expect(at.workflows(ref)).toEqual(['story-build succeeded']);
    expect(at.err.filter(line => line.startsWith(at12) && !line.includes('cannot be built yet'))).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    const started = at.comments(spec.number).filter(body => body.startsWith('The factory builds the change'));
    expect(started).toEqual([expect.stringContaining(`\`${NAME}\` at commit \`${second.slice(0, 12)}\``)]);
    // The agent read the developer's spec, and the spec pull request as its ticket.
    const worktree = at.worktreeOf(ref);
    expect(JSON.parse(readFileSync(join(worktree, 'seen', 'build-spec.json'), 'utf8'))).toEqual({ by: 'developer', pullRequest: spec.number, change: NAME, commit: second, folder: CHANGE } satisfies SpecInput);
    expect(JSON.parse(readFileSync(join(worktree, 'seen', 'ticket.json'), 'utf8'))).toMatchObject({ title: 'Export orders' });

    // The code pull request: on the factory's own branch, with the spec's commits, the code and the archived change.
    const branch = `wozka/${spec.number}-export-orders`;
    expect(findWorktree(at.store, ref)).toMatchObject({ branch, ownBranch: true });
    const code = at.gitHub.pulls.find(pull => pull.head === branch)!;
    expect(code).toMatchObject({ draft: false, state: 'open', base: 'main' });
    expect([await at.isIn(first, branch), await at.isIn(second, branch)]).toEqual([true, true]);
    expect(await at.show(branch, 'export.ts')).toBe('export orders\n');
    expect(await at.show(branch, `${ARCHIVED}/proposal.md`)).toBe(PROPOSAL);
    expect(await at.show(branch, `${ARCHIVED}/tasks.md`)).toBe('## 1. Export\n\n- [x] 1.1 Export the orders\n');
    expect(await at.show(branch, 'openspec/specs/orders/spec.md')).toBe(REQUIREMENT);
    expect(await at.show(branch, `${CHANGE}/proposal.md`)).toBe('');
    expect(await at.show(branch, '.wozka/in/spec.json')).toBe('');
    // It links the spec, and closes nothing.
    expect(code.body).toContain(`Spec: #${spec.number}`);
    expect(code.body.match(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #\d+/gi)).toBeNull();

    // The spec pull request: closed without a merge, with one comment that links the code pull request, and its branch
    // as the developer left it.
    expect(at.gitHub.pulls.find(pull => pull.number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    expect(at.comments(spec.number).at(-1)).toContain(`pull/${code.number}`);
    expect(at.comments(spec.number)).toHaveLength(3);
    expect(await at.headOf(SPEC_BRANCH)).toBe(second);
    // Its close, read at the next pass, starts nothing.
    await at.pass();
    expect(at.workflows(ref)).toEqual(['story-build succeeded']);
    expect(findTicket(at.store, ref)?.stage).toBe('review');

    // The merge: the sandbox, the worktree, the code branch and Archon's folders are gone. The spec branch stays.
    expect(at.archonProjects()).not.toEqual([]);
    expect([await at.onBranch(branch), findSandbox(at.store, ref, 'work') !== undefined, existsSync(worktree)]).toEqual([true, true, true]);
    at.gitHub.act.merge(code.number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect(await at.onBranch(branch)).toBe(false);
    expect(await at.headOf(SPEC_BRANCH)).toBe(second);
    expect(findSandbox(at.store, ref, 'work')).toBeUndefined();
    expect(findWorktree(at.store, ref)).toBeUndefined();
    expect(existsSync(worktree)).toBe(false);
    expect(at.archonProjects()).toEqual([]);
  });
});

describe('a spec from the terminal with the real Archon', () => {
  test('started with wozka spec start, handed over with wozka spec hand-off, and built: its code pull request, and no spec pull request', async () => {
    const at = await factory();
    const command = specCommand({ remote: at.options.remote, tokens: at.options.tokens, address: at.options.address, keychain: at.options.keychain, driver: at.at.driver });
    const wozka = async (...args: string[]) => {
      const [out, err]: [string[], string[]] = [[], []];
      const context = { manifest: exampleManifest(), env: { PATH: '', WOZKA_HOME: at.layout.home }, out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
      const code = await runCli(['spec', ...args], context, [command]);
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    const ref: Ref = { tracker: REPO, key: `spec-${NAME}` };
    const branch = `wozka/spec-${NAME}`;

    const start = await wozka('start', REPO, NAME);
    expect({ code: start.code, err: start.err }).toEqual({ code: 0, err: '' });
    const folder = start.out.split('\n')[0]!;
    expect(folder).toBe(at.worktreeOf(ref));
    expect(findTicket(at.store, ref)?.stage).toBe('spec');
    // The developer writes the change in the worktree.
    writeFiles(folder, { [`${CHANGE}/proposal.md`]: PROPOSAL, [`${CHANGE}/tasks.md`]: TASKS, [`${CHANGE}/specs/orders/spec.md`]: REQUIREMENT });

    const handOff = await wozka('hand-off', NAME);
    expect({ code: handOff.code, err: handOff.err }).toEqual({ code: 0, err: '' });
    expect(handOff.out).toContain(`Spec ${NAME} was handed over: the change ${NAME}`);
    const handed = findSpec(at.store, ref)!.pushedCommit!;
    expect(eventsOf(at.store, ref).filter(({ kind }) => kind === 'handed-over')).toHaveLength(1);

    // wozka watch builds it at its next pass.
    await at.pass();
    expect(at.workflows(ref)).toEqual(['story-build succeeded']);
    expect(at.err.filter(line => line.includes(ref.key))).toEqual([]);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'story-build', state: 'succeeded' });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    // The agent read the spec, without a pull request, and no ticket.
    expect(JSON.parse(readFileSync(join(folder, 'seen', 'build-spec.json'), 'utf8'))).toEqual({ by: 'developer', change: NAME, commit: handed, folder: CHANGE } satisfies SpecInput);
    expect(existsSync(join(folder, 'seen', 'ticket.json'))).toBe(false);

    // The code pull request is the only pull request: on the spec's branch, with the handed-over commit, the code and the
    // archived change. It links no spec and closes nothing.
    expect(at.gitHub.pulls).toHaveLength(1);
    const code = at.gitHub.pulls[0]!;
    expect(code).toMatchObject({ head: branch, base: 'main', draft: false, state: 'open', title: 'Export orders' });
    expect(await at.isIn(handed, branch)).toBe(true);
    expect(await at.show(branch, 'export.ts')).toBe('export orders\n');
    expect(await at.show(branch, `${ARCHIVED}/proposal.md`)).toBe(PROPOSAL);
    expect(await at.show(branch, 'openspec/specs/orders/spec.md')).toBe(REQUIREMENT);
    expect(await at.show(branch, `${CHANGE}/proposal.md`)).toBe('');
    expect(code.body).not.toContain('Spec: #');
    expect(code.body.match(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #\d+/gi)).toBeNull();
    // Nothing was posted anywhere but in the pull request's own text.
    expect(at.gitHub.comments).toEqual([]);
    // From here on the code pull request is its record.
    const again = await wozka('hand-off', NAME);
    expect(again.code).toBe(1);
    expect(again.err).toContain(`has its code pull request already: https://${REPO}/pull/${code.number}`);
  });
});
