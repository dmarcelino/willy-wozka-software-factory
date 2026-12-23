// The factory's own comments end to end: the host step that posts them, the stand-in for GitHub, and the poller on
// the same state store. People as in poller.test.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { commitWork, openPullRequest, postComment, postReplies, pushWork } from '../src/host-steps/host-steps.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { admitRun } from '../src/state/admission.ts';
import { announceComment, confirmComment, isOwnComment } from '../src/state/comments.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '../src/config/machine.ts';
import { recordThread } from '../src/state/threads.ts';
import { TOKEN } from './stand-in-github.ts';
import { ticketAtGitHub, type TicketAtGitHub } from './ticket-at-github.ts';
import { AUTHOR } from './git-repos.ts';
import { REPO, TICKET } from './ticket-factory.ts';

/** What a run admitted here would be. */
const RUN = { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET };

setDefaultTimeout(90_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * A ticket at the stand-in, triggered by the developer at the start of the stand-in's clock, with a poller on its
 * store. The stand-in's clock is far from this machine's, as when the computer's clock is wrong: the unsure window
 * catches nothing here, so what the poller does without it can be seen.
 */
async function place() {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  const { gitHub } = made;
  const store = made.options.store;
  gitHub.act.issue({ title: 'Cart', by: 'bob', number: 12 });
  const triggeredAt = gitHub.now();
  recordThread(store, TICKET, TICKET, 'issue', triggeredAt);
  recordEvent(store, { tracker: REPO, key: 'triggered-1', ticket: TICKET, thread: '12', kind: 'triggered', actor: gitHub.people.get('ana')!.id, happenedAt: triggeredAt, via: 'label' });
  const said: string[] = [];
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address }), store, layout: made.options.layout,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set() }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: line => said.push(line),
  };
  const pass = () => readRepo(reader);
  // The first pass only sets where reading starts.
  await pass();
  const post = (text: string, on: 'issue' | 'pull request' = 'issue') => postComment(made.options, TICKET, { text: made.text('comment.md', text), on });
  return { ...made, store, said, pass, post, events: () => eventsOf(store, TICKET).filter(({ kind }) => kind !== 'triggered') };
}

const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const ISSUE = { tracker: REPO, key: '12' };
/** How many comments were counted for the circuit breaker. */
const counted = (made: TicketAtGitHub) => made.options.store.transaction(db => db.query("SELECT count(*) AS n FROM activity WHERE kind = 'comment'").get() as { n: number }).n;
const announcements = (made: TicketAtGitHub) => made.options.store.transaction(db => db.query('SELECT count(*) AS n FROM announced_comment').get() as { n: number }).n;
/**
 * The clocks of this machine and of GitHub agree, as the docs ask: the open announcements get the stand-in's time,
 * as if made at its clock. Call it while the step posts.
 */
const agreeing = (made: TicketAtGitHub) =>
  made.options.store.transaction(db => db.run('UPDATE announced_comment SET announced_at = ?', [made.gitHub.now()]));
/** Answers the next comment as GitHub would after `then`, and lets the rest through. */
const onComment = (made: TicketAtGitHub, then: (body: string) => Response | Promise<Response>) => {
  made.gitHub.intercept = async (request, body) => {
    if (request.method !== 'POST' || !/\/comments$/.test(new URL(request.url).pathname)) return undefined;
    made.gitHub.intercept = undefined;
    return await then(JSON.parse(body).body as string);
  };
};

async function pulled(made: Awaited<ReturnType<typeof place>>) {
  made.write({ 'src/cart.ts': 'two\n' });
  await commitWork(made.options, TICKET, { author: AUTHOR, text: made.text('commit.md', 'Add a cart') });
  expect(await pushWork(made.options, TICKET)).toMatchObject({ result: 'pushed' });
  return await openPullRequest(made.options, TICKET, { text: made.text('pull-request.md', 'Add a cart'), draft: true });
}

