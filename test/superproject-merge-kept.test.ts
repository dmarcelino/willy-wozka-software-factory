// What a merge of one of several pull requests keeps when not everything on the ticket's branch was merged, or GitHub does
// not delete it: the rest of test/superproject-merge.test.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { commitWork, openMissing, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { AUTHOR } from './git-repos.ts';
import { API, BRANCH, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { inReview, isBack, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

const review = (at: InReview, repo: string, text: string) => at.gitHubs[repo]!.act.review(at.pullOf(repo), 'bob', 'COMMENTED', { body: text });

describe('a merge of one, and what is kept', () => {
  test('later commits on the ticket\'s branch: branch and worktree stay; control: without them they go', async () => {
    const at = await inReview();
    at.write({ 'libs/api/src/api.ts': 'newer\n' });
    await commitWork(at.options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'More') });
    await at.merge(API);
    await at.pass();
    expect(at.events('merged')).toEqual(['done']);
    expect(await at.onGitHub(API)).not.toBe('');
    expect(at.read('libs/api/src/api.ts')).toBe('newer\n');
    expect(at.out.at(-1)).toContain('has other commits');

    const other = await inReview();
    await other.merge(API);
    await other.pass();
    expect(await other.onGitHub(API)).toBe('');
    expect(other.read('libs/api/src/api.ts')).toBe('new\n');
  });

  test('a commit that a person pushed to the branch after the merge: nothing is deleted', async () => {
    const at = await inReview();
    await at.merge(API);
    const tip = await at.onGitHub(API);
    const theirs = (await at.api.git.text(['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'theirs'], { author: AUTHOR })).trim();
    await at.api.git.text(['update-ref', `refs/heads/${BRANCH}`, theirs]);
    await at.pass();
    expect(await at.onGitHub(API)).toBe(theirs);
    expect(at.events('merged')).toEqual(['done']);
    expect(at.out.at(-1)).toContain('has other commits');
  });

  test('merged after "Update branch" on GitHub\'s page: the local branch is behind what was merged, and goes', async () => {
    const at = await inReview();
    const tip = await at.onGitHub(API);
    const updated = (await at.api.git.text(['commit-tree', `${tip}^{tree}`, '-p', tip, '-p', await at.onGitHub(API, 'main'), '-m', 'updated'], { author: AUTHOR })).trim();
    await at.api.git.text(['update-ref', `refs/heads/${BRANCH}`, updated]);
    await at.merge(API, { squash: true });
    await at.pass();
    expect(await at.onGitHub(API)).toBe('');
    expect(await isBack(at)).toBe(true);
  });

  test('GitHub refuses to delete the branch: the worktree stays with it, and wozka watch says so', async () => {
    const at = await inReview();
    at.api.protectedBranches.add(BRANCH);
    await at.merge(API);
    await at.pass();
    expect(at.events('merged')).toEqual(['done']);
    expect(await isBack(at)).toBe(false);
    expect(at.out.at(-1)).toContain('because GitHub still has its branch');
    expect(at.err.some(line => line.includes(`in ${API}`) && line.includes('protected branch'))).toBe(true);
  });

  test('GitHub gives no answer for the branch: the event stays new, the worktree stays, and the next pass does both', async () => {
    const at = await inReview();
    await at.merge(API);
    at.api.intercept = request => (request.method === 'DELETE' ? new Response('oops', { status: 502 }) : undefined);
    await at.pass();
    expect(at.events('merged')).toEqual(['new']);
    expect(await isBack(at)).toBe(false);
    at.api.intercept = undefined;
    await at.pass();
    expect(at.events('merged')).toEqual(['done']);
    expect(await isBack(at)).toBe(true);
  });

  test('during a fix run that then pushes another commit there: the run opens a new pull request, and the commit is not lost', async () => {
    const at = await inReview();
    at.holding();
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    await at.merge(API);
    await at.start();
    at.write({ 'libs/api/orders.ts': 'later\n' });
    await commitWork(at.options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Later') });
    await pushWork(at.options, TICKET);
    expect(await openMissing(at.options, TICKET, { text: '.wozka/out/pull-request.md' })).toMatchObject({ result: 'opened', pulls: [{ repo: API, number: 102 }] });
    at.go();
    await at.dispatcher.settled();
    const tip = await at.onGitHub(API);
    await at.pass();
    expect(at.events('merged')).toEqual(['done']);
    expect(await at.onGitHub(API)).toBe(tip);
    expect(at.read('libs/api/orders.ts')).toBe('later\n');
    expect(at.out.at(-1)).toContain('another pull request comes from it');
    expect(at.stage()).toBe('review');
  });

  /** A fix run that changes only the superproject, after the pull request of the API was merged. */
  const fixPlatform = async (at: InReview) => {
    at.write({ 'docs/orders.md': 'fixed\n' });
    await commitWork(at.options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Fix') });
    const pushed = await pushWork(at.options, TICKET);
    return { pushed, missing: await openMissing(at.options, TICKET, { text: '.wozka/out/pull-request.md' }) };
  };
  for (const squash of [false, true]) {
    test(`merged ${squash ? 'as one commit' : 'with a merge commit'} during a fix run that adds nothing there: no second pull request, and a branch that GitHub deleted stays gone`, async () => {
      const at = await inReview();
      await at.merge(API, { squash });
      await at.api.git.text(['update-ref', '-d', `refs/heads/${BRANCH}`]);
      const { pushed, missing } = await fixPlatform(at);
      expect(pushed.repos?.map(({ repo, result }) => [repo, result])).toEqual([[PLATFORM, 'pushed']]);
      expect(missing).toEqual({ result: 'nothing', pulls: [] });
      expect(at.api.pulls).toHaveLength(1);
      expect(await at.onGitHub(API)).toBe('');
      await at.pass();
      expect(at.events('merged')).toEqual(['done']);
      expect(await isBack(at)).toBe(true);
    });
  }

  test('merged after the run took over the base branch there: that merge alone opens no second pull request', async () => {
    const at = await inReview();
    await at.change(API, { 'other.ts': 'of a colleague\n' });
    expect(await updateWork(at.options, TICKET, { author: AUTHOR })).toMatchObject({ result: 'updated' });
    await at.merge(API, { squash: true });
    const { missing } = await fixPlatform(at);
    expect(missing).toEqual({ result: 'nothing', pulls: [] });
    expect(at.api.pulls).toHaveLength(1);
  });
});
