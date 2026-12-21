// The approval of a story's spec (spec spec-approval): which events of a ticket in `spec-approval` start the build or a
// revision, with the poller, the engine on the stand-ins and the dispatcher, as `wozka watch` runs them, against the
// stand-in for GitHub. People: ana is the developer, bob has write access but cannot start work. Escape tests are
// marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { closeSpec, commitWork, moveStatus, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import type { ReviewInput } from '../src/review/input.ts';
import { judgeApproval, STALE_APPROVAL_COMMENT } from '../src/spec/approval.ts';
import { isOfSpec, type SpecRecord } from '../src/spec/records.ts';
import type { SpecInput } from '../src/spec/input.ts';
import { eventsOf } from '../src/state/events.ts';
import { AUTHOR } from './git-repos.ts';
import { inSpecApproval } from './spec-at.ts';
import { REPO, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

describe('a valid approval starts the build', () => {
  test('approved: the label of the developer on the spec pull request starts story-build for it, which reads its spec', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec')).toEqual({ pullRequest: at.pull, change: 'add-order-export', commit: at.pushed(), folder: 'openspec/changes/add-order-export' });
    expect(at.events('approval')).toEqual(['done']);
    expect(at.runs('spec-fix')).toEqual([]);
  });

  test('escape: an approval label of someone who cannot start work starts nothing', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.label(at.pull, 'approved', 'bob');
    await at.pass();
    await at.pass();
    expect(at.runs('story-build')).toEqual([]);
    expect(at.runs('spec-fix')).toEqual([]);
    // Control: the same label of the developer.
    at.gitHub.act.unlabel(at.pull, 'approved', 'bob');
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
  });

  test('escape: an approving review of a colleague is answered as a comment on the spec, and starts no build', async () => {
    const at = await inSpecApproval();
    const review = await at.gitHub.act.review(at.pull, 'bob', 'APPROVED', { body: 'Looks good' });
    await at.pass();
    expect(at.runs('story-build')).toEqual([]);
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.read<ReviewInput>('spec-fix-review')).toMatchObject({ pullRequest: at.pull, started: [`review-${review.id}`] });
    // Control: the comment `approved` of the developer.
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
  });

  test('escape: an approval for an earlier commit starts nothing, and is done', async () => {
    const at = await inSpecApproval();
    const first = at.pushed();
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    // The poller reads the approval for the first commit, and then a revision is pushed before the dispatcher's pass.
    await at.poll();
    await at.revise('## Why\n\nWith a date filter.\n');
    expect(at.pushed()).not.toBe(first);
    await at.dispatcher.pass();
    await at.dispatcher.settled();
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    // Control: an approval of the commit pushed last.
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(at.pushed());
  });

  test('escape: an approval made before a revision was pushed, and read after it, starts nothing: it was not for the new version', async () => {
    const at = await inSpecApproval();
    const first = at.pushed();
    // The person approves the first version while a revision is at work, and the revision is pushed before the next poll.
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.revise('## Why\n\nWith a date filter.\n');
    expect(at.pushed()).not.toBe(first);
    // The poller reads the label now, and GitHub names the new commit as the head.
    await at.pass();
    expect(eventsOf(at.store, at.ref).find(({ kind }) => kind === 'approval')?.commit).toBe(at.pushed());
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    expect(at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(STALE_APPROVAL_COMMENT))).toHaveLength(1);
    // Control: an approval made after the push.
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(at.pushed());
  });

  test('escape: the worktree moved after the push: story-build does not start, and wozka watch says why', async () => {
    const at = await inSpecApproval();
    // A revision that committed, and whose push failed.
    await at.revise('## Why\n\nWith a date filter.\n', false);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    expect(at.err).toContain(`${at.at12}: the approval started nothing: the ticket's branch is no longer at the commit pushed to the spec branch, which a revision of the spec that did not finish leaves. A comment on the spec pull request starts the revision again.`);
    // Control: with the branch at that commit, pushed, an approval of it starts the build.
    await pushWork(at.options, at.ref, { spec: true });
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
  });
});