describe('no comment that reads as an approval', () => {
  test('escape: an agent writes approved on the draft pull request: refused before anything is counted or announced', async () => {
    const made = await place();
    const pull = await pulled(made);
    for (const text of ['approved\n', 'approved', '  approved\r\n']) {
      const name = made.text('comment.md', text);
      expect(await messageOf(postComment(made.options, TICKET, { text: name, on: 'pull request' }))).toContain('would read as an approval');
      expect(existsSync(join(made.folder, name))).toBe(true);
    }
    expect(made.gitHub.comments).toEqual([]);
    expect([counted(made), announcements(made)]).toEqual([0, 0]);
    await made.pass();
    expect(made.events()).toEqual([]);
    expect(pull.number).toBe(101);
  });

  test('with a zero-width space it is no approval on either side, and is posted as the factory\'s', async () => {
    const made = await place();
    await pulled(made);
    await made.post('appro\u200Bved', 'pull request');
    expect(made.gitHub.comments).toHaveLength(1);
    await made.pass();
    expect(made.events()).toEqual([]);
  });

  test('control: the word in a sentence is posted', async () => {
    const made = await place();
    await pulled(made);
    await made.post('The spec is ready to be approved.', 'pull request');
    expect(made.gitHub.comments.map(({ body }) => body)).toEqual(['The spec is ready to be approved.']);
  });
});

describe('with an app, only an announcement for the developer\'s account makes a comment of the developer\'s unsure', () => {
  const APPS = `projects:\n  - repo: ${REPO}\napps: { acme: { id: 123456 } }\n`;
  const configure = (made: TicketAtGitHub, text: string) => writeFileSync(made.options.layout.config, text, { mode: 0o600 });
  /** Killed while it posted, by the clocks of both: GitHub got the comment with another text, or not at all. */
  const killed = async (made: Awaited<ReturnType<typeof place>>, by?: string) => {
    onComment(made, body => {
      agreeing(made);
      if (by !== undefined) made.gitHub.act.comment(12, body.replace('?', ' ?'), by);
      return new Response('oops', { status: 502 });
    });
    expect(await messageOf(made.post('Which colour?'))).toContain('Posting a comment on #12');
    expect(announcements(made)).toBe(1);
  };

  test('the app was posting: a comment of the developer\'s a minute later is an event', async () => {
    const made = await place();
    made.gitHub.app({ id: 123456 });
    configure(made, APPS);
    await killed(made, 'acme-wozka[bot]');
    const theirs = made.gitHub.act.comment(12, 'Blue', 'ana');
    await made.pass();
    expect(made.events().map(({ key }) => key)).toEqual([`comment-${theirs.id}`]);
  });

  test('escape: the app was configured after a comment under the developer\'s account was announced: that comment starts nothing; control: one ten minutes later does', async () => {
    const made = await place();
    made.gitHub.app({ id: 123456 });
    await killed(made, 'ana');
    configure(made, APPS);
    await made.pass();
    expect(made.events()).toEqual([]);
    expect(made.said.join('\n')).toContain("ignored a comment that may be the factory's own");
    made.gitHub.clockTo(Date.parse(made.gitHub.now()) + 600_000);
    const theirs = made.gitHub.act.comment(12, 'Blue', 'ana');
    await made.pass();
    expect(made.events().map(({ key }) => key)).toEqual([`comment-${theirs.id}`]);
  });

  test('escape: the developer writes the very text the app was posting: it is theirs; control: by the app it is the factory\'s', async () => {
    const made = await place();
    made.gitHub.app({ id: 123456 });
    configure(made, APPS);
    await killed(made);
    const theirs = made.gitHub.act.comment(12, 'Which colour?', 'ana');
    await made.pass();
    expect(made.events().map(({ key }) => key)).toEqual([`comment-${theirs.id}`]);
    expect(announcements(made)).toBe(1);
    const own = made.gitHub.act.comment(12, 'Which colour?', 'acme-wozka[bot]');
    await made.pass();
    expect(announcements(made)).toBe(0);
    expect(isOwnComment(made.store, ISSUE, { id: `comment-${own.id}`, fingerprint: commentFingerprint('x') })).toBe(true);
    expect(made.events()).toHaveLength(1);
  });
});

