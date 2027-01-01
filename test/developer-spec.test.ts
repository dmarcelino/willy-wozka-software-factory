import { describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { checkSpec, isSpecChange, isSpecCommit, SPEC_CAP } from '../src/spec/developer.ts';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { findPull } from '../src/pull/records.ts';
import { findSpec } from '../src/spec/records.ts';
import { eventsOf } from '../src/state/events.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { pullAt } from './pull-at.ts';
import { until } from './triage-at.ts';
import { Clone } from '../src/worktree/clone.ts';
import { AUTHOR, commit, newUpstream, type Upstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';

// A developer's own spec: what counts as one, and the light check (developer-spec, design decisions 2 and 4).

setDefaultTimeout(120_000);

const REPO = 'github.com/acme/webshop';
const BRANCH = 'ana/export-orders';
const PROPOSAL = '# Proposal\n\nExport the orders.\n';
const TASKS = '# Tasks\n\n- [ ] 1.1 Add the export\n- [ ] 1.2 Test it\n- [x] 1.3 Plan it\n';
const SPEC = '# Spec\n\n### Requirement: Export\nThe shop SHALL export orders.\n';

/** A complete change, as a developer writes it. */
const change = (name = 'export-orders', files: Record<string, string> = {}) => ({
  [`openspec/changes/${name}/proposal.md`]: PROPOSAL,
  [`openspec/changes/${name}/tasks.md`]: TASKS,
  [`openspec/changes/${name}/specs/orders/spec.md`]: SPEC,
  ...files,
});

/** A repo that uses OpenSpec, with an archived change and another open one on `main`. */
async function withOpenSpec(): Promise<Upstream> {
  return await newUpstream({
    'README.md': 'example\n',
    'src/orders.ts': 'export const orders = [];\n',
    'openspec/config.yaml': 'schema: spec-driven\n',
    'openspec/changes/archive/2026-01-01-old/proposal.md': PROPOSAL,
    'openspec/changes/import-orders/proposal.md': PROPOSAL,
  });
}

/** The git of the upstream's working tree, on the spec branch. */
const gitOf = (upstream: Upstream) => new Git(join(upstream.dir, '.git'), { worktree: upstream.dir });

/** The spec branch's head and `main`, fetched into the factory's clone, and `work` done with them there. */
async function atClone<T>(upstream: Upstream, work: (clone: Clone, base: string, head: string) => Promise<T>, branch = BRANCH): Promise<T> {
  const layout = layoutOf(tempDir());
  const options = { remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const }) };
  return await Clone.use(layout, REPO, options, async clone => {
    await clone.fetch('main');
    await clone.fetchRef(`refs/heads/${branch}`);
    return await work(clone, await clone.fetched('main'), await clone.fetchedRef(`refs/heads/${branch}`));
  });
}

const check = (upstream: Upstream) => atClone(upstream, (clone, base, head) => checkSpec(clone, base, head));
const isSpec = (upstream: Upstream) => atClone(upstream, (clone, base, head) => isSpecCommit(clone, base, head));

