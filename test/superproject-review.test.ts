// The review of a ticket with several pull requests: what a fix run is given, where its answers go, and a pull request that
// was missing (spec superproject-pull-requests). Every stand-in for GitHub starts its numbers at 101, so that a comparison
// by number alone shows. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitWork, MISSING_TEXT, openMissing, openPullRequest, postReplies, pushWork } from '../src/host-steps/host-steps.ts';
import { recordPath, type ThreadRecord, type VouchedReviewComment } from '../src/poller/thread.ts';
import { prepareReviewFix, type ReviewInput, reviewInputOfSeveral } from '../src/review/input.ts';
import { finishEvent, eventsOf, recordEvent } from '../src/state/events.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { findThread, setThreadOpen } from '../src/state/threads.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { AUTHOR } from './git-repos.ts';
import type { StandInGitHub } from './stand-in-github.ts';
import { API, APP, PLATFORM, TICKET } from './superproject-at.ts';
import { type AtGitHub, stopSuperproject, superprojectAtGitHub } from './superproject-at-github.ts';

setDefaultTimeout(60_000);
afterEach(stopSuperproject);

const commitAndPush = async (at: AtGitHub, files: Record<string, string>) => {
  at.write(files);
  await commitWork(at.options, TICKET, { author: AUTHOR, message: 'feat: export orders' });
  await pushWork(at.options, TICKET);
};

/** Ticket 12 in `review`, with an open pull request 101 in each of the repos that these files change. */
async function opened(files: Record<string, string> = { 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'mine\n' }) {
  const at = await superprojectAtGitHub();
  moveTicket(at.store, TICKET, 'triage', 'spec');
  moveTicket(at.store, TICKET, 'spec', 'build');
  await commitAndPush(at, files);
  await openPullRequest(at.options, TICKET, { text: at.text('pull-request.md', 'Export orders\n\nIt works.') });
  const gitHubs: [string, StandInGitHub][] = [[PLATFORM, at.platform], [API, at.api], [APP, at.app]];
  /** A review of bob's with one comment in `repo`, and its event. Returns the ids of the two. */
  const review = async (repo: string, path: string, body = 'Round it') => {
    const made = await at.gitHubs[repo]!.act.review(101, 'bob', 'CHANGES_REQUESTED', { body: `Of ${repo}`, comments: [{ path, line: 1, body }] });
    recordEvent(at.store, { tracker: repo, key: `review-${made.id}`, ticket: TICKET, thread: '101', kind: 'review', actor: made.user.id, happenedAt: at.platform.now(), via: 'review', comment: `review-${made.id}` });
    return { review: made.id, comment: at.gitHubs[repo]!.reviewComments.at(-1)!.id };
  };
  /** The vouched record as the poller writes it, version 3. */
  const vouch = () => {
    const by = (user: { id: number; login: string }) => ({ id: user.id, login: user.login });
    const reviewComments: VouchedReviewComment[] = gitHubs.flatMap(([repo, gitHub]) => gitHub.reviewComments.map(comment => ({
      repo, thread: comment.number, id: comment.id, review: comment.review, inReplyTo: comment.in_reply_to_id ?? null, path: comment.path, line: comment.line, by: by(comment.user),
      from: 'person' as const, createdAt: comment.created_at, updatedAt: comment.updated_at, text: comment.body,
    })));
    const reviews = gitHubs.flatMap(([repo, gitHub]) => gitHub.reviews.map(made => ({
      repo, thread: 101, id: made.id, by: by(made.user), from: 'person' as const, state: 'CHANGES_REQUESTED', submittedAt: at.platform.now(), text: made.body,
    }))) as ThreadRecord['reviews'];
    const record: ThreadRecord = {
      version: 3, ticket: TICKET, takenAt: at.platform.now(), action: { key: 'review-1', kind: 'review', by: null, at: at.platform.now() }, title: 'Export the orders', text: 'All of them.',
      comments: [], heldBack: [], reviews, reviewComments,
    };
    const path = recordPath(at.options, TICKET);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(record));
  };
  /** A fix run for all events that wait, as the admission records it. */
  const run = () => {
    const events = eventsOf(at.store, TICKET).filter(({ state }) => state === 'new');
    for (const { id } of events) finishEvent(at.store, id);
    at.store.transaction(db => recordRunIn(db, TICKET, events.at(-1)?.id ?? null, 'review-fix'));
    return events.map(({ comment, tracker }) => ({ id: comment!, repo: tracker }));
  };
  const reply = (value: unknown) => postReplies(at.options, TICKET, { text: at.text('replies.json', JSON.stringify(value)) });
  const replies = () => gitHubs.flatMap(([repo, gitHub]) => gitHub.reviewComments.filter(comment => comment.in_reply_to_id !== undefined).map(({ body }) => `${repo} ${body}`));
  const answers = () => gitHubs.flatMap(([repo, gitHub]) => gitHub.comments.map(({ number, body }) => `${repo}#${number} ${body}`));
  return { ...at, review, vouch, run, reply, replies, answers };
}