describe('a repeated comment step', () => {
  test('a comment from long before the announcement with the same text is not taken for the first', async () => {
    const made = await place();
    made.gitHub.act.comment(12, 'Blue', 'ana');
    const name = made.text('comment.md', 'Blue');
    onComment(made, () => {
      // Ten minutes after the developer's own comment with that text.
      made.options.store.transaction(db => db.run('UPDATE announced_comment SET announced_at = ?', [new Date(Date.parse(made.gitHub.now()) + 600_000).toISOString()]));
      return new Response('oops', { status: 502 });
    });
    await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(made.gitHub.comments).toHaveLength(2);
    expect(isOwnComment(made.store, ISSUE, { id: `comment-${made.gitHub.comments[0]!.id}`, fingerprint: commentFingerprint('x') })).toBe(false);
  });

  test('a repeated step posts once: killed after GitHub took it and before its id was recorded', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Which colour should the cart have?');
    // GitHub takes it; the answer never comes back to the factory.
    onComment(made, body => {
      agreeing(made);
      made.gitHub.act.comment(12, body, 'ana');
      return new Response('oops', { status: 502 });
    });
    expect(await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }))).toContain('Posting a comment on #12');
    expect(existsSync(join(made.folder, name))).toBe(true);
    const first = made.gitHub.comments[0]!;
    expect(await postComment(made.options, TICKET, { text: name, on: 'issue' })).toEqual({ id: `comment-${first.id}` });
    expect(made.gitHub.comments).toHaveLength(1);
    expect(existsSync(join(made.folder, name))).toBe(false);
    expect(isOwnComment(made.store, ISSUE, { id: `comment-${first.id}`, fingerprint: commentFingerprint('edited') })).toBe(true);
    // The repeat looked, and counted nothing more.
    expect(counted(made)).toBe(1);
  });

  test('a repeated step posts once, also when wozka watch recognised the first comment in between', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Which colour should the cart have?');
    onComment(made, body => {
      made.gitHub.act.comment(12, body, 'ana');
      return new Response('oops', { status: 502 });
    });
    await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    // The poller sees it, and takes its announcement by the fingerprint.
    await made.pass();
    const first = made.gitHub.comments[0]!;
    expect(await postComment(made.options, TICKET, { text: name, on: 'issue' })).toEqual({ id: `comment-${first.id}` });
    expect(made.gitHub.comments).toHaveLength(1);
    expect(existsSync(join(made.folder, name))).toBe(false);
    expect(made.events()).toEqual([]);
  });

  test('escape: the developer wrote the same text ten minutes after a try that failed; the repeated step posts its own', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Done, please review');
    // A try whose answer never came, and whose comment never arrived. Its announcement stays open.
    onComment(made, () => new Response('oops', { status: 502 }));
    await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    // Ten minutes later by the stand-in's clock, the developer writes that text by hand.
    made.options.store.transaction(db => db.run('UPDATE announced_comment SET announced_at = ?', [new Date(Date.parse(made.gitHub.now()) - 600_000).toISOString()]));
    const theirs = made.gitHub.act.comment(12, 'Done, please review', 'ana');
    const { id } = await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(id).not.toBe(`comment-${theirs.id}`);
    expect(made.gitHub.comments.map(({ id: posted }) => `comment-${posted}`)).toEqual([`comment-${theirs.id}`, id]);
  });

  test('repeated after the comment did not arrive: posted once', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Which colour should the cart have?');
    onComment(made, () => (agreeing(made), new Response('oops', { status: 502 })));
    expect(await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }))).toContain('Posting a comment on #12');
    expect(made.gitHub.comments).toEqual([]);
    const { id } = await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(made.gitHub.comments.map(({ id: posted }) => `comment-${posted}`)).toEqual([id]);
  });

  test('the first one stored by GitHub with another text: posted again, and the second known by its id', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Which colour should the cart have?');
    onComment(made, () => {
      agreeing(made);
      made.gitHub.act.comment(12, 'Which colour should the cart have ?', 'ana');
      return new Response('oops', { status: 502 });
    });
    await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    const { id } = await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(made.gitHub.comments).toHaveLength(2);
    expect(id).toBe(`comment-${made.gitHub.comments[1]!.id}`);
    expect(isOwnComment(made.store, ISSUE, { id, fingerprint: commentFingerprint('x') })).toBe(true);
  });

  test('a comment of someone else with the same text is not taken for the first', async () => {
    const made = await place();
    const name = made.text('comment.md', 'Blue');
    onComment(made, () => {
      agreeing(made);
      made.gitHub.act.comment(12, 'Blue', 'bob');
      return new Response('oops', { status: 502 });
    });
    await messageOf(postComment(made.options, TICKET, { text: name, on: 'issue' }));
    await postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(made.gitHub.comments.map(({ user }) => user.login)).toEqual(['bob', 'ana']);
  });
});

