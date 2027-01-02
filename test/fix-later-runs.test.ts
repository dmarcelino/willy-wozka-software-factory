// Runs for a pull request that was handed over, while a fix of the factory's waits beside its branch, and after that
// (spec pull-request-tickets, "A later run builds on a fix that waits"): docs/pull-requests.md.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { pushWork } from '../src/host-steps/host-steps.ts';
import { put } from './ci-at.ts';
import { fixWaiting, HEAD } from './fix-waiting.ts';
import { AUTHOR } from './git-repos.ts';
import { REPO } from './ticket-factory.ts';

setDefaultTimeout(120_000);

describe('a fix that waits beside the branch of a pull request', () => {
  test('a comment before the merge: the run starts with the fix, and its commit goes on top of it', async () => {
    const at = await fixWaiting();
    expect(await at.asked()).toBe(at.first);
    expect(at.dropped()).toEqual([]);
    const second = await at.fix('fixed, with types\n');
    expect(second).toMatchObject({ result: 'pushed', fix: { branch: at.branch, number: at.pullOfFix } });
    expect((await at.gitHub.git.text(['rev-list', `${at.sha}..${at.branch}`])).trim().split('\n')).toEqual([second.commit, at.first]);
    expect(await at.headOf(HEAD)).toBe(at.sha);
  });

  test("a person's commit on the fix branch is in the next run", async () => {
    const at = await fixWaiting();
    const theirs = await at.pushed({ 'types.ts': 'theirs\n' }, { branch: at.branch, onto: at.branch });
    expect(await at.asked()).toBe(theirs);
  });

  test('a newer commit on the branch of the pull request, as after "Update branch": the run starts from it, and says that the fix is left out', async () => {
    const at = await fixWaiting();
    const newer = await at.pushed({ 'README.md': 'moved on\n' }, { branch: HEAD, onto: HEAD });
    expect(await at.asked()).toBe(newer);
    expect([at.dropped().length, at.left().length]).toEqual([0, 1]);
  });

  test("escape: a person's commit that a run started from and added nothing to: the fix branch stays at the end", async () => {
    const at = await fixWaiting();
    const theirs = await at.pushed({ 'types.ts': 'theirs\n' }, { branch: at.branch, onto: at.branch });
    expect(await at.asked()).toBe(theirs);
    expect(await pushWork(at.options, at.ref)).toMatchObject({ result: 'current', fix: { branch: at.branch } });
    at.gitHub.act.close(at.number, 'ana');
    await at.pass();
    expect(at.stage(at.ref)).toBe('ended');
    expect(await at.headOf(at.branch)).toBe(theirs);
  });

  test('after its merge, with a commit for the merge and the fix branch still there: the run starts from the branch of the pull request', async () => {
    const at = await fixWaiting();
    const tree = (await at.gitHub.git.text(['rev-parse', `${at.first}^{tree}`])).trim();
    const merged = (await at.gitHub.git.text(['commit-tree', tree, '-p', at.sha, '-p', at.first, '-m', 'Merge'], { author: AUTHOR })).trim();
    await at.gitHub.git.text(['update-ref', `refs/heads/${HEAD}`, merged]);
    at.gitHub.act.merge(at.pullOfFix, 'ana');
    await at.pass();
    // Its merge is no event of the ticket.
    expect([at.stage(at.ref), at.workflows(at.ref).length]).toEqual(['review', 1]);
    expect(await at.asked()).toBe(merged);
    expect([at.dropped(), at.left()]).toEqual([[], []]);
  });

  test('after a squashed merge: the run starts from the new head', async () => {
    const at = await fixWaiting();
    const squashed = await at.pushed({ 'src/cart.ts': 'fixed\n' }, { branch: HEAD, onto: HEAD });
    expect(await at.asked()).toBe(squashed);
    expect([at.dropped().length, at.left().length]).toEqual([0, 1]);
  });

  test('after a rebase by the author: the run starts from the new head without the earlier fix, and the next fix takes the place of the old one', async () => {
    const at = await fixWaiting();
    const rebased = await at.pushed({ 'package.json': '{"lodash":"4.17.23"}\n' }, { branch: HEAD });
    expect(await at.asked()).toBe(rebased);
    // What was pushed beside the branch is still there, and the run says that it starts without it.
    expect(at.dropped()).toEqual([]);
    expect(at.left()).toEqual([`${REPO} #${at.number}: the run starts without the fix on ${at.branch}, because the pull request's branch has commits that it does not hold. The next fix that is pushed there takes its place.`]);
    const second = await at.fix('fixed again\n');
    expect(second).toMatchObject({ result: 'pushed', fix: { branch: at.branch } });
    expect(second.fix!.number).not.toBe(at.pullOfFix);
    expect((await at.gitHub.git.text(['rev-list', `main..${at.branch}`])).trim().split('\n')).toEqual([second.commit, rebased]);
  });

  test('the fix branch is gone: the run starts from the branch of the pull request', async () => {
    const at = await fixWaiting();
    await at.gitHub.git.text(['update-ref', '-d', `refs/heads/${at.branch}`]);
    expect(await at.asked()).toBe(at.sha);
  });

  test("once CI gives nothing there any more: the next commits go to the pull request's own branch, with the fix in them", async () => {
    const at = await fixWaiting();
    await put(at.gitHub, { '.github/workflows/test.yml': undefined });
    await at.pushed({ 'later.txt': 'later\n' }, { branch: at.branch, onto: at.branch });
    await put(at.gitHub, { '.github/workflows/test.yml': undefined }, at.branch);
    await at.asked();
    const second = await at.fix('fixed, with types\n');
    expect(second).not.toHaveProperty('fix');
    expect(await at.headOf(HEAD)).toBe(second.commit);
    expect((await at.gitHub.git.text(['rev-list', `${at.sha}..${HEAD}`])).split('\n')).toContain(at.first);
  });
});