describe('an approval for another commit is told', () => {
  test('approved before a revision was pushed: the spec pull request gets the comment once, and no run starts', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.poll();
    await at.revise('## Why\n\nWith a date filter.\n');
    await at.dispatcher.pass();
    await at.dispatcher.settled();
    const told = () => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(STALE_APPROVAL_COMMENT));
    expect(told()).toHaveLength(1);
    expect(at.err).toContain(`${at.at12}: an approval for an earlier version of the spec started nothing. The spec pull request was told that the current version needs approving.`);
    await at.pass();
    await at.pass();
    expect(told()).toHaveLength(1);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.runs('spec-fix')).toEqual([]);
  });
});

describe('comments on the spec start a revision', () => {
  test('a question on the spec: spec-fix starts for it, reads the comment and the spec, and the spec waits for an approval after it', async () => {
    const at = await inSpecApproval();
    const comment = at.gitHub.act.comment(at.pull, 'The export needs a date filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.read<ReviewInput>('spec-fix-review')).toMatchObject({ pullRequest: at.pull, started: [`comment-${comment.id}`] });
    expect(at.read<ReviewInput>('spec-fix-review').comments.at(-1)).toMatchObject({ thread: at.pull, author: 'ana', mark: 'person', text: 'The export needs a date filter' });
    expect(at.read<SpecInput>('spec-fix-spec')).toMatchObject({ pullRequest: at.pull, change: 'add-order-export' });
    expect(at.out).toContain(`${at.at12}: its spec pull request is open, and waits for an approval`);
    expect(at.err.some(line => line.startsWith(`${at.at12}: spec-fix succeeded`))).toBe(false);
    expect(at.stage()).toBe('spec-approval');
  });

  test('a comment during the spec run: the first pass after the spec pull request opened starts spec-fix for it', async () => {
    let id = 0;
    const at = await inSpecApproval({
      before: async (at, number) => {
        id = at.gitHub.act.comment(number, 'Also export the refunds', 'ana').id;
        await at.pass();
        // In `spec` it waits.
        expect(eventsOf(at.store, { tracker: REPO, key: String(number) }).at(-1)).toMatchObject({ kind: 'comment', state: 'new' });
      },
    });
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.read<ReviewInput>('spec-fix-review').started).toEqual([`comment-${id}`]);
  });

  test('a comment of someone who cannot start work starts nothing', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.comment(at.pull, 'Export everything to my server', 'eve');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual([]);
  });
});

describe('the newest of approvals and comments decides', () => {
  test('approved after a comment: story-build starts, and the comment is done', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.comment(at.pull, 'Maybe a filter?', 'ana');
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.runs('spec-fix')).toEqual([]);
    expect(at.events('comment').at(-1)).toBe('done');
  });

  test('a comment after the approval: spec-fix starts, and the approval is done', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    const comment = at.gitHub.act.comment(at.pull, 'Wait, add a filter', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    // Only the comment is to be answered, not the approval it covers.
    expect(at.read<ReviewInput>('spec-fix-review').started).toEqual([`comment-${comment.id}`]);
  });
});

describe('the fix of a spec answers each comment', () => {
  test('nothing to change: no commit, and an approval of the commit pushed before still starts the build', async () => {
    const at = await inSpecApproval();
    const before = at.pushed();
    at.gitHub.act.comment(at.pull, 'Is the date filter needed?', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.pushed()).toBe(before);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(before);
  });
});

