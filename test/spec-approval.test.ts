// The approval of a story's spec (spec spec-approval): which events of a ticket in `spec-approval` start the build or a
// revision, with the poller, the engine on the stand-ins and the dispatcher, as `wozka watch` runs them, against the
// stand-in for GitHub. People: ana is the developer, bob has write access but cannot start work. Escape tests are
// marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeSpec, commitWork, moveStatus, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import type { ReviewInput } from '../src/review/input.ts';
import { judgeApproval, STALE_APPROVAL_COMMENT } from '../src/spec/approval.ts';
import { findSpec, isOfSpec, type SpecRecord } from '../src/spec/records.ts';
import { notTakenComment, takeSpecCommits } from '../src/spec/take.ts';
import type { SpecInput } from '../src/spec/input.ts';
import { eventsOf } from '../src/state/events.ts';
import { branchCommit } from '../src/worktree/push.ts';
import { AUTHOR } from './git-repos.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { API, TICKET } from './superproject-at.ts';
import { stopSuperproject, superprojectAtGitHub } from './superproject-at-github.ts';
import { inSpecApproval } from './spec-at.ts';
import { REPO, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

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
  const record: SpecRecord = { repo: REPO, branch: 'wozka/12-spec', ownBranch: true, pushedCommit: 'a'.repeat(40), pushedAt: '2026-01-05T08:00:10Z', change: 'add-order-export', thread: '40', thenWorkflow: 'story-build', closed: false, byDeveloper: false };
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
  const record: SpecRecord = { repo: REPO, branch: 'wozka/12-spec', ownBranch: true, pushedCommit: 'a'.repeat(40), pushedAt: '2026-01-05T08:00:10Z', change: 'add-order-export', thread: '40', thenWorkflow: 'story-build', closed: false, byDeveloper: false };
  const approval = (happenedAt: string) => ({ kind: 'approval' as const, tracker: REPO, thread: '40', commit: 'a'.repeat(40), happenedAt });

  test('escape: in the same second as the push, or with the time of the push unknown, an approval is for an earlier version', () => {
    expect(judgeApproval(record, approval('2026-01-05T08:00:10Z'))).toEqual({ result: 'stale' });
    expect(judgeApproval({ ...record, pushedAt: undefined }, approval('2026-01-05T08:00:11Z'))).toEqual({ result: 'stale' });
    // Control: a second after it.
    expect(judgeApproval(record, approval('2026-01-05T08:00:11Z'))).toMatchObject({ result: 'valid' });
  });
});

type InSpecApproval = Awaited<ReturnType<typeof inSpecApproval>>;

/**
 * A person pushes a commit to the factory's spec branch on GitHub, with `files` and `links` (name to target) changed in
 * the branch's head, on top of the head or of `onto`, which rewrites the branch. Returns the commit.
 */
async function personPushes(at: InSpecApproval, files: Record<string, string>, { links = {}, onto }: { links?: Record<string, string>; onto?: string } = {}): Promise<string> {
  const { git } = at.gitHub;
  const branch = findSpec(at.store, at.ref)!.branch;
  const head = (await git.text(['rev-parse', `refs/heads/${branch}`])).trim();
  const dir = tempDir();
  const index = join(dir, 'index');
  await git.text(['read-tree', head], { index });
  const add = async (name: string, content: string, mode: string) => {
    writeFileSync(join(dir, 'file'), content);
    const id = (await git.text(['hash-object', '-w', '--no-filters', join(dir, 'file')])).trim();
    await git.text(['update-index', '--add', '--cacheinfo', `${mode},${id},${name}`], { index, exactNames: true });
  };
  for (const [name, content] of Object.entries(files)) await add(name, content, '100644');
  for (const [name, target] of Object.entries(links)) await add(name, target, '120000');
  const tree = (await git.text(['write-tree'], { index })).trim();
  const parent = onto === undefined ? head : (await git.text(['rev-parse', onto])).trim();
  const commit = (await git.text(['commit-tree', tree, '-p', parent, '-m', 'Edit the spec'], { author: AUTHOR })).trim();
  await git.text(['update-ref', `refs/heads/${branch}`, commit]);
  return commit;
}

const CHANGE = 'openspec/changes/add-order-export';
const notTaken = (at: InSpecApproval) => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.includes('were not taken')).map(({ body }) => body);
const stale = (at: InSpecApproval) => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body.startsWith(STALE_APPROVAL_COMMENT));
const specBranch = (at: InSpecApproval) => findSpec(at.store, at.ref)!.branch;

