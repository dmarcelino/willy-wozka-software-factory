// An approving review of a story's spec pull request that the factory's GitHub App opened (spec spec-approval): when it starts
// the build. Set up as test/spec-approval.test.ts, which has the other ways to approve. Escape tests are marked: each has
// its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { STALE_APPROVAL_COMMENT } from '../src/spec/approval.ts';
import { eventsOf } from '../src/state/events.ts';
import { AUTHOR } from './git-repos.ts';
import { inSpecApproval } from './spec-at.ts';
import { writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

describe('an approving review, when the app opened the spec pull request', () => {
  const withApp = () => inSpecApproval({ app: 123456, config: 'apps: { acme: { id: 123456, spec_pull_requests: true } }\n' });
  const told = (at: Awaited<ReturnType<typeof withApp>>) => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(STALE_APPROVAL_COMMENT));

  test('of the commit pushed last: story-build starts for it, once', async () => {
    const at = await withApp();
    expect(at.gitHub.pulls[0]!.user.login).toBe('acme-wozka[bot]');
    const review = await at.gitHub.act.review(at.pull, 'ana', 'APPROVED');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.runs('spec-fix')).toEqual([]);
    expect(eventsOf(at.store, at.ref).filter(({ kind }) => kind === 'approval' || kind === 'review')).toMatchObject([{ kind: 'approval', key: `approval-review-${review.id}`, commit: at.pushed(), via: 'review', comment: `review-${review.id}`, state: 'done' }]);
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
  });

  test('escape: of the commit before the one pushed last, read after that push: no run, and it is told; control: one of the last commit starts story-build', async () => {
    const at = await withApp();
    const first = at.pushed();
    await at.gitHub.act.review(at.pull, 'ana', 'APPROVED');
    await at.revise('## Why\n\nWith a date filter.\n');
    await at.pass();
    expect(eventsOf(at.store, at.ref).find(({ kind }) => kind === 'approval')?.commit).toBe(first);
    expect(at.runs('story-build')).toEqual([]);
    expect(told(at)).toMatchObject([{ user: { login: 'acme-wozka[bot]' } }]);
    await at.gitHub.act.review(at.pull, 'ana', 'APPROVED');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(told(at)).toHaveLength(1);
  });

  test('with a text: the build starts for the spec as it is, and it is said, without the text, that nobody reads it', async () => {
    const at = await withApp();
    const review = await at.gitHub.act.review(at.pull, 'ana', 'APPROVED', { body: 'and add a date filter' });
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.runs('spec-fix')).toEqual([]);
    expect(at.polled).toContain(`${at.at12.split(' ')[0]} #${at.pull}: the approving review ${review.id} has a text, which the build does not read. To change the spec, comment there or request changes.`);
    expect([...at.polled, ...at.err, ...at.out].join('\n')).not.toContain('date filter');
  });

  test('escape: of a colleague who is not on the list: answered as a comment, no build; one that asks for changes, by the developer, too', async () => {
    const at = await withApp();
    await at.gitHub.act.review(at.pull, 'bob', 'APPROVED');
    await at.pass();
    expect([at.runs('story-build'), at.runs('spec-fix')]).toEqual([[], ['succeeded']]);
    await at.gitHub.act.review(at.pull, 'ana', 'CHANGES_REQUESTED', { body: 'approved' });
    await at.pass();
    expect([at.runs('story-build'), at.runs('spec-fix')]).toEqual([[], ['succeeded', 'succeeded']]);
    // Control: someone on the list.
    await at.gitHub.act.review(at.pull, 'rui-acme', 'APPROVED');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
  });

  test('dismissed before it was read: no approval, and no build', async () => {
    const at = await withApp();
    (await at.gitHub.act.review(at.pull, 'ana', 'APPROVED')).state = 'DISMISSED';
    await at.pass();
    expect(at.events('approval')).toEqual([]);
    expect(at.runs('story-build')).toEqual([]);
  });

  test('of the code pull request it is a review, as before', async () => {
    const at = await withApp();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    writeFiles(at.folder, { 'export.ts': 'export {};\n', '.wozka/out/commit.md': 'Export orders', '.wozka/out/p.md': 'Export orders' });
    await commitWork(at.options, at.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, at.ref);
    const code = await openPullRequest(at.options, at.ref, { text: '.wozka/out/p.md' });
    await at.gitHub.act.review(code.number, 'ana', 'APPROVED');
    await at.poll();
    expect(eventsOf(at.store, at.ref).at(-1)).toMatchObject({ kind: 'review', thread: String(code.number) });
  });
});
