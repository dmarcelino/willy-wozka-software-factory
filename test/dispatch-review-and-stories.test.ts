// Which events start which runs (spec ticket-dispatch), with the poller, the engine on the stand-ins and triage, as
// `wozka watch` runs them after each pass: the review loop and the close. A story is in
// test/dispatch-stories.test.ts. People: ana is the developer,
// bob can not start work.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { pauseOf } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { REVIEW_FIX_FAILED_COMMENT } from '../src/review/notices.ts';
import type { ReviewInput } from '../src/review/input.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { AUTHOR } from './git-repos.ts';
import { writeFiles } from './ticket-factory.ts';
import { REPO } from './ticket-factory.ts';
import { until } from './triage-at.ts';
import { dispatchAt } from './dispatch-at.ts';

setDefaultTimeout(120_000);

describe('the review loop and the close', () => {
  /**
   * A ticket routed to bugfix, whose run succeeded, with its pull request opened: in `review`, or in `build` for a
   * draft. Each fix run copies its review.json among the marks, and runs `fix` after it.
   */
  async function inReview({ draft = false, fix = 'true' }: { draft?: boolean; fix?: string } = {}) {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = at.issue();
    at.gitHub.act.label(made.number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    moveTicket(at.store, made.ref, 'spec', 'build');
    const folder = join(at.layout.worktrees, findWorktree(at.store, made.ref)!.folder);
    writeFiles(folder, { 'src/cart.ts': 'fixed\n', '.wozka/out/commit.md': 'Fix the total' });
    await commitWork(at.options, made.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(at.options, made.ref);
    writeFiles(folder, { '.wozka/out/pull-request.md': 'Fix the total' });
    const pull = (await openPullRequest(at.options, made.ref, { text: '.wozka/out/pull-request.md', draft })).number;
    expect(findTicket(at.store, made.ref)?.stage).toBe(draft ? 'build' : 'review');
    at.step('review-fix', `cp .wozka/in/review.json "${at.mark('review')}-$(ls "${at.mark('')}" | grep -c review)"; ${fix}`);
    const fixes = () => at.workflows(made.ref).filter(({ workflow }) => workflow === 'review-fix');
    const lastInput = () => JSON.parse(readFileSync(`${at.mark('review')}-${fixes().length - 1}`, 'utf8')) as ReviewInput;
    const at12 = `${REPO} #${made.number}`;
    return { ...at, ...made, pull, folder, fixes, lastInput, at12, state: () => findTicket(at.store, made.ref)?.stage };
  }
  const states = (at: { store: Parameters<typeof eventsOf>[0]; ref: Ref }, kind: string) => eventsOf(at.store, at.ref).filter(event => event.kind === kind).map(({ state }) => state);

  test('a review in review: a run of review-fix starts for it, with the review as what started it', async () => {
    const at = await inReview();
    const review = await at.gitHub.act.review(at.pull, 'bob', 'CHANGES_REQUESTED', { body: 'Round it', comments: [{ path: 'src/cart.ts', line: 1, body: 'Here' }] });
    await at.pass();
    expect(at.fixes()).toEqual([{ workflow: 'review-fix', state: 'succeeded' }]);
    expect(at.lastInput()).toMatchObject({ pullRequest: at.pull, started: [`review-${review.id}`], reviewComments: [{ text: 'Here' }] });
    expect(at.out).toContain(`${at.at12}: review-fix started (run ${latestRun(at.store, at.ref)!.id})`);
    expect(at.state()).toBe('review');
  });

  test('a comment on the issue in review starts a fix run; one of someone who cannot start work starts nothing', async () => {
    const at = await inReview();
    at.gitHub.act.comment(at.number, 'Please also round down', 'bob');
    await at.pass();
    expect(at.fixes()).toEqual([]);
    at.gitHub.act.comment(at.number, 'Round down, please', 'ana');
    await at.pass();
    expect(at.fixes()).toHaveLength(1);
    expect(at.lastInput().started).toEqual([expect.stringMatching(/^comment-/)]);
  });

  test('several waiting: one run for the newest, and all of them are done', async () => {
    const at = await inReview();
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Two' });
    at.gitHub.act.comment(at.number, 'Three', 'ana');
    await at.pass();
    expect(at.fixes()).toHaveLength(1);
    expect(at.lastInput().started).toHaveLength(3);
    expect([...states(at, 'review'), ...states(at, 'comment')]).toEqual(['done', 'done', 'done']);
  });

  test('during a fix run a review stays new, and starts the next run after it', async () => {
    const at = await inReview();
    at.step('review-fix', `touch "${at.mark('fixing')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; cp .wozka/in/review.json "${at.mark('review')}-0"`);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(() => existsSync(at.mark('fixing')));
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Two' });
    await at.start();
    expect(states(at, 'review')).toEqual(['done', 'new']);
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    await at.pass();
    expect(at.fixes()).toHaveLength(2);
    expect(states(at, 'review')).toEqual(['done', 'done']);
  });

  test('a comment during the work is answered by the first fix run once the pull request is open', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = at.issue();
    at.gitHub.act.label(made.number, 'wozka', 'ana');
    await at.pass();
    at.step('bugfix', `touch "${at.mark('working')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done`);
    await at.start();
    await until(() => existsSync(at.mark('working')));
    at.gitHub.act.comment(made.number, 'Also the checkout', 'ana');
    await at.start();
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    expect(eventsOf(at.store, made.ref).at(-1)).toMatchObject({ kind: 'comment', state: 'new' });
    moveTicket(at.store, made.ref, 'spec', 'review');
    at.step('review-fix', 'true');
    await at.pass();
    expect(at.workflows(made.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix', 'review-fix']);
  });

  test('a close and a draft marked ready of an earlier pull request: done, and the ticket neither starts over nor moves', async () => {
    const at = await inReview({ draft: true });
    const ana = at.gitHub.people.get('ana')!.id;
    for (const kind of ['closed', 'ready'] as const) {
      recordEvent(at.store, { tracker: REPO, key: `${kind}-9001`, ticket: at.ref, thread: '9', kind, actor: ana, happenedAt: at.gitHub.now(), via: kind === 'closed' ? 'close' : 'ready' });
    }
    await at.pass();
    expect(at.state()).toBe('build');
    expect([...states(at, 'closed'), ...states(at, 'ready')]).toEqual(['done', 'done']);
    expect(findWorktree(at.store, at.ref)).toBeDefined();
  });

  test('the trigger again in review starts nothing, and is done', async () => {
    const at = await inReview();
    at.gitHub.act.unlabel(at.number, 'wozka', 'ana');
    at.gitHub.act.label(at.number, 'wozka', 'ana');
    await at.pass();
    expect(states(at, 'triggered').at(-1)).toBe('done');
    expect(at.fixes()).toEqual([]);
  });

  test('a fix run continued after a stop is told again what started it', async () => {
    const at = await inReview();
    at.step('review-fix', `touch "${at.mark('fixing')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; cp .wozka/in/review.json "${at.mark('review')}-0"`);
    const review = await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(() => existsSync(at.mark('fixing')));
    await at.dispatcher.stop();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'cancelled', reason: 'stopped' });
    writeFileSync(at.mark('go'), '');
    const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false });
    const next = at.dispatcherOf({ ...at.options, engine }, () => engine.stop(), () => engine.cleanUp());
    await at.pass(next);
    expect(at.fixes().map(({ state }) => state)).toEqual(['cancelled', 'succeeded']);
    expect((JSON.parse(readFileSync(`${at.mark('review')}-0`, 'utf8')) as ReviewInput).started).toEqual([`review-${review.id}`]);
  });

  test('approvals in review start nothing, and are done', async () => {
    const at = await inReview();
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(states(at, 'approval')).toEqual(['done']);
    expect(at.fixes()).toEqual([]);
  });

  test('a failed fix run: said with review-fix and why, the pull request told once, and the next review starts the next run', async () => {
    const at = await inReview({ fix: 'exit 1' });
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.pass();
    expect(at.fixes()).toEqual([{ workflow: 'review-fix', state: 'failed' }]);
    expect(at.err.filter(line => line.startsWith(`${at.at12}: review-fix failed. `))).toHaveLength(1);
    const notices = () => at.gitHub.comments.filter(({ number, body }) => number === at.pull && body === REVIEW_FIX_FAILED_COMMENT);
    expect(notices()).toHaveLength(1);
    await at.pass();
    expect([at.fixes().length, notices().length]).toEqual([1, 1]);
    at.step('review-fix', 'true');
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Two' });
    await at.pass();
    expect(at.fixes().map(({ state }) => state)).toEqual(['failed', 'succeeded']);
  });

  test('a fix run\'s notice that GitHub refused is posted at a later pass, once', async () => {
    const at = await inReview({ fix: 'exit 1' });
    at.gitHub.intercept = request => (request.method === 'POST' && new URL(request.url).pathname.endsWith(`/issues/${at.pull}/comments`) ? Response.json({ message: 'Server Error' }, { status: 500 }) : undefined);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.pass();
    expect(at.err.some(line => line.includes('the notice that the changes for the review did not finish could not be posted'))).toBe(true);
    at.gitHub.intercept = undefined;
    await at.pass();
    await at.pass();
    expect(at.gitHub.comments.filter(({ body }) => body === REVIEW_FIX_FAILED_COMMENT)).toHaveLength(1);
    expect(at.fixes()).toHaveLength(1);
  });

  test('no cap on rounds: a sixth review in a day starts a sixth fix run; more runs in an hour than the limit pause the ticket', async () => {
    const at = await inReview();
    const id = at.store.transaction(db => (db.query('SELECT id FROM ticket WHERE key = ?').get(at.ref.key) as { id: number }).id);
    const ranAt = (...hoursAgo: number[]) => at.store.transaction(db => {
      for (const hours of hoursAgo) db.run("INSERT INTO activity (ticket_id, kind, at) VALUES (?, 'run', ?)", [id, new Date(Date.now() - hours * 3_600_000).toISOString()]);
    });
    // Five earlier rounds, and the triage and bugfix runs, spread over the day.
    at.store.transaction(db => db.run("UPDATE activity SET at = ? WHERE ticket_id = ? AND kind = 'run'", [new Date(Date.now() - 20 * 3_600_000).toISOString(), id]));
    ranAt(2, 4, 6, 8, 10);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Six' });
    await at.pass();
    expect(at.fixes()).toHaveLength(1);
    // A loop: five within the hour.
    ranAt(0.1, 0.2, 0.3, 0.4);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Seven' });
    await at.pass();
    expect(at.fixes()).toHaveLength(1);
    expect(states(at, 'review').at(-1)).toBe('new');
    expect(pauseOf(at.store, at.ref)).toMatchObject({ reason: expect.stringContaining('run') });
  });

  test('a draft marked ready moves the ticket to review, with no run; back to a draft it stays in review', async () => {
    const at = await inReview({ draft: true });
    at.gitHub.act.ready(at.pull, 'ana');
    await at.pass();
    expect(at.state()).toBe('review');
    expect(states(at, 'ready')).toEqual(['done']);
    expect(at.workflows(at.ref)).toHaveLength(2);
    expect(at.out).toContain(`${at.at12}: its pull request was marked ready for review, so the ticket is in review`);
    at.gitHub.act.draft(at.pull, 'ana');
    await at.pass();
    expect(at.state()).toBe('review');
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Now' });
    await at.pass();
    expect(at.fixes()).toHaveLength(1);
  });

  test('a merge: no run starts, the ticket ends, and wozka watch says so and what was removed', async () => {
    const at = await inReview();
    at.gitHub.act.merge(at.pull, 'ana');
    await at.pass();
    expect(at.state()).toBe('ended');
    expect(at.fixes()).toEqual([]);
    expect(at.out).toContain(`${at.at12}: merged, so the ticket ended: its sandbox, worktree and Archon's folders were removed`);
    expect(existsSync(at.folder)).toBe(false);
    // A comment after the merge starts nothing.
    at.gitHub.act.comment(at.pull, 'Thanks', 'ana');
    at.gitHub.act.comment(at.number, 'Thanks', 'ana');
    await at.pass();
    expect(at.workflows(at.ref)).toHaveLength(2);
  });

  test('a review and the merge in one pass: the ticket ends, and no fix run starts', async () => {
    const at = await inReview();
    // As the poller records them when it reads both in one pass.
    const review = await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'Late' });
    recordEvent(at.store, { tracker: REPO, key: `review-${review.id}`, ticket: at.ref, thread: String(at.pull), kind: 'review', actor: review.user.id, happenedAt: review.submitted_at!, via: 'review', comment: `review-${review.id}`, commit: review.commit_id });
    at.gitHub.act.merge(at.pull, 'ana');
    await at.pass();
    expect(at.state()).toBe('ended');
    expect(at.fixes()).toEqual([]);
    expect(states(at, 'review')).toEqual(['done']);
  });

  test('closed without a merge: no run, the ticket is in questions, and the next comment is triaged, with work from the base branch', async () => {
    const at = await inReview();
    const branch = findWorktree(at.store, at.ref)!.branch;
    at.gitHub.act.close(at.pull, 'ana');
    await at.pass();
    expect(at.state()).toBe('questions');
    expect(at.fixes()).toEqual([]);
    expect(at.out).toContain(`${at.at12}: its pull request was closed without a merge, so its sandbox, worktree and Archon's folders were removed, and the ticket starts over in questions`);
    expect(findWorktree(at.store, at.ref)).toBeUndefined();
    at.gitHub.act.comment(at.number, 'Do it in the checkout instead', 'ana');
    at.step('bugfix', `git log --format=%s > "${at.mark('log')}"`);
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix', 'triage']);
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix', 'triage', 'bugfix']);
    // From the base branch: the closed pull request's commit is not there.
    expect(readFileSync(at.mark('log'), 'utf8')).not.toContain('Fix the total');
    expect(findWorktree(at.store, at.ref)?.branch).toBe(branch);
  });

  test('a run that waits, and the issue closed before the next start: the ticket ends, and the run is not continued', async () => {
    const at = await inReview();
    at.step('review-fix', `touch "${at.mark('fixing')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done`);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(() => existsSync(at.mark('fixing')));
    await at.dispatcher.stop();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'cancelled', reason: 'stopped' });
    writeFileSync(at.mark('go'), '');
    at.gitHub.act.close(at.number, 'ana');
    const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false });
    const next = at.dispatcherOf({ ...at.options, engine }, () => engine.stop(), () => engine.cleanUp());
    await at.pass(next);
    expect(at.state()).toBe('ended');
    expect(at.fixes()).toEqual([{ workflow: 'review-fix', state: 'cancelled' }]);
    expect(at.gitHub.pulls.find(({ number }) => number === at.pull)).toMatchObject({ state: 'closed' });
  });

  test.each([
    ['the issue closed during a fix run: the run is cancelled, no further step runs, and the ticket then ends', 'issue', 'ended'],
    ['the pull request closed during a fix run: the run is cancelled, and the ticket then starts over', 'pull', 'questions'],
  ] as const)('%s', async (_, what, stage) => {
    const at = await inReview();
    at.step('review-fix', `touch "${at.mark('fixing')}"; sleep 30; touch "${at.mark('after')}"`);
    await at.gitHub.act.review(at.pull, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(() => existsSync(at.mark('fixing')));
    at.gitHub.act.close(what === 'issue' ? at.number : at.pull, 'ana');
    await at.start();
    expect(at.err).toContain(`${at.at12}: closed on GitHub, so its run is cancelled`);
    await at.dispatcher.settled();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'cancelled' });
    expect(at.gitHub.comments.filter(({ body }) => body === REVIEW_FIX_FAILED_COMMENT)).toEqual([]);
    await at.pass();
    expect(at.state()).toBe(stage);
    expect(existsSync(at.mark('after'))).toBe(false);
  });
});