describe("a person's commits on the spec branch are taken", () => {
  test('a person edits the spec: spec-fix starts with the worktree at their commit, and its push adds its revision on top, without force', async () => {
    const at = await inSpecApproval();
    const theirs = await personPushes(at, { [`${CHANGE}/proposal.md`]: '## Why\n\nOrders and refunds can be exported.\n' });
    at.gitHub.act.comment(at.pull, 'Also handle refunds', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('spec-fix-spec').commit).toBe(theirs);
    expect(await branchCommit(at.options, at.ref)).toBe(theirs);
    expect(readFileSync(join(at.folder, CHANGE, 'proposal.md'), 'utf8')).toBe('## Why\n\nOrders and refunds can be exported.\n');
    expect(findSpec(at.store, at.ref)).toMatchObject({ pushedCommit: theirs, takenAt: expect.any(String) });
    expect(at.out).toContain(`${at.at12}: took the commits a person pushed to its spec branch, up to ${theirs.slice(0, 7)}`);
    // What spec-fix's host steps do: the revision is pushed on top of the person's commit.
    expect(await (async () => {
      writeFiles(at.folder, { [`${CHANGE}/proposal.md`]: '## Why\n\nOrders and refunds can be exported, with a date filter.\n', '.wozka/out/commit.md': 'Revise the export' });
      await commitWork(at.options, at.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
      return await pushWork(at.options, at.ref, { spec: true });
    })()).toMatchObject({ result: 'pushed' });
    expect((await at.gitHub.git.text(['rev-parse', `refs/heads/${specBranch(at)}^`])).trim()).toBe(theirs);
    // A push of the factory's own: the time of the push counts again.
    expect(findSpec(at.store, at.ref)).toMatchObject({ pushedCommit: at.pushed(), pushedAt: expect.any(String) });
    expect(findSpec(at.store, at.ref)?.takenAt).toBeUndefined();
  });

  test('taken once: the same head again takes nothing, and the record is unchanged', async () => {
    const at = await inSpecApproval();
    const theirs = await personPushes(at, { [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Export the orders\n' });
    expect(await takeSpecCommits(at.options, at.ref)).toMatchObject({ result: 'taken', commit: theirs });
    const record = findSpec(at.store, at.ref);
    at.gitHub.clockTo(Date.parse(at.gitHub.now()) + 60_000);
    expect(await takeSpecCommits(at.options, at.ref)).toEqual({ result: 'nothing' });
    expect(findSpec(at.store, at.ref)).toEqual(record);
    expect(await branchCommit(at.options, at.ref)).toBe(theirs);
  });

  test("approval of a person's commit that was taken: story-build starts for it", async () => {
    const at = await inSpecApproval();
    const theirs = await personPushes(at, { [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Export the orders\n' });
    // Taken at an earlier pass.
    expect(await takeSpecCommits(at.options, at.ref)).toMatchObject({ result: 'taken' });
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(theirs);
    expect(stale(at)).toEqual([]);
  });

  test("escape: an approval given before the factory first read a person's commit starts nothing, and is told; control: one after it starts story-build", async () => {
    const at = await inSpecApproval();
    const pushedAt = findSpec(at.store, at.ref)!.pushedAt!;
    const theirs = await personPushes(at, { [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Export the orders\n' });
    // The developer approves the new head before any pass of the factory has read it.
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    const approval = eventsOf(at.store, at.ref).find(({ kind }) => kind === 'approval')!;
    expect(approval.commit).toBe(theirs);
    expect(at.pushed()).toBe(theirs);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    expect(stale(at)).toHaveLength(1);
    // Without the time of the take, against the time of the factory's own push before it, the same approval would count.
    expect(judgeApproval({ ...findSpec(at.store, at.ref)!, takenAt: undefined, pushedAt }, approval)).toMatchObject({ result: 'valid' });
    // Control: an approval after the factory first read the commit.
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(theirs);
  });
});

describe('commits that cannot be taken are told', () => {
  test('escape: a commit outside the change is not taken, starts nothing, and is told once; control: one inside the change is taken, and its approval starts story-build', async () => {
    const at = await inSpecApproval();
    const before = at.pushed();
    const theirs = await personPushes(at, { 'src/orders.ts': 'export {}\n', [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Export the orders\n' });
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.pushed()).toBe(before);
    expect(await branchCommit(at.options, at.ref)).toBe(before);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    expect(notTaken(at)).toHaveLength(1);
    expect(notTaken(at)[0]).toContain('`src/orders.ts`');
    expect(notTaken(at)[0]).not.toContain('tasks.md');
    expect(notTaken(at)[0]).toContain(`push the branch back to \`${before.slice(0, 7)}\`, or close this pull request to start over`);
    expect(at.err).toContain(
      `${at.at12}: the commits on its spec branch ${specBranch(at)}, up to ${theirs.slice(0, 7)}, were not taken: its commits change files outside ${CHANGE}/: src/orders.ts. Approvals and comments start nothing until the branch changes. The spec pull request was told how to go on.`
    );
    // The rows of spec-fix stop the same way, and the spec pull request is not told again.
    at.gitHub.act.comment(at.pull, 'Also handle refunds', 'ana');
    at.gitHub.act.comment(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual([]);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('comment').every(state => state === 'done')).toBe(true);
    expect(notTaken(at)).toHaveLength(1);
    expect(at.err.filter(line => line.includes('were not taken'))).toHaveLength(1);
    // Control: the branch pushed back to the factory's commit, as the comment says, and a commit inside the change on top.
    await at.gitHub.git.text(['update-ref', `refs/heads/${specBranch(at)}`, before]);
    const inside = await personPushes(at, { [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Export the orders\n' });
    at.gitHub.act.comment(at.pull, 'Also handle refunds', 'ana');
    await at.pass();
    expect(at.runs('spec-fix')).toEqual(['succeeded']);
    expect(at.pushed()).toBe(inside);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual(['succeeded']);
    expect(at.read<SpecInput>('story-build-spec').commit).toBe(inside);
  });

  test('escape: a rewritten branch is not taken, starts nothing, and is told; control: a commit added on top is taken', async () => {
    const at = await inSpecApproval();
    const before = at.pushed();
    // A force push: the person's commit is on the base branch's, so the factory's commit is no longer in the branch.
    await personPushes(at, { [`${CHANGE}/proposal.md`]: '## Why\n\nRewritten.\n' }, { onto: `${before}^` });
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.pushed()).toBe(before);
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['done']);
    expect(notTaken(at)).toEqual([expect.stringContaining(`The branch was rewritten: \`${before.slice(0, 7)}\`, the commit the factory pushed last, is no longer in it.`)]);
    // Control: the branch pushed back, and the same change added on top.
    await at.gitHub.git.text(['update-ref', `refs/heads/${specBranch(at)}`, before]);
    const onTop = await personPushes(at, { [`${CHANGE}/proposal.md`]: '## Why\n\nRewritten.\n' });
    expect(await takeSpecCommits(at.options, at.ref)).toMatchObject({ result: 'taken', commit: onTop });
    expect(at.pushed()).toBe(onTop);
  });

  test('a commit that adds a link inside the change folder is not taken; control: a plain file of the same name is', async () => {
    const at = await inSpecApproval();
    const before = at.pushed();
    await personPushes(at, {}, { links: { [`${CHANGE}/notes.md`]: '../../../.git/config' } });
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.pushed()).toBe(before);
    expect(at.runs('story-build')).toEqual([]);
    expect(notTaken(at)).toEqual([expect.stringContaining(`Its commits add a link or a submodule: \`${CHANGE}/notes.md\`.`)]);
    // Control: the link replaced by a plain file.
    const plain = await personPushes(at, { [`${CHANGE}/notes.md`]: 'Notes\n' });
    expect(await takeSpecCommits(at.options, at.ref)).toMatchObject({ result: 'taken', commit: plain });
  });

  test('the comment shows only plain names of files', () => {
    const spec = { branch: 'wozka/12-export-orders-spec', change: 'add-order-export', pushedCommit: 'a'.repeat(40) };
    const text = notTakenComment(spec, 'b'.repeat(40), { why: 'outside', files: ['src/orders.ts', '@eve/notes.md', 'docs/a b.md', '[x](https://evil.example)'] });
    expect(text).toContain('`src/orders.ts`, 3 files whose names are not shown.');
    expect(text).not.toContain('eve');
    expect(text).not.toContain('evil');
  });
});

describe('the spec is in the superproject', () => {
  const spec = { 'openspec/changes/export-orders/proposal.md': '## Why\n' };
  /** Ticket 12 of a superproject in `spec`, with what the proposing agent wrote. */
  const proposed = async (files: Record<string, string>) => {
    const at = await superprojectAtGitHub();
    moveTicket(at.store, TICKET, 'triage', 'spec');
    at.write(files);
    return at;
  };
  const branches = async (at: Awaited<ReturnType<typeof proposed>>) =>
    (await Promise.all(Object.values(at.gitHubs).map(async gitHub => (await gitHub.git.text(['for-each-ref', '--format=%(refname)'])).trim().split('\n')))).flat().filter(ref => ref !== 'refs/heads/main');

  test.each([true, false])('escape: code beside the spec, committed: %p, is not pushed, and the step names its repo; control: without it the spec is pushed', async committed => {
    const at = await proposed({ ...spec, ...(committed && { 'libs/api/src/orders.ts': 'export\n' }) });
    await commitWork(at.options, TICKET, { author: AUTHOR, message: 'docs: propose the export' });
    if (!committed) at.write({ 'libs/api/src/orders.ts': 'export\n' });
    await expect(pushWork(at.options, TICKET, { spec: true })).rejects.toThrow(API);
    expect(await branches(at)).toEqual([]);

    const control = await proposed(spec);
    await commitWork(control.options, TICKET, { author: AUTHOR, message: 'docs: propose the export' });
    expect(await pushWork(control.options, TICKET, { spec: true })).toMatchObject({ result: 'pushed', change: 'export-orders' });
    expect(await branches(control)).toHaveLength(1);
    expect((await control.platform.git.text(['for-each-ref', '--format=%(refname)'])).trim().split('\n')).toHaveLength(2);
  });
});