describe('A spec pull request is a developer\'s spec', () => {
  test('a draft with one change', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, change(), { branch: BRANCH });
    expect(await isSpec(upstream)).toBe(true);
  });

  test('a repo without OpenSpec: its setup comes in the same branch', async () => {
    const upstream = await newUpstream();
    await commit(upstream.dir, { 'openspec/config.yaml': 'schema: spec-driven\n', ...change() }, { branch: BRANCH });
    expect(await isSpec(upstream)).toBe(true);
  });

  test('escape: the settings of a repo with OpenSpec make no spec', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { 'openspec/config.yaml': 'schema: spec-driven\nrules: none\n', ...change() }, { branch: BRANCH });
    expect(await isSpec(upstream)).toBe(false);
    // Control: the same change, without the settings, is a spec.
    const control = await withOpenSpec();
    await commit(control.dir, change(), { branch: BRANCH });
    expect(await isSpec(control)).toBe(true);
  });

  test('not ready to be a spec: a change and code', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { ...change(), 'src/orders.ts': 'export const orders = [1];\n' }, { branch: BRANCH });
    expect(await isSpec(upstream)).toBe(false);
  });

  test('by its files alone, from what the base had', () => {
    expect(isSpecChange(['openspec/changes/a/proposal.md'], true)).toBe(true);
    expect(isSpecChange(['openspec/specs/orders/spec.md', 'openspec/changes/a/proposal.md'], true)).toBe(false);
    expect(isSpecChange(['openspec/specs/orders/spec.md', 'openspec/changes/a/proposal.md'], false)).toBe(true);
    expect(isSpecChange(['openspecx/a.md'], false)).toBe(false);
    expect(isSpecChange([], false)).toBe(false);
  });
});

describe('The light check of a spec', () => {
  test('complete enough', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, change(), { branch: BRANCH });
    expect(await check(upstream)).toEqual({ change: 'export-orders', problems: [] });
  });

  test('two changes: both named', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { ...change(), ...change('import-orders-2') }, { branch: BRANCH });
    const { change: found, problems } = await check(upstream);
    expect(found).toBeUndefined();
    expect(problems).toEqual(['The branch adds 2 changes: `export-orders`, `import-orders-2`. A spec is exactly one change.']);
  });

  test('none at all', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { 'openspec/changes/import-orders/notes.md': 'more\n' }, { branch: BRANCH });
    expect((await check(upstream)).problems).toEqual(['The branch adds no change under `openspec/changes/`.']);
  });

  test('another change touched, the archive included', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { ...change(), 'openspec/changes/import-orders/proposal.md': 'Changed\n', 'openspec/changes/archive/2026-01-01-old/proposal.md': 'Changed\n' }, { branch: BRANCH });
    expect((await check(upstream)).problems).toEqual(['The branch also changes other changes: `archive`, `import-orders`. A spec changes only its own.']);
  });

  test('nothing left to do', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, change('export-orders', { 'openspec/changes/export-orders/tasks.md': '# Tasks\n\n- [x] 1.1 Done\n' }), { branch: BRANCH });
    expect((await check(upstream)).problems).toEqual(['The change has no open task: `tasks.md` has no line `- [ ]`.']);
  });

  test('no proposal and no tasks', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, { 'openspec/changes/export-orders/specs/orders/spec.md': SPEC }, { branch: BRANCH });
    expect((await check(upstream)).problems).toEqual(['The change has no `proposal.md`.', 'The change has no `tasks.md`.']);
  });

  test('escape: a link in the change is named, and nothing it leads to is read', async () => {
    const upstream = await withOpenSpec();
    const git = gitOf(upstream);
    await git.text(['checkout', '--quiet', '-b', BRANCH]);
    await commit(upstream.dir, { 'openspec/changes/export-orders/proposal.md': PROPOSAL });
    // `specs` leads to a folder outside the change, whose `tasks.md` has open tasks: never read.
    mkdirSync(join(upstream.dir, 'secret'), { recursive: true });
    symlinkSync('../../../secret', join(upstream.dir, 'openspec/changes/export-orders/specs'));
    symlinkSync('specs/tasks.md', join(upstream.dir, 'openspec/changes/export-orders/tasks.md'));
    await git.text(['add', '--all', '--force']);
    await git.text(['commit', '--quiet', '--message', 'links'], { author: AUTHOR });
    expect((await check(upstream)).problems).toEqual([
      '`specs` is a link. A spec holds only files.',
      '`tasks.md` is a link. A spec holds only files.',
      'The change has no `tasks.md`.',
    ]);
    // Control: a real folder passes.
    const control = await withOpenSpec();
    await commit(control.dir, change(), { branch: BRANCH });
    expect((await check(control)).problems).toEqual([]);
  });

  test('a submodule in the change is named', async () => {
    const upstream = await withOpenSpec();
    const git = gitOf(upstream);
    await commit(upstream.dir, change(), { branch: BRANCH });
    const head = (await git.text(['rev-parse', 'HEAD'])).trim();
    await git.text(['update-index', '--add', '--cacheinfo', `160000,${head},openspec/changes/export-orders/vendor`]);
    await git.text(['commit', '--quiet', '--message', 'submodule'], { author: AUTHOR });
    expect((await check(upstream)).problems).toEqual(['`vendor` is a submodule. A spec holds only files.']);
  });

  test('escape: a change named with a path is refused and its name is never shown', async () => {
    const upstream = await withOpenSpec();
    await commit(upstream.dir, change('.hidden'), { branch: BRANCH });
    const { change: found, problems } = await check(upstream);
    expect(found).toBeUndefined();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('a folder whose name is not plain');
    expect(problems.join('\n')).not.toContain('.hidden');
    // Control: `export-orders` passes.
    const control = await withOpenSpec();
    await commit(control.dir, change(), { branch: BRANCH });
    expect(await check(control)).toEqual({ change: 'export-orders', problems: [] });
  });

  test('too large: the cap is said, and the tasks are not read', async () => {
    const upstream = await withOpenSpec();
    const big = 'x'.repeat(SPEC_CAP + 1);
    await commit(upstream.dir, change('export-orders', { 'openspec/changes/export-orders/data.txt': big }), { branch: BRANCH });
    expect((await check(upstream)).problems).toEqual(['The change holds 1.0 MB, over the cap of 1 MB.']);
    rmSync(join(upstream.dir, 'openspec/changes/export-orders/data.txt'));
    const three = await withOpenSpec();
    await commit(three.dir, change('export-orders', { 'openspec/changes/export-orders/data.txt': 'x'.repeat(3 * SPEC_CAP) }), { branch: BRANCH });
    expect((await check(three)).problems).toEqual(['The change holds 3.0 MB, over the cap of 1 MB.']);
  });
});