describe('recognised late', () => {
  test('recognised after the poller saw it: the event is set aside, and the check before a run refuses it', async () => {
    const made = await place();
    let id = 0;
    const recorded: unknown[] = [];
    // GitHub stores another text than was sent, and the poller reads it before the answer reaches the factory.
    onComment(made, async body => {
      const posted = made.gitHub.act.comment(12, body.replace('?', ' ?'), 'ana');
      id = posted.id;
      recorded.push(...(await made.pass()));
      expect(made.events()).toMatchObject([{ key: `comment-${posted.id}`, comment: `comment-${posted.id}`, state: 'new' }]);
      return Response.json({ id: posted.id }, { status: 201 });
    });
    await made.post('Which colour should the cart have?');
    expect(recorded).toHaveLength(1);
    const [event] = made.events();
    expect(event).toMatchObject({ key: `comment-${id}`, state: 'set-aside' });
    expect(admitRun(made.store, event!.id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'handled' });
    // Read again, it is no new event.
    await made.pass();
    expect(made.events()).toHaveLength(1);
  });

  test('a comment that caused another kind of event: an approval by comment is set aside the same way', async () => {
    const made = await place();
    let id = 0;
    onComment(made, async body => {
      const posted = made.gitHub.act.comment(12, `${body}!`, 'ana');
      id = posted.id;
      // As a poller of another version, or GitHub, might have made of it.
      recordEvent(made.store, { tracker: REPO, key: `approval-comment-${id}`, ticket: TICKET, thread: '12', kind: 'approval', actor: posted.user.id, happenedAt: posted.created_at, via: 'comment', comment: `comment-${id}`, commit: 'c'.repeat(40) });
      return Response.json({ id }, { status: 201 });
    });
    await made.post('Looks good');
    const [approval] = made.events();
    expect(approval).toMatchObject({ kind: 'approval', state: 'set-aside' });
    expect(admitRun(made.store, approval!.id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('a reply and the review GitHub made of it are confirmed together: the events either caused are set aside at once', async () => {
    const made = await place();
    const PULL = { tracker: REPO, key: '34' };
    recordThread(made.store, PULL, TICKET, 'pull-request', made.gitHub.now());
    const at = made.gitHub.now();
    const ana = made.gitHub.people.get('ana')!.id;
    // What the poller could have made of them before the step recorded their ids.
    recordEvent(made.store, { tracker: REPO, key: 'comment-9101', ticket: TICKET, thread: '34', kind: 'comment', actor: ana, happenedAt: at, via: 'comment', comment: 'review-comment-9101' });
    recordEvent(made.store, { tracker: REPO, key: 'review-5101', ticket: TICKET, thread: '34', kind: 'review', actor: ana, happenedAt: at, via: 'review', comment: 'review-5101', commit: 'c'.repeat(40) });
    const reply = { ticket: TICKET, thread: PULL, fingerprint: commentFingerprint('Done: the total is rounded now.') };
    announceComment(made.store, reply);
    // A wrong review id records neither.
    expect(() => confirmComment(made.store, reply, 'review-comment-9101', 'comment-5101')).toThrow('This is not the id of a review');
    expect(made.events().map(({ state }) => state)).toEqual(['new', 'new']);
    confirmComment(made.store, reply, 'review-comment-9101', 'review-5101');
    expect(made.events().map(({ key, state }) => [key, state])).toEqual([['comment-9101', 'set-aside'], ['review-5101', 'set-aside']]);
    for (const id of ['review-comment-9101', 'review-5101']) expect(isOwnComment(made.store, PULL, { id, fingerprint: commentFingerprint('other') })).toBe(true);
  });

  test('control: the developer\'s own comment stays an event and is admitted', async () => {
    const made = await place();
    made.gitHub.act.comment(12, 'Blue, please', 'ana');
    await made.pass();
    const [event] = made.events();
    expect(event).toMatchObject({ kind: 'comment', via: 'comment', state: 'new' });
    expect(admitRun(made.store, event!.id, DEFAULT_LIMITS, RUN).admitted).toBe(true);
  });
});

describe('replies in the threads of review comments', () => {
  /** A pull request with a review of bob's, read by the poller, and the step that replies to its comment. */
  async function reviewed() {
    const made = await place();
    const pull = await pulled(made);
    const review = await made.gitHub.act.review(pull.number, 'bob', 'CHANGES_REQUESTED', { comments: [{ path: 'src/cart.ts', line: 1, body: 'Round the total' }] });
    await made.pass();
    expect(made.events()).toMatchObject([{ kind: 'review', comment: `review-${review.id}` }]);
    const asked = made.gitHub.reviewComments.at(-1)!;
    const reply = (text: string) => postReplies(made.options, TICKET, { text: made.text('replies.json', JSON.stringify({ replies: [{ to: asked.id, text }] })) });
    const reviews = () => made.events().filter(({ kind }) => kind === 'review');
    return { made, pull: pull.number, asked, reply, reviews };
  }
  /** Answers the next reply as GitHub would after `then`, and lets the rest through. */
  const onReply = (made: TicketAtGitHub, then: (body: string) => Response | Promise<Response>) => {
    made.gitHub.intercept = async (request, body) => {
      if (request.method !== 'POST' || !request.url.endsWith('/replies')) return undefined;
      made.gitHub.intercept = undefined;
      return await then(JSON.parse(body).body as string);
    };
  };

  test('escape: the review GitHub made of the factory\'s reply is no event; control: a review the developer submits is', async () => {
    const { made, pull, reply, reviews } = await reviewed();
    await reply('Rounded now.');
    expect(made.gitHub.reviews.at(-1)!.user.login).toBe('ana');
    await made.pass();
    expect(reviews()).toHaveLength(1);
    // The control, outside the unsure window.
    const theirs = await made.gitHub.act.review(pull, 'ana', 'COMMENTED', { body: 'One more thing' });
    await made.pass();
    expect(reviews().map(({ comment }) => comment)).toEqual([expect.any(String), `review-${theirs.id}`]);
  });

  test('escape: recognised after the poller saw the review: the step sets the event aside, and it starts nothing', async () => {
    const { made, pull, asked, reply, reviews } = await reviewed();
    onReply(made, async body => {
      const posted = await made.gitHub.act.replyTo(pull, asked.id, body, 'ana');
      // The computer's clock is wrong: the unsure window misses it, and the poller takes it for the developer's.
      await made.pass();
      expect(reviews().at(-1)).toMatchObject({ comment: `review-${posted.review}`, state: 'new' });
      return Response.json({ id: posted.id, pull_request_review_id: posted.review, in_reply_to_id: asked.id }, { status: 201 });
    });
    await reply('Rounded now.');
    const event = reviews().at(-1)!;
    expect(event).toMatchObject({ state: 'set-aside' });
    expect(admitRun(made.store, event.id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('escape: killed while replying: the review of the reply is ignored and named; the repeated step finds the reply', async () => {
    const { made, pull, asked, reply, reviews } = await reviewed();
    let posted: Awaited<ReturnType<typeof made.gitHub.act.replyTo>> | undefined;
    onReply(made, async body => {
      agreeing(made);
      posted = await made.gitHub.act.replyTo(pull, asked.id, body, 'ana');
      // No answer reaches the factory.
      return new Response('oops', { status: 502 });
    });
    expect(await messageOf(reply('Rounded now.'))).not.toBe('');
    await made.pass();
    expect(reviews()).toHaveLength(1);
    expect(made.said.some(line => line.includes("a review that may be the factory's own"))).toBe(true);
    expect(made.said.join('\n')).not.toContain('Rounded now.');
    agreeing(made);
    expect(await reply('Rounded now.')).toMatchObject({ posted: [`review-comment-${posted!.id}`] });
    expect(made.gitHub.reviewComments.filter(({ in_reply_to_id }) => in_reply_to_id === asked.id)).toHaveLength(1);
  });
});

describe('a thread counts from when it was recorded', () => {
  test('a pull request found already open: the developer\'s comment from before starts nothing, the next one does', async () => {
    const made = await place();
    made.write({ 'src/cart.ts': 'two\n' });
    await commitWork(made.options, TICKET, { author: AUTHOR, text: made.text('commit.md', 'Add a cart') });
    await pushWork(made.options, TICKET);
    // Opened by an earlier step that was killed before it recorded it; the developer commented on it meanwhile.
    const made1 = await new GitHub({ repo: REPO, tokens: async () => TOKEN, address: made.gitHub.address })
      .createPullRequest({ branch: made.branch, base: 'main', title: Outgoing.title('One'), text: Outgoing.pullRequest('Text', REPO, TICKET), draft: false });
    made.gitHub.act.comment(made1.number, 'Use the blue one', 'ana');
    expect(await openPullRequest(made.options, TICKET, { text: made.text('pull-request.md', 'One') })).toMatchObject({ number: made1.number, created: false });
    await made.pass();
    expect(made.events()).toEqual([]);
    made.gitHub.act.comment(made1.number, 'Now the green one', 'ana');
    await made.pass();
    expect(made.events()).toMatchObject([{ kind: 'comment', thread: String(made1.number) }]);
  });

  test('a pull request the factory opens: the developer\'s comment after it is an event', async () => {
    const made = await place();
    const pull = await pulled(made);
    made.gitHub.act.comment(pull.number, 'Looks good', 'ana');
    await made.pass();
    expect(made.events()).toMatchObject([{ kind: 'comment', thread: String(pull.number) }]);
  });
});
