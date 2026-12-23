// The circuit breaker against the stand-in for GitHub: the host step that posts comments, the check before a run, and
// the poller on the same state store. People as in poller.test.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_BUDGET, DEFAULT_LIMITS, readLimits } from '../src/config/machine.ts';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { commitWork, noticePause, noticeText, openPullRequest, postComment, postReplies, pushWork } from '../src/host-steps/host-steps.ts';
import { AUTHOR } from './git-repos.ts';
import { CLOSING_COMMENT, closeTicket, startOver } from '../src/close/close.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { admitRun } from '../src/state/admission.ts';
import { Paused, pauseOf, resume } from '../src/state/breaker.ts';
import { announceComment, isOwnComment, UNCOUNTED } from '../src/state/comments.ts';
import { eventsOf, finishEvent, recordEvent } from '../src/state/events.ts';
import { recordThread } from '../src/state/threads.ts';
import type { Ref } from '../src/state/tickets.ts';
import { TOKEN } from './stand-in-github.ts';
import { ticketAtGitHub } from './ticket-at-github.ts';
import { OTHER, REPO, TICKET, writeFiles } from './ticket-factory.ts';

/** What a run admitted here would be. */
const RUN = { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET };

setDefaultTimeout(120_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A ticket at the stand-in, triggered at the start of the stand-in's clock, with a poller on its store. */
async function place() {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  const { gitHub } = made;
  const store = made.options.store;
  gitHub.act.issue({ title: 'Cart', by: 'bob', number: 12 });
  const triggeredAt = gitHub.now();
  recordThread(store, TICKET, TICKET, 'issue', triggeredAt);
  recordEvent(store, { tracker: REPO, key: 'triggered-1', ticket: TICKET, thread: '12', kind: 'triggered', actor: gitHub.people.get('ana')!.id, happenedAt: triggeredAt, via: 'label' });
  // Its run was before this test.
  finishEvent(store, eventsOf(store, TICKET)[0]!.id);
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout: made.options.layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
  };
  const pass = () => readRepo(reader);
  await pass();
  let n = 0;
  /** Posts a comment as a workflow asks for one. */
  const post = (text = `Comment ${++n}`, ticket: Ref = TICKET) => {
    writeFiles(made.at.folder(ticket), { '.wozka/out/comment.md': text });
    return postComment(made.options, ticket, { text: '.wozka/out/comment.md', on: 'issue' });
  };
  /** The machine configuration, as the developer writes it. */
  const configure = (limits: string) => writeFileSync(made.options.layout.config, `projects:\n  - repo: ${REPO}\nlimits:\n${limits}`, { mode: 0o600 });
  const notices = () => gitHub.comments.filter(({ body }) => body.startsWith('The Willy Wozka software factory paused'));
  return { ...made, store, pass, post, configure, notices, events: () => eventsOf(store, TICKET).filter(({ kind }) => kind !== 'triggered') };
}

const refusal = (call: Promise<unknown>): Promise<Error> => call.then(() => { throw new Error('It was not refused'); }, (error: Error) => error);
/** Counts earlier runs, as a run would have counted them, at times before now. */
const ranAt = (made: Awaited<ReturnType<typeof place>>, ...hoursAgo: number[]) =>
  made.store.transaction(db => {
    const id = (db.query('SELECT id FROM ticket WHERE tracker = ? AND key = ?').get(TICKET.tracker, TICKET.key) as { id: number }).id;
    for (const hours of hoursAgo) db.run("INSERT INTO activity (ticket_id, kind, at) VALUES (?, 'run', ?)", [id, new Date(Date.now() - hours * 3_600_000).toISOString()]);
  });
/** A new event of the ticket, as the poller records it. */
const comes = (made: Awaited<ReturnType<typeof place>>, key: string) => {
  recordEvent(made.store, { tracker: REPO, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 1, happenedAt: made.gitHub.now(), via: 'comment', comment: key });
  return eventsOf(made.store, TICKET).find(event => event.key === key)!.id;
};

