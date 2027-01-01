// Pull requests the factory did not open, with the real Archon and the compiled factory (e2e/bugfix-factory.ts): the
// factory's workflows `pr-fix`, `pr-check` and `review-fix`, the stand-in for GitHub with CI, and a script in the place of
// the model, which the developer's own commands give the stand-in for Claude Code. docs/pull-requests.md says what it does.
// Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import { VERDICTS } from '../src/pull/notices.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { GATE, workflow } from '../test/ci-at.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir } from '../test/helpers.ts';
import { REPO } from '../test/ticket-factory.ts';
import { bugfixFactory } from './bugfix-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** The developer's own commands: each keeps what it read in `seen/`, which `.gitignore` keeps out of commits. */
const COMMANDS = {
  // Fixes the cart, and says what it did.
  'pr-fix.md': `Fix it.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/ci.json seen/; printf 'total = sum\\n' > cart.ts; printf 'Fix the cart total for the new lodash' > .wozka/out/commit.md}SH\n`,
  'pr-fix-review.md': `Review it.\n\nSH{mkdir -p .wozka/out; printf 'The test of the cart failed: the total was one too low. Changed cart.ts. The tests pass in the sandbox.' > .wozka/out/comment.md}SH\n`,
  // Changes nothing, and finds nothing against the change.
  'pr-check.md': `Check it.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/ci.json .wozka/in/change.diff seen/; printf '{"verdict": "ready", "tested": "The tests of the cart, all passed.", "findings": "None."}' > .wozka/out/verdict.json}SH\n`,
  'review-fix.md': `Answer it.\n\nSH{mkdir -p seen .wozka/out; cp .wozka/in/review.json .wozka/in/ci.json seen/; printf 'total = sum\\nrounded = true\\n' > cart.ts; printf 'Round the total' > .wozka/out/commit.md; printf '{"replies": [], "answer": "Rounded the total."}' > .wozka/out/replies.json}SH\n`,
};

async function factory() {
  const at = await bugfixFactory(stops);
  at.commands(COMMANDS);
  const upstream = at.at.upstream.dir;
  const git = new Git(join(upstream, '.git'), { worktree: upstream, protocol: 'file' });
  /** A commit on `main` of the repo with `files`, put on GitHub as `branch`, or nowhere for a fork's head. */
  const pushed = async (files: Record<string, string>, branch?: string): Promise<string> => {
    await git.text(['branch', '--force', 'scratch', 'main']);
    const made = await commit(upstream, files, { branch: 'scratch' });
    await git.text(['checkout', '--quiet', 'main']);
    await git.text(['push', '--quiet', '--force', at.gitHub.dir, `${made}:refs/heads/${branch ?? 'scratch-pushed'}`]);
    if (branch === undefined) await at.gitHub.git.text(['update-ref', '-d', 'refs/heads/scratch-pushed']);
    return made;
  };
  /** Dependabot's pull request, or a fork's: the trigger is the developer's. */
  const pull = async ({ fork }: { fork?: string } = {}) => {
    const head = fork === undefined ? 'deps/lodash' : 'patch-1';
    const sha = await pushed({ 'package.json': '{"lodash":"4.17.21"}\n' }, fork === undefined ? head : undefined);
    const made = at.gitHub.act.pull({ head, by: fork === undefined ? 'dependabot[bot]' : 'bob', title: 'Bump lodash', ...(fork !== undefined && { fork, commit: sha }) });
    return { number: made.number, sha, head, ref: { tracker: REPO, key: String(made.number) } as Ref };
  };
  const workflows = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[]);
  const headOf = async (branch: string) => (await at.gitHub.git.text(['rev-parse', `refs/heads/${branch}`])).trim();
  const archonProjects = () => {
    const root = join(at.layout.archonHome, 'workspaces');
    return (existsSync(root) ? readdirSync(root) : []).flatMap(kind => readdirSync(join(root, kind)).map(name => `${kind}/${name}`)).sort();
  };
  return { ...at, pushed, pull, workflows, headOf, archonProjects };
}