describe('one fix run for all pull requests', () => {
  test('its input holds the reviews of both, each with its repo and number, and what started it', async () => {
    const at = await opened();
    const [api, app] = [await at.review(API, 'orders.ts'), await at.review(APP, 'app.ts')];
    at.vouch();
    const started = at.run();
    prepareReviewFix(at.options, TICKET, at.folder(), 'review-fix', started);
    const input = JSON.parse(readFileSync(join(at.folder(), '.wozka/in/review.json'), 'utf8')) as ReviewInput;
    expect(input.pullRequests).toEqual([{ repo: API, number: 101 }, { repo: APP, number: 101 }]);
    expect(input).not.toHaveProperty('pullRequest');
    expect(input.started).toEqual([`review-${api.review} in ${API}`, `review-${app.review} in ${APP}`]);
    expect(input.reviews).toMatchObject([{ repo: API, thread: 101, text: `Of ${API}` }, { repo: APP, thread: 101, text: `Of ${APP}` }]);
    expect(input.reviewComments).toMatchObject([{ repo: API, path: 'orders.ts' }, { repo: APP, path: 'app.ts' }]);
  });

  test('one that was closed is not in it, also with the number of one that is open', async () => {
    const at = await opened();
    await at.review(API, 'orders.ts');
    await at.review(APP, 'app.ts');
    at.vouch();
    at.store.transaction(db => setThreadOpen(db, { tracker: API, key: '101' }, false));
    prepareReviewFix(at.options, TICKET, at.folder(), 'review-fix', at.run());
    const input = JSON.parse(readFileSync(join(at.folder(), '.wozka/in/review.json'), 'utf8')) as ReviewInput;
    expect(input.pullRequests).toEqual([{ repo: APP, number: 101 }]);
    expect(input.reviews.map(({ repo }) => repo)).toEqual([APP]);
    expect(input.reviewComments.map(({ repo }) => repo)).toEqual([APP]);
  });
});

test('over the cap, the comment on a Jira issue that started the run is kept; control: another one there is left out first', () => {
  const comment = (id: string, createdAt: string) => ({ thread: 'PLAT-7', id, by: null, from: 'person' as const, createdAt, updatedAt: createdAt, text: 'x'.repeat(90_000) });
  const ticket = { tracker: 'acme.atlassian.net', key: 'PLAT-7' };
  const record: ThreadRecord = {
    version: 3, ticket, takenAt: '2026-12-01T00:00:00Z', action: { key: 'comment-10', kind: 'comment', by: null, at: '2026-12-01T00:00:00Z' }, title: 'Export', text: '', heldBack: [],
    comments: [comment('10', '2026-12-01T00:00:00Z'), comment('11', '2026-12-02T00:00:00Z'), comment('12', '2026-12-03T00:00:00Z')],
  };
  const input = reviewInputOfSeveral(record, [{ tracker: API, key: '101' }], [{ id: 'comment-10', repo: ticket.tracker }]);
  expect(input.comments.map(({ id }) => id)).toEqual(['10', '12']);
  expect(input.notes).toHaveLength(1);
});

