// Where the commits of a pull request that was handed over go, when CI would give something to code that nobody read:
// design decisions 8 and 10 of judge-each-push. What the step opens and says is in test/host-steps-pull-request.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { Git } from '../src/git.ts';
import { Clone } from '../src/worktree/clone.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { put, workflow } from './ci-at.ts';
import { FIX, handedAt, type HandedAt, HEAD, WORKFLOW } from './handed-at.ts';
import { hostStepAt, messageOf } from './host-step-at.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(90_000);

const { ticket } = hostStepAt();
const handed = (options?: Parameters<typeof handedAt>[1]) => handedAt(ticket, options);
/** What is on GitHub after each of these: the branch that was handed over is never another than before. */
const places = async (at: HandedAt) => ({ head: (await at.on(HEAD)) === at.before, fix: await at.on(FIX) });
const sends = (at: HandedAt) => at.gitHub.requests.filter(line => line.startsWith('POST') && line.includes('receive-pack')).length;

describe('a fix goes beside the branch when CI there would give something away', () => {
  test('escape: a branch of Dependabot and a gate by the name of the branch: only the fix branch gets the commit; control: a repo whose jobs get nothing', async () => {
    const at = await handed();
    const commit = await at.fix();
    expect(await at.push()).toMatchObject({ result: 'pushed', commit, fix: { branch: FIX } });
    expect(await places(at)).toEqual({ head: true, fix: commit });
    expect(at.record()).toMatchObject({ branch: FIX, made: true, pushedCommit: commit });
    // A repeated step sends nothing more.
    const before = sends(at);
    expect(await at.push()).toMatchObject({ result: 'current', commit, fix: { branch: FIX } });
    expect(sends(at)).toBe(before);

    for (const ci of ['', workflow({ secret: 'GITHUB_TOKEN' })]) {
      const other = await handed({ ci });
      const commit = await other.fix();
      expect(await other.push()).toEqual({ result: 'pushed', commit });
      expect([await other.on(HEAD), await other.on(FIX), other.record(), other.comments()]).toEqual([commit, '', undefined, []]);
    }
  });

  test('an environment with reviewers holds for every branch: the branch itself gets the commit', async () => {
    const at = await handed({ ci: workflow({ more: 'environment: production' }) });
    at.gitHub.environments.set('production', ['ana']);
    const commit = await at.fix();
    expect(await at.push()).toEqual({ result: 'pushed', commit });
    expect([await at.on(HEAD), await at.on(FIX)]).toEqual([commit, '']);
  });

  test('an accepted kind: the branch itself; another kind than the accepted one: beside it', async () => {
    const at = await handed({ accepted: 'ci_secrets: accepted' });
    const commit = await at.fix();
    expect(await at.push()).toEqual({ result: 'pushed', commit });
    expect(await at.on(FIX)).toBe('');
    const other = await handed({ accepted: 'ci_rights: accepted' });
    await other.fix();
    expect(await other.push()).toMatchObject({ fix: { branch: FIX } });
    expect((await places(other)).head).toBe(true);
  });

  test('escape: no place for the fix: nothing is sent, and the step names the file, the job and both branches', async () => {
    const at = await handed({ ci: workflow({ on: 'push' }) });
    await at.fix();
    const message = await messageOf(at.push());
    expect(message).toStartWith(`Nothing was pushed to ${REPO}: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the job e2e gets secrets.`);
    expect(message).toContain(`\nThe commits cannot go beside it either, to the branch ${FIX}: its CI would give secrets`);
    expect(message).toEndWith(`\nWhen the base branch has the gate already, bring the branch ${HEAD} up to date with it first, and then comment on the pull request.`);
    expect(await places(at)).toEqual({ head: true, fix: '' });
    expect([sends(at), at.record(), at.gitHub.pulls.length, at.comments()]).toEqual([0, undefined, 1, []]);
  });

  test('escape: a job for pull requests into the handed-over branch alone: nothing is sent', async () => {
    // The gate holds for neither event here: the branch is judged by the first file, the fix branch by the second.
    const at = await handed({ files: { '.github/workflows/into.yml': workflow({ on: `{ pull_request: { branches: ['dependabot/**'] } }`, job: 'into' }) } });
    await at.fix();
    expect(await messageOf(at.push())).toContain('In into.yml: the job into gets secrets.');
    expect(await places(at)).toEqual({ head: true, fix: '' });
  });
});