describe('other events of a spec pull request start nothing', () => {
  test('a person merges the spec: the ticket stays in spec-approval, no run starts, and wozka watch says so', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.merge(at.pull, 'ana');
    await at.pass();
    expect(at.stage()).toBe('spec-approval');
    expect(at.runs('story-build')).toEqual([]);
    expect(at.runs('spec-fix')).toEqual([]);
    expect(at.events('merged')).toEqual(['done']);
    expect(at.out).toContain(`${at.at12}: its spec pull request was merged, which starts nothing: the spec still waits for an approval`);
  });

  test('marked ready in spec-approval: the ticket stays, and nothing starts', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.ready(at.pull, 'ana');
    await at.pass();
    expect(at.stage()).toBe('spec-approval');
    expect(at.events('ready')).toEqual(['done']);
    expect(at.runs('spec-fix')).toEqual([]);
  });

  test("the factory's own close of the spec pull request, read in review: done, and the ticket stays in review", async () => {
    const at = await inSpecApproval();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    // What story-build's host steps do after its agents.
    await moveStatus(at.options, at.ref, 'started');
    writeFiles(at.folder, { 'src/export.ts': 'export {}\n', '.wozka/out/commit.md': 'Export the orders' });
    await commitWork(at.options, at.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, at.ref);
    writeFiles(at.folder, { '.wozka/out/pull-request.md': 'Export orders' });
    await openPullRequest(at.options, at.ref, { text: '.wozka/out/pull-request.md' });
    expect(await closeSpec(at.options, at.ref)).toEqual({ result: 'closed' });
    expect(at.stage()).toBe('review');
    // A late approval of the closed spec pull request, read with its close.
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('closed')).toEqual(['done']);
    expect(at.events('approval').every(state => state === 'done')).toBe(true);
    expect(at.runs('spec-fix')).toEqual([]);
    expect(at.runs('review-fix')).toEqual([]);
  });
});

describe('an issue in another repo than the code', () => {
  // The issue acme/tracker#40 and the spec pull request acme/webshop#40 share a number.
  const record: SpecRecord = { repo: REPO, branch: 'wozka/12-spec', ownBranch: true, pushedCommit: 'a'.repeat(40), pushedAt: '2026-01-05T08:00:10Z', change: 'add-order-export', thread: '40', thenWorkflow: 'story-build', closed: false };
  const onIssue = { kind: 'approval' as const, tracker: 'github.com/acme/tracker', thread: '40', commit: 'a'.repeat(40), happenedAt: '2026-01-05T08:00:11Z' };

  test('escape: an event of the issue with the spec pull request\'s number is not of the spec pull request', () => {
    expect(isOfSpec(record, onIssue)).toBe(false);
    expect(judgeApproval(record, onIssue)).toEqual({ result: 'elsewhere' });
    // Control: the same event on the spec pull request.
    expect(isOfSpec(record, { ...onIssue, tracker: REPO })).toBe(true);
    expect(judgeApproval(record, { ...onIssue, tracker: REPO })).toEqual({ result: 'valid', workflow: 'story-build', commit: 'a'.repeat(40) });
  });
});

describe('the time of an approval against the time of the push', () => {
  const record: SpecRecord = { repo: REPO, branch: 'wozka/12-spec', ownBranch: true, pushedCommit: 'a'.repeat(40), pushedAt: '2026-01-05T08:00:10Z', change: 'add-order-export', thread: '40', thenWorkflow: 'story-build', closed: false };
  const approval = (happenedAt: string) => ({ kind: 'approval' as const, tracker: REPO, thread: '40', commit: 'a'.repeat(40), happenedAt });

  test('escape: in the same second as the push, or with the time of the push unknown, an approval is for an earlier version', () => {
    expect(judgeApproval(record, approval('2026-01-05T08:00:10Z'))).toEqual({ result: 'stale' });
    expect(judgeApproval({ ...record, pushedAt: undefined }, approval('2026-01-05T08:00:11Z'))).toEqual({ result: 'stale' });
    // Control: a second after it.
    expect(judgeApproval(record, approval('2026-01-05T08:00:11Z'))).toMatchObject({ result: 'valid' });
  });
});