describe('replies go to the right pull request', () => {
  test('each in its repo, and the answer on each pull request with a review that started the run', async () => {
    const at = await opened();
    const [api, app] = [await at.review(API, 'orders.ts'), await at.review(APP, 'app.ts')];
    at.vouch();
    at.run();
    const result = await at.reply({ replies: [{ to: app.comment, repo: APP, text: 'In the app' }, { to: api.comment, repo: API, text: 'In the api' }], answer: 'Both are done.' });
    expect(at.replies()).toEqual([`${API} In the api`, `${APP} In the app`]);
    expect(at.answers()).toEqual([`${API}#101 Both are done.`, `${APP}#101 Both are done.`]);
    expect(result).toMatchObject({ unanswered: [], unansweredIn: [] });
    expect(result.posted).toHaveLength(4);
  });

  test('the answer goes only where somebody asked, and without such a review to the oldest one', async () => {
    const at = await opened();
    await at.review(APP, 'app.ts');
    at.vouch();
    at.run();
    expect(await at.reply({ replies: [], answer: 'Done.' })).toMatchObject({ unansweredIn: [{ repo: APP }] });
    expect(at.answers()).toEqual([`${APP}#101 Done.`]);
    // The next run is for a comment on the issue.
    recordEvent(at.store, { tracker: PLATFORM, key: 'comment-9', ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: at.platform.now(), via: 'comment', comment: 'comment-9' });
    at.run();
    await at.reply({ replies: [], answer: 'Also done.' });
    expect(at.answers()).toEqual([`${API}#101 Also done.`, `${APP}#101 Done.`]);
  });

  test('escape: the same id in another repo posts nothing anywhere; control: with its own repo it is posted', async () => {
    const at = await opened();
    const api = await at.review(API, 'orders.ts');
    // The app has a pull request 101 too, and no such comment.
    at.vouch();
    at.run();
    await expect(at.reply({ replies: [{ to: api.comment, repo: APP, text: 'Pushed' }], answer: 'Done.' })).rejects.toThrow(`may not reply to: ${api.comment} in ${APP}`);
    await expect(at.reply({ replies: [{ to: api.comment, repo: 'github.com/acme/other', text: 'Pushed' }] })).rejects.toThrow('in github.com/acme/other');
    expect([at.replies(), at.answers()]).toEqual([[], []]);
    await at.reply({ replies: [{ to: api.comment, repo: API, text: 'Rounded' }] });
    expect(at.replies()).toEqual([`${API} Rounded`]);
  });

  test('one was merged while the run worked: its replies are skipped and named, and the others are posted', async () => {
    const at = await opened();
    const [api, app] = [await at.review(API, 'orders.ts'), await at.review(APP, 'app.ts')];
    at.vouch();
    at.run();
    at.api.act.merge(101, 'bob');
    const result = await at.reply({ replies: [{ to: api.comment, repo: API, text: 'In the api' }, { to: app.comment, repo: APP, text: 'In the app' }], answer: 'Both are done.' });
    expect(at.replies()).toEqual([`${APP} In the app`]);
    expect(at.answers()).toEqual([`${APP}#101 Both are done.`]);
    expect(result).toMatchObject({ unanswered: [api.comment], unansweredIn: [{ repo: API, id: api.comment }] });
    expect(result.posted).toHaveLength(2);
  });

  test('escape: a reply on one that ended before the run is refused; so is a comment that is not in the one that ended meanwhile', async () => {
    const at = await opened();
    const [api, app] = [await at.review(API, 'orders.ts'), await at.review(APP, 'app.ts')];
    at.vouch();
    at.run();
    at.api.act.merge(101, 'bob');
    await expect(at.reply({ replies: [{ to: app.comment + 5000, repo: API, text: 'Pushed' }] })).rejects.toThrow('may not reply to');
    at.store.transaction(db => setThreadOpen(db, { tracker: API, key: '101' }, false));
    await expect(at.reply({ replies: [{ to: api.comment, repo: API, text: 'Pushed' }] })).rejects.toThrow(`may not reply to: ${api.comment} in ${API}`);
    expect([at.replies(), at.answers()]).toEqual([[], []]);
  });

  test('a reply that names no repo: nothing is posted, and the step says so', async () => {
    const at = await opened();
    const api = await at.review(API, 'orders.ts');
    at.vouch();
    at.run();
    await expect(at.reply({ replies: [{ to: api.comment, text: 'Rounded' }], answer: 'Done.' })).rejects.toThrow(`a reply to ${api.comment} that names no repo`);
    expect([at.replies(), at.answers()]).toEqual([[], []]);
  });

  test('stopped between two repos: the repeated step posts the other, and nothing twice', async () => {
    const at = await opened();
    const [api, app] = [await at.review(API, 'orders.ts'), await at.review(APP, 'app.ts')];
    at.vouch();
    at.run();
    const value = { replies: [{ to: api.comment, repo: API, text: 'One' }, { to: app.comment, repo: APP, text: 'Two' }], answer: 'Both.' };
    at.app.intercept = request => (request.method === 'POST' ? new Response('oops', { status: 502 }) : undefined);
    await expect(at.reply(value)).rejects.toThrow();
    expect(at.replies()).toEqual([`${API} One`]);
    at.app.intercept = undefined;
    await postReplies(at.options, TICKET, { text: '.wozka/out/replies.json' });
    expect(at.replies()).toEqual([`${API} One`, `${APP} Two`]);
    expect(at.answers()).toEqual([`${API}#101 Both.`, `${APP}#101 Both.`]);
  });
});