describe('a pull request the factory did not open, with the real Archon', () => {
  test('CI waits, then fails: pr-fix pushes to its branch without a merge commit and comments; a comment starts review-fix; the merge leaves the branch', async () => {
    const at = await factory();
    // The base branch moves on without a conflict: the fix merges nothing.
    await at.pushed({ 'README.md': 'moved on\n' }, 'main');
    const { number, ref, sha, head } = await at.pull();
    const running = at.gitHub.ci.check(sha, { name: 'test', status: 'in_progress' });
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref)).toEqual([]);
    running.status = 'completed';
    running.conclusion = 'failure';
    running.summary = '1 test failed';
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    // One commit of the factory's on top of Dependabot's, pushed without force, and no merge commit.
    const fixed = await at.headOf(head);
    expect((await at.gitHub.git.text(['rev-list', '--parents', '-n', '1', fixed])).trim().split(' ')).toEqual([fixed, sha]);
    expect((await at.gitHub.git.text(['show', `${fixed}:cart.ts`]))).toBe('total = sum\n');
    // What the factory and the agents left in .wozka/ (ci.json, change.diff, comment.md) is in no commit.
    expect((await at.gitHub.git.text(['ls-tree', '-r', '--name-only', fixed])).split('\n').filter(name => name.startsWith('.wozka'))).toEqual([]);
    expect(at.comments(number)).toEqual(['The test of the cart failed: the total was one too low. Changed cart.ts. The tests pass in the sandbox.']);
    expect(at.gitHub.reviews.filter(review => review.number === number)).toEqual([]);

    // The developer asks for more.
    at.gitHub.act.comment(number, 'Round the total too', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['pr-fix succeeded', 'review-fix succeeded']);
    expect(await at.gitHub.git.text(['show', `refs/heads/${head}:cart.ts`])).toBe('total = sum\nrounded = true\n');
    expect((await at.gitHub.git.text(['rev-list', '--merges', `refs/heads/${head}`])).trim()).toBe('');
    expect((await at.gitHub.git.text(['ls-tree', '-r', '--name-only', `refs/heads/${head}`])).split('\n').filter(name => name.startsWith('.wozka'))).toEqual([]);

    // The merge: the ticket ends, and the branch stays.
    const last = await at.headOf(head);
    const folder = join(at.layout.worktrees, findWorktree(at.store, ref)!.folder);
    expect(at.archonProjects()).toContain(`_local/${number}`);
    at.gitHub.act.merge(number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect(await at.headOf(head)).toBe(last);
    expect(existsSync(folder)).toBe(false);
    expect(findSandbox(at.store, ref, 'work')).toBeUndefined();
    expect(at.archonProjects()).not.toContain(`_local/${number}`);
  });

  // The test above is the control: in a repo without such a job, the same fix goes to the pull request's own branch.
  test("CI that holds its secrets back only from the factory's branches: the fix waits in a pull request beside the branch, the next one goes on top of it, and the end takes the fix branch away", async () => {
    const at = await factory();
    await at.pushed({ '.github/workflows/test.yml': workflow({ more: GATE }) }, 'main');
    const { number, ref, sha, head } = await at.pull();
    const branch = `wozka/pr-${number}-fix`;
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    // The branch of the pull request is as it was, and the fix is on top of it in a pull request of its own.
    expect(await at.headOf(head)).toBe(sha);
    const first = await at.headOf(branch);
    expect((await at.gitHub.git.text(['rev-list', '--parents', '-n', '1', first])).trim().split(' ')).toEqual([first, sha]);
    const fixes = () => at.gitHub.pulls.filter(pull => pull.head === branch);
    expect(fixes()).toMatchObject([{ base: head, state: 'open', draft: false, title: `For #${number}: the factory's fix` }]);
    const fix = fixes()[0]!.number;
    const [ofFactory, ofAgent, ...more] = at.comments(number);
    expect(more).toEqual([]);
    expect(ofFactory).toContain(`/pull/${fix}`);
    expect(ofFactory).toContain('`test.yml`: `e2e`');
    expect(ofAgent).toBe('The test of the cart failed: the total was one too low. Changed cart.ts. The tests pass in the sandbox.');

    // The developer asks for more on the handed-over pull request: the run starts with the first fix.
    at.gitHub.act.comment(number, 'Round the total too', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['pr-fix succeeded', 'review-fix succeeded']);
    const second = await at.headOf(branch);
    expect((await at.gitHub.git.text(['rev-list', `${sha}..${second}`])).trim().split('\n')).toEqual([second, first]);
    expect(await at.gitHub.git.text(['show', `${second}:cart.ts`])).toBe('total = sum\nrounded = true\n');
    expect(await at.headOf(head)).toBe(sha);
    expect(fixes()).toHaveLength(1);
    expect(at.comments(number).filter(body => body.includes(`/pull/${fix}`))).toHaveLength(2);

    // The end: the factory's fix branch goes, and the pull request's own stays.
    at.gitHub.act.merge(number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect(await at.headOf(head)).toBe(sha);
    expect((await at.gitHub.git.text(['for-each-ref', '--format=%(refname:short)', 'refs/heads/wozka/'])).trim()).toBe('');
    expect(fixes()).toMatchObject([{ state: 'closed' }]);
  });

  test('green CI: a verdict of ready, as one comment that names the commit, and no commit', async () => {
    const at = await factory();
    const { number, ref, sha, head } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test' });
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-check', state: 'succeeded' }]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    const [verdict, ...more] = at.comments(number);
    expect(more).toEqual([]);
    expect(verdict!.startsWith(`${VERDICTS.ready}\n`)).toBe(true);
    expect(verdict).toContain(sha.slice(0, 12));
    expect(await at.headOf(head)).toBe(sha);
    expect(at.gitHub.reviews.filter(review => review.number === number)).toEqual([]);
  });

  test("a fork's pull request with red CI: a verdict that says the factory cannot push to a fork, and nothing pushed", async () => {
    const at = await factory();
    const { number, ref, sha } = await at.pull({ fork: 'someone/webshop' });
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    const before = await at.gitHub.git.text(['for-each-ref', '--format=%(refname) %(objectname)']);
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-check', state: 'succeeded' }]);
    const [verdict] = at.comments(number);
    expect(verdict).toContain('cannot push to a fork');
    expect(await at.gitHub.git.text(['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(before);
    expect(at.gitHub.requests.some(request => request.endsWith('/git-receive-pack'))).toBe(false);
  });
});