describe("the fix branch is the factory's own", () => {
  const delivered = async () => {
    const at = await handed();
    const first = await at.fix();
    await at.push();
    return { ...at, first };
  };

  test('escape: a branch of that name from somebody else: nothing is sent, and it is not recorded; control: once it is gone, the push makes it', async () => {
    const at = await handed();
    const theirs = await at.person(FIX, { 'theirs.txt': 'theirs\n' });
    const commit = await at.fix();
    for (let i = 0; i < 2; i++) expect(await messageOf(at.push())).toContain(`${REPO} has a branch ${FIX} that the factory did not make. Rename or delete it.`);
    expect(await places(at)).toEqual({ head: true, fix: theirs });
    expect([sends(at), at.record()]).toEqual([0, undefined]);
    // Also at the very commit that was to be pushed.
    await new Git(at.gitHub.dir, { protocol: 'file' }).text(['fetch', '--quiet', at.at.folder(), `+HEAD:refs/heads/${FIX}`]);
    expect(await messageOf(at.push())).toContain('that the factory did not make');
    await at.gitHub.git.text(['update-ref', '-d', `refs/heads/${FIX}`]);
    expect(await at.push()).toMatchObject({ result: 'pushed', commit });
    expect(at.record()).toMatchObject({ made: true, pushedCommit: commit });
  });

  test('on top of the fix that waits', async () => {
    const at = await delivered();
    const second = await at.fix();
    expect(await at.push()).toMatchObject({ result: 'pushed', commit: second });
    expect(await places(at)).toEqual({ head: true, fix: second });
    expect(at.fixPulls()).toMatchObject([{ state: 'open' }]);
  });

  test("the branch was rebuilt: the old fix branch goes at the factory's own commit, and a new pull request comes from the new one", async () => {
    const at = await delivered();
    const rebuilt = await at.person('main', { 'later.txt': 'later\n' });
    await at.gitHub.git.text(['update-ref', `refs/heads/${HEAD}`, rebuilt]);
    await at.startAt(rebuilt);
    const second = await at.fix();
    expect(await at.push()).toMatchObject({ result: 'pushed', commit: second });
    expect([await at.on(HEAD), await at.on(FIX)]).toEqual([rebuilt, second]);
    expect(at.fixPulls().map(({ state }) => state)).toEqual(['closed', 'open']);
    expect(at.record()).toMatchObject({ made: true, pushedCommit: second, number: at.fixPulls()[1]!.number });
  });

  test("escape: a person's commit on the fix branch that the new commit does not hold: nothing is sent or deleted; control: on top of it", async () => {
    const at = await delivered();
    const theirs = await at.person(FIX);
    await at.fix();
    const before = sends(at);
    expect(await at.push()).toMatchObject({ result: 'moved', fix: { branch: FIX } });
    expect([await places(at), sends(at)]).toEqual([{ head: true, fix: theirs }, before]);
    const step = at.startPush();
    expect(await step.exited).toBe(1);
    expect(await new Response(step.stderr).text()).toContain(`The branch ${FIX} on GitHub has commits that are not in the ticket's worktree`);
    await at.startAt(theirs);
    const second = await at.fix();
    expect(await at.push()).toMatchObject({ result: 'pushed', commit: second });
    expect(await places(at)).toEqual({ head: true, fix: second });
  });

  test("escape: a run that starts from a person's commit and adds nothing: that commit is not recorded as the factory's, and is not deleted later; control: the factory's own is", async () => {
    const at = await delivered();
    const own = at.record()!.pushedCommit!;
    const theirs = await at.person(FIX);
    await at.startAt(theirs);
    expect(await at.push()).toMatchObject({ result: 'current', commit: theirs, fix: { branch: FIX } });
    expect(at.record()).toMatchObject({ pushedCommit: own });
    // The next fix does not hold it, as after a rebase.
    await at.startAt(at.before);
    await at.fix();
    expect(await at.push()).toMatchObject({ result: 'moved' });
    expect(await places(at)).toEqual({ head: true, fix: theirs });
    await at.gitHub.git.text(['update-ref', `refs/heads/${FIX}`, own]);
    expect(await at.push()).toMatchObject({ result: 'pushed' });
  });

  test('a commit that reached GitHub before the factory was killed is known as its own', async () => {
    const at = await delivered();
    const first = at.record()!.pushedCommit!;
    const second = await at.fix();
    await at.push();
    // As it was before the answer of GitHub was recorded.
    at.options.store.transaction(db => db.run('UPDATE pull_request_fix SET pushed_commit = ?, sending_commit = ?', [first, second]));
    await at.startAt(at.before);
    const third = await at.fix();
    expect(await at.push()).toMatchObject({ result: 'pushed', commit: third });
    expect(await places(at)).toEqual({ head: true, fix: third });
    expect(at.record()).toMatchObject({ pushedCommit: third });
    expect(at.record()).not.toHaveProperty('sendingCommit');
  });

  test('escape: a commit that somebody pushed while the factory was about to delete the branch stays; control: at the expected commit it is deleted', async () => {
    const at = await delivered();
    const clone = <T>(work: (clone: Clone) => Promise<T>) => Clone.use(at.options.layout, REPO, at.options, work);
    const theirs = await at.person(FIX);
    expect(await clone(clone => clone.deleteBranchAt(FIX, at.first))).toBe('moved');
    expect(await at.on(FIX)).toBe(theirs);
    expect(await clone(clone => clone.deleteBranchAt(FIX, theirs))).toBe('deleted');
    expect(await at.on(FIX)).toBe('');
  });

  test('a fix branch that is gone is made again', async () => {
    const at = await delivered();
    await at.gitHub.git.text(['update-ref', '-d', `refs/heads/${FIX}`]);
    expect(await at.push()).toMatchObject({ result: 'pushed', commit: at.first });
    expect(await places(at)).toEqual({ head: true, fix: at.first });
  });

  test('once the workflow changed so that nothing is found, the commits go to the branch itself, with the fix in them', async () => {
    const at = await delivered();
    await at.startAt(await at.person(FIX, { [WORKFLOW]: workflow({ secret: 'GITHUB_TOKEN' }) }));
    await put(at.gitHub, { [WORKFLOW]: workflow({ secret: 'GITHUB_TOKEN' }) });
    const second = await at.fix();
    expect(await at.push()).toEqual({ result: 'pushed', commit: second });
    expect(await at.on(HEAD)).toBe(second);
  });

  test('a run starts from the fix that waits, when it holds the head', async () => {
    const at = await delivered();
    await at.startAt(at.before);
    const wish = { repo: REPO, title: 'Bump lodash', base: 'main', branch: HEAD, follow: `refs/heads/${HEAD}`, fix: FIX };
    expect(await ensureWorktree(at.options, TICKET, wish)).not.toHaveProperty('dropped');
    expect((await at.at.git().text(['rev-parse', 'HEAD'])).trim()).toBe(at.first);
  });
});