describe('a fix run can open a missing pull request', () => {
  const missing = (at: AtGitHub, name = '.wozka/out/pull-request.md') => openMissing(at.options, TICKET, { text: name });

  test("another repo changed for the first time: its pull request links the ticket and the open one, with the ticket's title when the agent wrote no text", async () => {
    const at = await opened({ 'libs/api/orders.ts': 'mine\n' });
    at.vouch();
    await commitAndPush(at, { 'services/app/app.ts': 'mine\n' });
    expect(await missing(at)).toMatchObject({ result: 'opened', pulls: [{ repo: APP, number: 101, created: true }] });
    expect(at.app.pulls).toMatchObject([{ title: 'Export the orders', draft: false }]);
    expect(at.app.pulls[0]!.body).toStartWith(MISSING_TEXT);
    expect(at.app.pulls[0]!.body).toEndWith('Part of acme/platform#12\n\nTogether with acme/platform-api#101');
    expect(findThread(at.store, { tracker: APP, key: '101' })).toMatchObject({ open: true, ticket: { ...TICKET } });
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    // Again: nothing is missing.
    expect(await missing(at)).toEqual({ result: 'nothing', pulls: [] });
    expect([at.api.pulls.length, at.app.pulls.length]).toEqual([1, 1]);
  });

  test("with the agent's text", async () => {
    const at = await opened({ 'libs/api/orders.ts': 'mine\n' });
    at.vouch();
    await commitAndPush(at, { 'services/app/app.ts': 'mine\n' });
    await missing(at, at.text('pull-request.md', 'Show the export\n\nThe app shows it.'));
    expect(at.app.pulls[0]).toMatchObject({ title: 'Show the export', body: expect.stringMatching(/^The app shows it\./) });
    expect(existsSync(join(at.folder(), '.wozka/out/pull-request.md'))).toBe(false);
  });

  test('no other repo changed: nothing is opened, and the step succeeds', async () => {
    const at = await opened();
    at.vouch();
    expect(await missing(at)).toEqual({ result: 'nothing', pulls: [] });
    expect([at.platform.pulls.length, at.api.pulls.length, at.app.pulls.length]).toEqual([0, 1, 1]);
  });

  test('one that a person closed is not opened again', async () => {
    const at = await opened();
    at.vouch();
    at.api.pulls[0]!.state = 'closed';
    expect(await missing(at)).toEqual({ result: 'nothing', pulls: [] });
    expect(at.api.pulls).toHaveLength(1);
  });

  test('a ticket with one repo: nothing is asked of GitHub, and the step succeeds', async () => {
    const at = await superprojectAtGitHub({ opened: false });
    await at.open(TICKET, { submodules: [] });
    for (const gitHub of Object.values(at.gitHubs)) gitHub.requests.length = 0;
    const { code, stdout } = await at.hostStep(['pull-request', '--missing', '--text', '.wozka/out/pull-request.md']);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ result: 'nothing', pulls: [] });
    expect(Object.values(at.gitHubs).flatMap(({ requests }) => requests)).toEqual([]);
  });
});