/**
 * A spec pull request of ana's, with the poller, the engine and a dispatcher as `wozka watch` makes them. Its build copies
 * `.wozka/in/spec.json`, `ticket.json` when there, and the worktree's head among the marks, numbered, then runs `script`.
 */
async function specPullAt({ files = change(), script = 'true', title = 'Export orders', head = BRANCH }: { files?: Record<string, string>; script?: string; title?: string; head?: string } = {}) {
  const at = await pullAt();
  at.workflow('story-build', 'name: story-build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
  const build = (then = script) =>
    at.step('story-build', `n=$(ls "${at.mark('')}" | grep -c "^build-[0-9]*$"); cp .wozka/in/spec.json "${at.mark('spec')}-$n"; [ ! -f .wozka/in/ticket.json ] || cp .wozka/in/ticket.json "${at.mark('ticket')}-$n"; git rev-parse HEAD > "${at.mark('head')}-$n"; git log --format=%H > "${at.mark('log')}-$n"; touch "${at.mark('build')}-$n"; ${then}`);
  build();
  const spec = await at.pull({ head, files, by: 'ana', draft: true, title });
  const startComments = () => at.gitHub.comments.filter(({ number, body }) => number === spec.number && body.startsWith('The factory builds the change'));
  const checkComments = () => at.gitHub.comments.filter(({ number, body }) => number === spec.number && body.startsWith('This spec cannot be built yet'));
  const marked = (name: string, n = 0) => readFileSync(`${at.mark(name)}-${n}`, 'utf8');
  return { ...at, spec, build, startComments, checkComments, marked };
}

describe('A failed check is said and checked again on a comment', () => {
  test('fixed and asked again: the new head is checked, and the build starts', async () => {
    const files = change();
    delete files['openspec/changes/export-orders/tasks.md'];
    const at = await specPullAt({ files });
    at.trigger(at.spec.number);
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([]);
    expect(at.checkComments().map(({ body }) => body)).toEqual([expect.stringContaining('- The change has no `tasks.md`.')]);
    expect(at.events(at.spec.ref, 'triggered')).toEqual(['done']);
    expect(at.stage(at.spec.ref)).toBe('triage');
    expect(at.err.filter(line => line.includes('cannot be built yet'))).toHaveLength(1);
    // Not triaged, its CI not read, and no pull request ticket.
    expect(at.gitHub.requests.filter(request => request.includes('/check-runs') || request.includes('/status'))).toEqual([]);
    expect(findPull(at.store, at.spec.ref)).toBeUndefined();
    // Nothing more at the next pass.
    await at.pass();
    expect(at.checkComments()).toHaveLength(1);
    const head = await at.pushed({ 'openspec/changes/export-orders/tasks.md': TASKS }, { branch: BRANCH, onto: BRANCH });
    at.gitHub.act.comment(at.spec.number, 'Please build', 'ana');
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    expect(at.marked('head').trim()).toBe(head);
  });

  test('escape: a comment of someone who cannot start work checks nothing; control: the same comment of the developer checks again', async () => {
    const files = change();
    delete files['openspec/changes/export-orders/tasks.md'];
    const at = await specPullAt({ files });
    at.trigger(at.spec.number);
    await at.pass();
    await at.pushed({ 'openspec/changes/export-orders/tasks.md': TASKS }, { branch: BRANCH, onto: BRANCH });
    at.gitHub.act.comment(at.spec.number, 'Please build', 'bob');
    await at.pass();
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([]);
    expect(at.checkComments()).toHaveLength(1);
    // Control.
    at.gitHub.act.comment(at.spec.number, 'Please build', 'ana');
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
  });
});

describe('What the CI of its repos gives to code that nobody read', () => {
  test('escape: its build can push to the submodules, so it does not count as worked on alone; control: once they allow it, it starts', async () => {
    const at = await specPullAt();
    const asked: unknown[] = [];
    let allowed = false;
    const dispatcher = at.dispatcherOf({ ciAllows: (_, alone) => (asked.push(alone === true), alone === true || allowed) });
    at.trigger(at.spec.number);
    await at.pass(dispatcher);
    expect([at.workflows(at.spec.ref), at.events(at.spec.ref, 'triggered'), asked]).toEqual([[], ['new'], [true, false]]);
    allowed = true;
    await at.pass(dispatcher);
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
  });
});

describe('The spec built is the vouched commit', () => {
  test('escape: a push after the trigger is not taken; control: with no later push, the head is built', async () => {
    const at = await specPullAt();
    at.trigger(at.spec.number);
    // The poller records the trigger with the head it read then.
    await at.poll();
    expect(eventsOf(at.store, at.spec.ref).find(({ kind }) => kind === 'triggered')?.commit).toBe(at.spec.sha);
    const later = await at.pushed({ 'openspec/changes/export-orders/notes.md': 'Later\n' }, { branch: BRANCH, onto: BRANCH });
    await at.dispatcher.pass();
    await at.dispatcher.settled();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    expect(at.marked('head').trim()).toBe(at.spec.sha);
    expect(at.marked('log')).not.toContain(later);
    expect(findSpec(at.store, at.spec.ref)).toMatchObject({ pushedCommit: at.spec.sha, branch: BRANCH, ownBranch: false, byDeveloper: true, thread: String(at.spec.number), sourceRef: `refs/heads/${BRANCH}` });
    expect(findWorktree(at.store, at.spec.ref)).toMatchObject({ branch: `wozka/${at.spec.number}-export-orders`, ownBranch: true });
    // The developer's branch is as they left it.
    expect(await at.headOf(BRANCH)).toBe(later);
    // Control.
    const control = await specPullAt();
    control.trigger(control.spec.number);
    await control.pass();
    expect(control.marked('head').trim()).toBe(control.spec.sha);
  });
});

describe('Any branch name of GitHub', () => {
  test('a spec pull request from a branch with `+` and an accent in its name is built from that branch', async () => {
    const head = 'ana/orders+export-é';
    const at = await specPullAt({ head });
    at.trigger(at.spec.number);
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    expect(at.marked('head').trim()).toBe(at.spec.sha);
    expect(findSpec(at.store, at.spec.ref)).toMatchObject({ branch: head, sourceRef: `refs/heads/${head}`, byDeveloper: true });
  });
});

describe('A network failure is no commit gone', () => {
  test('escape: fetching the trigger\'s commit fails: nothing is said and the trigger waits; control: the next pass builds that commit', async () => {
    const at = await specPullAt();
    at.trigger(at.spec.number);
    await at.poll();
    await at.pushed({ 'openspec/changes/export-orders/notes.md': 'Later\n' }, { branch: BRANCH, onto: BRANCH });
    const failing = spyOn(Clone.prototype, 'fetchCommit').mockImplementation(() => Promise.reject(new Error('git fetch failed: Could not resolve host')));
    try {
      await at.dispatcher.pass();
      await at.dispatcher.settled();
    } finally {
      failing.mockRestore();
    }
    expect(at.checkComments()).toEqual([]);
    expect(at.workflows(at.spec.ref)).toEqual([]);
    expect(at.events(at.spec.ref, 'triggered')).not.toContain('done');
    // Control: with the network back, the commit of the trigger is built.
    await at.dispatcher.pass();
    await at.dispatcher.settled();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    expect(at.marked('head').trim()).toBe(at.spec.sha);
  });
});

describe('The start of the build is said', () => {
  test('once, naming the change and the commit, also when its run is continued', async () => {
    const at = await specPullAt();
    at.build(`[ -f "${at.mark('go')}" ] || { touch "${at.mark('waiting')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; }`);
    at.trigger(at.spec.number);
    await at.start();
    await until(() => existsSync(at.mark('waiting')));
    expect(at.startComments().map(({ body }) => body)).toEqual([expect.stringContaining(`\`export-orders\` at commit \`${at.spec.sha.slice(0, 12)}\``)]);
    expect(at.startComments()[0]!.body).toContain('Later pushes to this branch are not taken.');
    expect(at.startComments()[0]!.body).toContain('closed once the code pull request exists');
    await at.dispatcher.stop();
    writeFileSync(at.mark('go'), '');
    const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false });
    const next = new Dispatcher({ ciAllows: () => true, ...at.options, out: () => {}, err: () => {}, stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp(), engine, who: at.who });
    await at.poll();
    await next.pass();
    await next.settled();
    expect(at.workflows(at.spec.ref).map(({ state }) => state)).toEqual(['cancelled', 'succeeded']);
    expect(at.startComments()).toHaveLength(1);
  });
});

describe('No approval for a developer\'s spec', () => {
  test('the ticket never enters spec-approval, and nothing asks for an approval', async () => {
    const at = await specPullAt();
    at.trigger(at.spec.number);
    await at.pass();
    const stages = at.store.transaction(db => db.query("SELECT stage FROM ticket WHERE key = ?").all(String(at.spec.number)) as { stage: string }[]);
    expect(stages).toEqual([{ stage: 'spec' }]);
    expect(at.workflows(at.spec.ref).map(({ workflow }) => workflow)).toEqual(['story-build']);
    expect(at.gitHub.comments.filter(({ body }) => /approv/i.test(body))).toEqual([]);
    expect(JSON.parse(at.marked('spec'))).toMatchObject({ by: 'developer', pullRequest: at.spec.number, change: 'export-orders', commit: at.spec.sha });
    // No pull request ticket of piece 18: from here on it has the rows of a story.
    expect(findPull(at.store, at.spec.ref)).toBeUndefined();
  });
});