describe('limits per ticket', () => {
  test('comments in a loop: the eleventh is not posted, the ticket is paused, and the step says why', async () => {
    const made = await place();
    for (let i = 0; i < 10; i++) await made.post();
    const name = made.text('comment.md', 'Comment 11');
    const error = await refusal(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    expect(error).toBeInstanceOf(Paused);
    expect(error.message).toContain(`Ticket 12 of ${REPO} is paused: the factory posted more comments on it than the limits allow`);
    expect(error.message).toContain(`wozka resume ${REPO}/12`);
    expect(made.gitHub.comments.filter(({ body }) => body.startsWith('Comment'))).toHaveLength(10);
    expect(existsSync(join(made.folder, name))).toBe(true);
    expect(pauseOf(made.store, TICKET)?.reason).toBe('comments');
  });

  test('under the limits: the tenth is posted', async () => {
    const made = await place();
    for (let i = 0; i < 10; i++) await made.post();
    expect(made.gitHub.comments).toHaveLength(10);
    expect(pauseOf(made.store, TICKET)).toBeUndefined();
  });

  test('a slow loop: 20 runs in a day, never more than 5 in an hour, and the 21st is not started', async () => {
    const made = await place();
    ranAt(made, ...Array.from({ length: 19 }, (_, i) => 1 + i));
    expect(admitRun(made.store, comes(made, 'comment-1'), DEFAULT_LIMITS, RUN).admitted).toBe(true);
    expect(admitRun(made.store, comes(made, 'comment-2'), DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'paused' });
    expect(pauseOf(made.store, TICKET)?.reason).toBe('runs');
  });

  test('limits set by the developer: 3 comments an hour, and the fourth is not posted', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 3\n');
    for (let i = 0; i < 3; i++) await made.post();
    expect(await refusal(made.post())).toBeInstanceOf(Paused);
    expect(made.gitHub.comments.filter(({ body }) => body.startsWith('Comment'))).toHaveLength(3);
  });

  test('a limit changed while the factory runs counts for the next comment', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 2\n');
    for (let i = 0; i < 2; i++) await made.post();
    made.configure('  comments:\n    hour: 3\n');
    await made.post();
    expect(made.gitHub.comments).toHaveLength(3);
    expect(pauseOf(made.store, TICKET)).toBeUndefined();
  });

  test('a mistake in the limits: no comment is posted, and the message is that of wozka watch', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 0\n');
    const error = await refusal(made.post());
    expect(error.message).toBe((() => {
      try {
        readLimits(made.options.layout.config);
      } catch (wrong) {
        return (wrong as Error).message;
      }
      return '';
    })());
    expect(made.gitHub.comments).toEqual([]);
  });

  test('another ticket: its counts and comments are as they were', async () => {
    const made = await place();
    await made.open(OTHER);
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    await refusal(made.post());
    await made.post('For the other ticket', OTHER);
    expect(pauseOf(made.store, OTHER)).toBeUndefined();
    expect(made.gitHub.comments.filter(({ number }) => number === 13)).toHaveLength(1);
  });
});

describe('a comment counts before it is posted', () => {
  test('refused by GitHub, or without an answer, it still counts', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 2\n');
    made.gitHub.intercept = request => (request.method === 'POST' ? Response.json({ message: 'This issue is locked' }, { status: 403 }) : undefined);
    await refusal(made.post());
    made.gitHub.intercept = request => (request.method === 'POST' ? new Response('oops', { status: 502 }) : undefined);
    await refusal(made.post());
    made.gitHub.intercept = undefined;
    expect(await refusal(made.post())).toBeInstanceOf(Paused);
  });
});

describe('the replies of one step count once', () => {
  const comments = (made: Awaited<ReturnType<typeof place>>) => made.store.transaction(db => db.query("SELECT count(*) AS n FROM activity WHERE kind = 'comment'").get() as { n: number }).n;
  /** The ticket's pull request with a review of bob's with ten comments, read by the poller, after `before` comments. */
  async function reviewed(before: number) {
    const made = await place();
    for (let i = 0; i < before; i++) await made.post();
    writeFiles(made.at.folder(), { 'src/cart.ts': 'two\n', '.wozka/out/commit.md': 'Add a cart' });
    await commitWork(made.options, TICKET, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(made.options, TICKET);
    writeFiles(made.at.folder(), { '.wozka/out/pull-request.md': 'Add a cart' });
    const pull = await openPullRequest(made.options, TICKET, { text: '.wozka/out/pull-request.md' });
    const lines = Array.from({ length: 10 }, (_, i) => ({ path: 'src/cart.ts', line: 1, body: `Thing ${i + 1}` }));
    await made.gitHub.act.review(pull.number, 'bob', 'CHANGES_REQUESTED', { comments: lines });
    await made.pass();
    const asked = made.gitHub.reviewComments.map(({ id }) => id);
    const reply = () => {
      writeFiles(made.at.folder(), { '.wozka/out/replies.json': JSON.stringify({ replies: asked.map((to, i) => ({ to, text: `Done ${i + 1}` })), answer: 'All ten are done.' }) });
      return postReplies(made.options, TICKET, { text: '.wozka/out/replies.json' });
    };
    const replies = () => made.gitHub.reviewComments.filter(({ in_reply_to_id }) => in_reply_to_id !== undefined);
    return { made, reply, replies };
  }

  test('a review with ten comments, at the default limits after 5 comments: all ten are posted, and 6 are counted', async () => {
    const { made, reply, replies } = await reviewed(5);
    await reply();
    expect(replies()).toHaveLength(10);
    expect(comments(made)).toBe(6);
    expect(pauseOf(made.store, TICKET)).toBeUndefined();
  });

  test('at the limit: no reply is posted, the ticket is paused, and the step says why', async () => {
    const { made, reply, replies } = await reviewed(10);
    const error = await refusal(reply());
    expect(error).toBeInstanceOf(Paused);
    expect(error.message).toContain('is paused');
    expect(replies()).toEqual([]);
    expect(pauseOf(made.store, TICKET)).toBeDefined();
  });

  test('repeated after a kill: the remaining replies are posted, and the count is as before the repeat', async () => {
    const { made, reply, replies } = await reviewed(0);
    let sent = 0;
    made.gitHub.intercept = request => (request.method === 'POST' && request.url.endsWith('/replies') && ++sent === 3 ? new Response('oops', { status: 502 }) : undefined);
    await refusal(reply());
    expect([replies().length, comments(made)]).toEqual([2, 1]);
    made.gitHub.intercept = undefined;
    await reply();
    expect(replies().map(({ body }) => body)).toEqual(Array.from({ length: 10 }, (_, i) => `Done ${i + 1}`));
    expect(comments(made)).toBe(1);
  });
});

describe('the comments of the close stage', () => {
  const comments = (made: Awaited<ReturnType<typeof place>>) => made.store.transaction(db => db.query("SELECT count(*) AS n FROM activity WHERE kind = 'comment'").get() as { n: number }).n;
  /** Ticket 12 in review with its pull request open, after `before` comments. */
  async function reviewed(before: number) {
    const made = await place();
    // The eleventh is refused, and pauses the ticket.
    for (let i = 0; i < before; i++) await made.post().catch(() => undefined);
    moveTicket(made.store, TICKET, 'triage', 'build');
    writeFiles(made.at.folder(), { 'src/cart.ts': 'two\n', '.wozka/out/commit.md': 'Add a cart' });
    await commitWork(made.options, TICKET, { author: AUTHOR, text: '.wozka/out/commit.md' });
    await pushWork(made.options, TICKET);
    writeFiles(made.at.folder(), { '.wozka/out/pull-request.md': 'Add a cart' });
    const pull = await openPullRequest(made.options, TICKET, { text: '.wozka/out/pull-request.md' });
    const close = { ...made.options, engine: { forget: async () => [] }, say: () => {} };
    const happens = (kind: 'ticket-closed' | 'closed', thread: string) => {
      recordEvent(made.store, { tracker: REPO, key: `${kind}-1`, ticket: TICKET, thread, kind, actor: 1, happenedAt: made.gitHub.now(), via: 'close' });
      return eventsOf(made.store, TICKET).find(({ key }) => key === `${kind}-1`)!;
    };
    return { made, pull: pull.number, close, happens };
  }

  test('after 10 comments within the hour, the issue closed: the closing comment is posted, and 10 are counted', async () => {
    const { made, pull, close, happens } = await reviewed(10);
    expect(comments(made)).toBe(10);
    made.gitHub.act.close(12, 'ana');
    await closeTicket(close, TICKET, [happens('ticket-closed', '12')]);
    expect(made.gitHub.comments.filter(({ number }) => number === pull).map(({ body }) => body)).toEqual([CLOSING_COMMENT]);
    expect(comments(made)).toBe(10);
  });

  test('the issue closed on a paused ticket: the pull request gets the closing comment and is closed, and the ticket ends', async () => {
    const { made, pull, close, happens } = await reviewed(11);
    expect(pauseOf(made.store, TICKET)).toBeDefined();
    made.gitHub.act.close(12, 'ana');
    await closeTicket(close, TICKET, [happens('ticket-closed', '12')]);
    expect(made.gitHub.comments.filter(({ number }) => number === pull).map(({ body }) => body)).toEqual([CLOSING_COMMENT]);
    expect(made.gitHub.pulls[0]).toMatchObject({ state: 'closed' });
    expect(findTicket(made.store, TICKET)?.stage).toBe('ended');
  });

  test('the notice of a pull request closed without a merge: posted on a paused ticket, and not counted', async () => {
    const { made, pull, close, happens } = await reviewed(11);
    const before = comments(made);
    made.gitHub.act.close(pull, 'ana');
    await startOver(close, TICKET, happens('closed', String(pull)));
    expect(made.gitHub.comments.at(-1)!.body).toContain('was closed without a merge');
    expect(comments(made)).toBe(before);
    expect(findTicket(made.store, TICKET)?.stage).toBe('questions');
  });
});

describe('an uncounted announcement', () => {
  test('leaves the counts as they were, and is recorded also while the ticket is paused', async () => {
    const made = await place();
    for (let i = 0; i < 10; i++) await made.post();
    const counts = () => made.store.transaction(db => db.query("SELECT count(*) AS n FROM activity WHERE kind = 'comment'").get() as { n: number }).n;
    expect(counts()).toBe(10);
    announceComment(made.store, { ticket: TICKET, thread: TICKET, fingerprint: commentFingerprint('Closing this pull request.') }, UNCOUNTED);
    expect(counts()).toBe(10);
    expect(pauseOf(made.store, TICKET)).toBeUndefined();
    // Control: a counted one goes over the limit and pauses the ticket.
    expect(await refusal(made.post())).toBeInstanceOf(Paused);
    announceComment(made.store, { ticket: TICKET, thread: TICKET, fingerprint: commentFingerprint('Closing this pull request.') }, UNCOUNTED);
    expect(counts()).toBe(10);
  });
});

describe('a paused ticket is left alone', () => {
  async function paused() {
    const made = await place();
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    await refusal(made.post());
    return made;
  }

  test('the developer comments: an event is recorded, and no run starts while it is paused', async () => {
    const made = await paused();
    made.gitHub.act.comment(12, 'Blue, please', 'ana');
    await made.pass();
    const [event] = made.events();
    expect(event).toMatchObject({ kind: 'comment', state: 'new' });
    expect(admitRun(made.store, event!.id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'paused' });
    expect(made.events()[0]!.state).toBe('new');
  });

  test('a workflow asks for a comment: nothing is posted, and the step names the pause and the command', async () => {
    const made = await paused();
    const before = made.gitHub.comments.length;
    const error = await refusal(made.post('Another'));
    expect(error.message).toContain('is paused');
    expect(error.message).toContain(`wozka resume ${REPO}/12`);
    expect(made.gitHub.comments).toHaveLength(before);
  });

  test('escape: a comment "resume" by the developer does not end it, and the control: wozka resume does', async () => {
    const made = await paused();
    made.gitHub.act.comment(12, 'resume', 'ana');
    made.gitHub.act.comment(12, '/wozka resume', 'ana');
    await made.pass();
    expect(pauseOf(made.store, TICKET)).toBeDefined();
    expect(resume(made.store, TICKET)).toEqual({ wasPaused: true, waiting: 2 });
    expect(pauseOf(made.store, TICKET)).toBeUndefined();
  });

  test('a step repeated after the pause ended posts its comment, and the file is gone', async () => {
    const made = await paused();
    const name = made.text('comment.md', 'Waited');
    await refusal(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    resume(made.store, TICKET);
    await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(made.gitHub.comments.at(-1)!.body).toBe('Waited');
    expect(existsSync(join(made.folder, name))).toBe(false);
  });
});

describe('the pause is told once', () => {
  test('the notice: one on the issue, fixed text, known as the factory\'s, and no event of it', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    await refusal(made.post());
    expect(made.notices().map(({ number, body }) => [number, body])).toEqual([[12, noticeText(TICKET, 'comments')]]);
    expect(noticeText(TICKET, 'comments')).toContain(`\`wozka resume ${REPO}/12\``);
    const [notice] = made.notices();
    expect(isOwnComment(made.store, TICKET, { id: `comment-${notice!.id}`, fingerprint: commentFingerprint('x') })).toBe(true);
    await made.pass();
    expect(made.events()).toEqual([]);
  });

  test('paused again: the repeated step posts no second notice', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    const name = made.text('comment.md', 'Again');
    await refusal(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    await refusal(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    expect(made.notices()).toHaveLength(1);
    expect(await noticePause(made.options, TICKET)).toBeUndefined();
    expect(made.notices()).toHaveLength(1);
  });

  test('a new pause after a resume gets its notice', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    await refusal(made.post());
    resume(made.store, TICKET);
    await made.post();
    await refusal(made.post());
    expect(made.notices()).toHaveLength(2);
  });

  test('refused by GitHub: the ticket stays paused, and the error says that the notice was not posted', async () => {
    const made = await place();
    made.configure('  comments:\n    hour: 1\n');
    await made.post();
    made.gitHub.intercept = request => (request.method === 'POST' ? Response.json({ message: 'This issue is locked' }, { status: 403 }) : undefined);
    const error = await refusal(made.post());
    expect(error.message).toContain('is paused');
    expect(error.message).toContain('The notice of the pause could not be posted on #12');
    expect(error.message).toContain('This issue is locked');
    expect(pauseOf(made.store, TICKET)?.reason).toBe('comments');
  });

  test('for a pause of runs, the check before a run leaves the notice to noticePause', async () => {
    const made = await place();
    ranAt(made, 0.1, 0.2, 0.3, 0.4, 0.5);
    expect(admitRun(made.store, comes(made, 'comment-1'), DEFAULT_LIMITS, RUN)).toMatchObject({ why: 'paused' });
    expect(await noticePause(made.options, TICKET)).toBeUndefined();
    expect(made.notices().map(({ body }) => body)).toEqual([noticeText(TICKET, 'runs')]);
  });
});
