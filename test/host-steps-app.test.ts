// The steps that write on GitHub, with a GitHub App configured for the owner of the repo: who posts, and that nothing is
// posted under the developer's account when the app cannot. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CLOSING_COMMENT, closeTicket, SPEC_ENDED_COMMENT } from '../src/close/close.ts';
import { closeSpec, commitWork, noticePause, openPullRequest, postComment, postOnIssue, postOnThread, postReplies, postVerdict, pushWork, specClosedComment } from '../src/host-steps/host-steps.ts';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { recordPath } from '../src/poller/thread.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { postReviewFixFailed, REVIEW_FIX_FAILED_COMMENT } from '../src/review/notices.ts';
import { postSpecFixFailed, SPEC_FIX_FAILED_COMMENT } from '../src/spec/approval.ts';
import { count } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { endRun, latestRun, recordRunIn } from '../src/state/runs.ts';
import { recordThread } from '../src/state/threads.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { NOT_APPROVED_COMMENT } from '../src/triage/notices.ts';
import { tellWorkFailed, WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { engineAt } from './engine-at.ts';
import { tempDir } from './helpers.ts';
import { commit, hostStepAt, messageOf } from './host-step-at.ts';
import { inSpecApproval } from './spec-at.ts';
import { type StandInApp, standInGitHub } from './stand-in-github.ts';
import type { TicketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET } from './ticket-factory.ts';
import { triageAt } from './triage-at.ts';

setDefaultTimeout(90_000);

const { ticket, pushed } = hostStepAt();
const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop(true);
});

const APP = 'acme-wozka[bot]';
const DEVELOPER = 'ana';
const ID = 123456;
const APPS = `apps: { acme: { id: ${ID} } }\n`;
const SPEC_APPS = `apps: { acme: { id: ${ID}, spec_pull_requests: true } }\n`;

const configure = ({ options }: Pick<TicketAtGitHub, 'options'>, apps: string) => writeFileSync(options.layout.config, `projects:\n  - repo: ${REPO}\n${apps}`, { mode: 0o600 });
/** An app installed on the repo, and named in the configuration. */
function withApp(made: Pick<TicketAtGitHub, 'gitHub' | 'options'>, apps = APPS): StandInApp {
  configure(made, apps);
  return made.gitHub.app({ id: ID });
}
/** Who wrote what the factory posted, each once. */
const authors = ({ gitHub }: Pick<TicketAtGitHub, 'gitHub'>, bodies?: (body: string) => boolean) => [...new Set(gitHub.comments.filter(({ body }) => bodies?.(body) ?? true).map(({ user }) => user.login))];
/** The calls for an app that were made. */
const appCalls = ({ gitHub }: Pick<TicketAtGitHub, 'gitHub'>) => gitHub.requests.filter(request => /\/installation$|\/access_tokens$|\/app$/.test(request));
const comment = (made: TicketAtGitHub, text = 'Which colour?', on: 'issue' | 'pull request' = 'issue') => postComment(made.options, TICKET, { text: made.text('comment.md', text), on });
const run = (made: Pick<TicketAtGitHub, 'options'>, workflow: string, outcome: 'failed' | 'refused') => {
  const { store } = made.options;
  const id = store.transaction(db => recordRunIn(db, TICKET, null, workflow));
  endRun(store, id, outcome, outcome === 'refused' ? 'not-approved' : undefined);
  return latestRun(store, TICKET)!;
};

/** A ticket in `spec` whose spec branch is on GitHub. */
async function specPushed(apps: string) {
  const made = await ticket();
  const app = withApp(made, apps);
  moveTicket(made.options.store, TICKET, 'triage', 'spec');
  made.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
  await commit(made, made.text('commit.md', 'Propose the export of orders'));
  await pushWork(made.options, TICKET, { spec: true });
  const openSpec = () => openPullRequest(made.options, TICKET, { text: made.text('spec-pull-request.md', 'Export orders\n\nOrders can be exported.'), spec: true, then: 'story-build' });
  return { made, app, openSpec };
}

describe('the app posts comments and replies', () => {
  test('a comment on the issue and one on the pull request are by the app; the pull request itself is the developer\'s', async () => {
    const made = await pushed();
    withApp(made);
    expect(await comment(made)).toEqual({ id: `comment-${made.gitHub.comments[0]!.id}` });
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    await comment(made, 'It is open', 'pull request');
    expect(made.gitHub.comments.map(({ number, user }) => [number, user.login])).toEqual([[12, APP], [101, APP]]);
    expect(made.gitHub.pulls[0]!.user.login).toBe(DEVELOPER);
  });

  test('no app, or one for another owner: the developer posts, and no call for an app is made', async () => {
    for (const apps of ['', `apps: { other: { id: ${ID} } }\n`]) {
      const made = await ticket();
      made.gitHub.app({ id: ID });
      configure(made, apps);
      await comment(made);
      expect(authors(made)).toEqual([DEVELOPER]);
      expect(appCalls(made)).toEqual([]);
    }
  });

  test('taken out of the configuration, the next comment is the developer\'s again', async () => {
    const made = await ticket();
    withApp(made);
    await comment(made, 'One');
    configure(made, '');
    await comment(made, 'Two');
    expect(made.gitHub.comments.map(({ user }) => user.login)).toEqual([APP, DEVELOPER]);
  });

  test('replies to a review, the review GitHub makes of each, and the answer below them are by the app', async () => {
    const made = await pushed();
    withApp(made);
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    await made.gitHub.act.review(101, 'bob', 'CHANGES_REQUESTED', { comments: [{ path: 'src/cart.ts', line: 1, body: 'Round the total' }] });
    const [asked] = made.gitHub.reviewComments;
    const path = recordPath(made.options, TICKET);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({
      version: 1, ticket: TICKET, takenAt: new Date().toISOString(), action: { key: 'review-1', kind: 'review', by: null, at: '2026-01-01T00:00:00Z' }, title: 'Cart', text: '', comments: [], heldBack: [], reviews: [],
      reviewComments: [{ thread: 101, id: asked!.id, review: asked!.review, inReplyTo: null, path: asked!.path, line: 1, by: { id: asked!.user.id, login: 'bob' }, from: 'person', createdAt: asked!.created_at, updatedAt: asked!.updated_at, text: asked!.body }],
    }));
    const replies = () => made.text('replies.json', JSON.stringify({ replies: [{ to: asked!.id, text: 'Rounded' }], answer: 'Done.' }));
    await postReplies(made.options, TICKET, { text: replies() });
    expect(made.gitHub.reviewComments.at(-1)).toMatchObject({ body: 'Rounded', in_reply_to_id: asked!.id, user: { login: APP } });
    expect(made.gitHub.reviews.at(-1)!.user.login).toBe(APP);
    expect(authors(made)).toEqual([APP]);
    // The step is repeated: what is there is found.
    await postReplies(made.options, TICKET, { text: replies() });
    expect([made.gitHub.reviewComments.length, made.gitHub.comments.length]).toEqual([2, 1]);
  });

  test('two owners: each repo gets its own account', async () => {
    const made = await ticket();
    withApp(made);
    const tools = await standInGitHub({ repo: 'github.com/ana/tools', apps: made.gitHub.apps });
    tools.act.issue({ number: 7 });
    const router = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch: async request => {
        const { pathname, search } = new URL(request.url);
        const to = pathname.startsWith('/repos/ana/tools') ? tools : made.gitHub;
        return await fetch(`${to.address}${pathname}${search}`, { method: request.method, headers: request.headers, ...(request.method !== 'GET' && { body: await request.text() }) });
      },
    });
    servers.push(router, tools);
    const other = { tracker: 'github.com/ana/tools', key: '7' };
    recordThread(made.options.store, other, TICKET, 'pull-request', made.gitHub.now());
    const options = { ...made.options, address: `http://127.0.0.1:${router.port}` };
    await postOnIssue(options, TICKET, 'In the first', 'the comment');
    await postOnThread(options, TICKET, other, 'In the second', 'the comment');
    expect(authors(made)).toEqual([APP]);
    expect(tools.comments.map(({ body, user }) => [body, user.login])).toEqual([['In the second', DEVELOPER]]);
  });
});

describe('every other way to post goes through the app too', () => {
  test('the verdict on a pull request handed to the factory', async () => {
    const made = await ticket({ branches: ['deps/lodash'], wanted: { branch: 'deps/lodash' } });
    withApp(made);
    made.gitHub.act.pull({ head: 'deps/lodash', by: 'dependabot[bot]', number: 12 });
    made.at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: 'deps/lodash', fork: false, base: 'main' }));
    await postVerdict(made.options, TICKET, { text: made.text('verdict.json', JSON.stringify({ verdict: 'ready', tested: 'All.', findings: 'None.' })) });
    expect(made.gitHub.comments.map(({ number, user }) => [number, user.login])).toEqual([[12, APP]]);
  });

  test('the questions of a triage', async () => {
    const at = await triageAt(APPS);
    at.gitHub.app({ id: ID });
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', DEVELOPER);
    at.ask('Which page?');
    await at.triageOf(ref);
    expect(at.gitHub.comments).toMatchObject([{ number, body: expect.stringContaining('Which page?'), user: { login: APP } }]);
  });

  test('the notices of failed work, of files that wait for approval, and of a failed fix of a review', async () => {
    const made = await pushed();
    withApp(made);
    moveTicket(made.options.store, TICKET, 'triage', 'build');
    expect(await tellWorkFailed(made.options, run(made, 'build', 'failed'))).toBeUndefined();
    expect(await tellWorkFailed(made.options, run(made, 'build', 'refused'))).toBeUndefined();
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    await postReviewFixFailed(made.options, run(made, 'review-fix', 'failed'));
    expect(made.gitHub.comments.map(({ body, user }) => [body, user.login])).toEqual([[WORK_FAILED_COMMENT, APP], [NOT_APPROVED_COMMENT, APP], [REVIEW_FIX_FAILED_COMMENT, APP]]);
  });

  test('the notice of a pause', async () => {
    const made = await ticket();
    withApp(made);
    for (let i = 0; i < 11; i++) {
      try {
        count(made.options.store, TICKET, 'comment', DEFAULT_LIMITS);
      } catch {}
    }
    expect(await noticePause(made.options, TICKET)).toBeUndefined();
    expect(made.gitHub.comments).toMatchObject([{ body: expect.stringContaining('paused'), user: { login: APP } }]);
  });

  test('close-spec: its comment is the app\'s, and the developer\'s token closes the pull request, whoever opened it', async () => {
    for (const apps of [APPS, SPEC_APPS]) {
      const { made, app, openSpec } = await specPushed(apps);
      await openSpec();
      await postSpecFixFailed(made.options, run(made, 'spec-fix', 'failed'));
      moveTicket(made.options.store, TICKET, 'spec-approval', 'build');
      made.write({ 'src/cart.ts': 'two\n' });
      await commit(made, made.text('commit.md', 'Export orders'));
      await pushWork(made.options, TICKET);
      const code = await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'Export orders') });
      const closing: string[] = [];
      made.gitHub.intercept = request => void (request.method === 'PATCH' && closing.push(request.headers.get('authorization')!));
      expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'closed' });
      expect(made.gitHub.comments.map(({ body, user }) => [body, user.login])).toEqual([[SPEC_FIX_FAILED_COMMENT, APP], [expect.stringContaining(specClosedComment('').split(' in ')[0]!), APP]]);
      expect(made.gitHub.comments.at(-1)!.body).toContain(code.url);
      expect(made.gitHub.pulls[0]).toMatchObject({ state: 'closed', merged: false, user: { login: apps === APPS ? DEVELOPER : APP } });
      expect(closing).toHaveLength(1);
      expect(app.tokens.some(({ token }) => closing[0]!.includes(token))).toBe(false);
    }
  });

  test('the close stage: its comments are the app\'s; the closes and deletions the developer\'s', async () => {
    // The issue is closed while the spec waits, and the code pull request is merged while the spec's is still open.
    for (const merged of [false, true]) {
      const at = await engineAt();
      withApp(at, SPEC_APPS);
      at.gitHub.act.issue({ number: 12 });
      moveTicket(at.store, TICKET, 'triage', 'spec');
      at.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
      await commit(at, at.text('commit.md', 'Propose'));
      await pushWork(at.options, TICKET, { spec: true });
      const spec = await openPullRequest(at.options, TICKET, { text: at.text('s.md', 'Export orders'), spec: true, then: 'story-build' });
      if (merged) {
        moveTicket(at.store, TICKET, 'spec-approval', 'build');
        at.write({ 'src/cart.ts': 'two\n' });
        await commit(at, at.text('commit.md', 'Export'));
        await pushWork(at.options, TICKET);
        const code = await openPullRequest(at.options, TICKET, { text: at.text('p.md', 'Export orders') });
        at.gitHub.act.merge(code.number, DEVELOPER);
      } else {
        at.gitHub.act.close(12, DEVELOPER);
      }
      recordEvent(at.store, { tracker: REPO, key: merged ? 'merged-1' : 'ticket-closed-1', ticket: TICKET, thread: merged ? '102' : '12', kind: merged ? 'merged' : 'ticket-closed', actor: 1, happenedAt: at.gitHub.now(), via: merged ? 'merge' : 'close' });
      expect(await closeTicket({ ...at.options, engine: at.engine, say: () => {} }, TICKET, eventsOf(at.store, TICKET))).toMatchObject({ result: 'ended' });
      expect(at.gitHub.comments).toMatchObject([{ number: spec.number, body: expect.stringContaining(merged ? SPEC_ENDED_COMMENT : CLOSING_COMMENT), user: { login: APP } }]);
      expect(at.gitHub.pulls.find(({ number }) => number === spec.number)).toMatchObject({ state: 'closed', merged: false });
    }
  });
});

describe('no fallback to the developer\'s account', () => {
  test('escape: a suspended app: nothing is posted, and the message says so; control: taken out of the configuration, the developer posts', async () => {
    const made = await ticket();
    const app = withApp(made);
    app.suspendedAt = '2026-01-05T08:00:00Z';
    const name = made.text('comment.md', 'Which colour?');
    const post = () => postComment(made.options, TICKET, { text: name, on: 'issue' });
    expect(await messageOf(post())).toContain(`is suspended for ${REPO}`);
    expect(await messageOf(postOnIssue(made.options, TICKET, 'x', 'the notice'))).toContain('is suspended');
    expect(made.gitHub.comments).toEqual([]);
    // Nothing was announced or counted either.
    expect(made.options.store.transaction(db => [db.query('SELECT 1 FROM announced_comment').all().length, db.query('SELECT 1 FROM activity').all().length])).toEqual([0, 0]);
    configure(made, '');
    await post();
    expect(authors(made)).toEqual([DEVELOPER]);
  });

  test('not installed on the repo, no key, a missing right, or GitHub refuses the comment: nothing is posted', async () => {
    const made = await ticket();
    const app = withApp(made);
    const { repos, permissions } = app;
    const refused = async (says: string) => {
      expect(await messageOf(comment(made))).toContain(says);
      expect(made.gitHub.comments).toEqual([]);
    };
    app.repos = ['acme/other'];
    await refused(`is not installed on ${REPO}, so nothing was sent. Install it there`);
    app.repos = repos;
    app.permissions = { ...permissions, issues: 'read' };
    await refused('it needs "Issues: write"');
    app.permissions = permissions;
    made.gitHub.intercept = request => (request.url.endsWith('/issues/12/comments') ? Response.json({ message: 'This issue is locked' }, { status: 403 }) : undefined);
    await refused('This issue is locked');
    made.gitHub.intercept = undefined;
    made.gitHub.apps.length = 0;
    await refused(`wozka app-key ${ID} <file>`);
  });

  test('the developer\'s token is still needed: without it nothing is posted', async () => {
    const made = await ticket();
    withApp(made);
    expect(await messageOf(postOnIssue({ ...made.options, tokens: async () => undefined }, TICKET, 'x', 'the notice'))).toContain('There is no GitHub token');
    expect(made.gitHub.comments).toEqual([]);
  });

  test('a pause whose notice the app cannot post says so, and the developer does not post it; once the app can, it is posted, once', async () => {
    const made = await ticket();
    const app = withApp(made);
    app.suspendedAt = '2026-01-05T08:00:00Z';
    for (let i = 0; i < 11; i++) {
      try {
        count(made.options.store, TICKET, 'comment', DEFAULT_LIMITS);
      } catch {}
    }
    expect(await noticePause(made.options, TICKET)).toContain('is suspended');
    expect(made.gitHub.comments).toEqual([]);
    app.suspendedAt = undefined;
    expect(await noticePause(made.options, TICKET)).toBeUndefined();
    expect(await noticePause(made.options, TICKET)).toBeUndefined();
    expect(authors(made)).toEqual([APP]);
    expect(made.gitHub.comments).toHaveLength(1);
  });
});

describe('the end of a ticket while the app cannot be used', () => {
  /** A ticket in review with its pull request open, whose issue was closed. */
  const closed = async () => {
    const at = await engineAt();
    const app = withApp(at);
    at.gitHub.act.issue({ number: 12 });
    moveTicket(at.store, TICKET, 'triage', 'build');
    at.write({ 'src/cart.ts': 'two\n' });
    await commit(at, at.text('commit.md', 'Fix'));
    await pushWork(at.options, TICKET);
    await openPullRequest(at.options, TICKET, { text: at.text('p.md', 'Fix the cart') });
    at.gitHub.act.close(12, DEVELOPER);
    recordEvent(at.store, { tracker: REPO, key: 'ticket-closed-1', ticket: TICKET, thread: '12', kind: 'ticket-closed', actor: 1, happenedAt: at.gitHub.now(), via: 'close' });
    const said: string[] = [];
    const close = () => closeTicket({ ...at.options, engine: at.engine, say: line => said.push(line) }, TICKET, eventsOf(at.store, TICKET));
    return { at, app, said, close };
  };

  test('suspended: the comment is left out and said, and the pull request is closed and the ticket ends', async () => {
    const { at, app, said, close } = await closed();
    app.suspendedAt = '2026-01-05T08:00:00Z';
    expect(await close()).toMatchObject({ result: 'ended' });
    expect(at.gitHub.comments).toEqual([]);
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'closed', merged: false });
    expect(said.join('\n')).toContain('is suspended');
  });

  test('no answer from GitHub about the app: the ticket does not end yet, and the next try posts the comment', async () => {
    const { at, close } = await closed();
    at.gitHub.intercept = request => (request.url.endsWith('/installation') ? Response.json({ message: 'Try later' }, { status: 502 }) : undefined);
    expect(await messageOf(close())).toContain('502');
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'open' });
    at.gitHub.intercept = undefined;
    expect(await close()).toMatchObject({ result: 'ended' });
    expect(authors(at)).toEqual([APP]);
  });
});

describe('recorded before it is posted, with an app', () => {
  /** GitHub takes the comment, or not, and gives no answer. The announcement gets the stand-in's time, as when the clocks agree. */
  const noAnswer = (made: TicketAtGitHub, arrives: ((body: string) => void) | undefined) => {
    made.gitHub.act.issue({ number: 12 });
    made.gitHub.intercept = (request, body) => {
      if (request.method !== 'POST' || !request.url.endsWith('/comments')) return undefined;
      made.gitHub.intercept = undefined;
      made.options.store.transaction(db => db.run('UPDATE announced_comment SET announced_at = ?', [made.gitHub.now()]));
      arrives?.(JSON.parse(body).body as string);
      return new Response('oops', { status: 502 });
    };
  };

  test('repeated after it arrived: no second comment, and the id of the first', async () => {
    const made = await ticket();
    withApp(made);
    noAnswer(made, body => void made.gitHub.act.comment(12, body, APP));
    expect(await messageOf(comment(made))).toContain('Posting a comment on #12');
    expect(await comment(made)).toEqual({ id: `comment-${made.gitHub.comments[0]!.id}` });
    expect(made.gitHub.comments).toHaveLength(1);
  });

  test('escape: the app\'s comment did not arrive and the developer wrote the same text: the app posts its own; control: the same text by the app is taken', async () => {
    const made = await ticket();
    withApp(made);
    noAnswer(made, undefined);
    await messageOf(comment(made));
    const theirs = made.gitHub.act.comment(12, 'Which colour?', DEVELOPER);
    const { id } = await comment(made);
    expect(id).not.toBe(`comment-${theirs.id}`);
    expect(made.gitHub.comments.map(({ user }) => user.login)).toEqual([DEVELOPER, APP]);

    const control = await ticket();
    withApp(control);
    noAnswer(control, undefined);
    await messageOf(comment(control));
    const own = control.gitHub.act.comment(12, 'Which colour?', APP);
    expect(await comment(control)).toEqual({ id: `comment-${own.id}` });
    expect(control.gitHub.comments).toHaveLength(1);
  });

  test('the app was configured, or taken out, between the two tries: the first comment is found, whoever posted it', async () => {
    for (const [before, after, by] of [['', APPS, DEVELOPER], [APPS, '', APP]] as const) {
      const made = await ticket();
      withApp(made, before);
      noAnswer(made, body => void made.gitHub.act.comment(12, body, by));
      await messageOf(comment(made));
      configure(made, after);
      expect(await comment(made)).toEqual({ id: `comment-${made.gitHub.comments[0]!.id}` });
      expect(made.gitHub.comments).toHaveLength(1);
      expect(made.options.store.transaction(db => db.query('SELECT 1 FROM announced_comment').all())).toEqual([]);
    }
  });
});

describe('who opens the spec pull request', () => {
  test('not asked for: the developer opens it, and the comments on it are the app\'s', async () => {
    const { made, app, openSpec } = await specPushed(APPS);
    const { number } = await openSpec();
    expect(made.gitHub.pulls).toMatchObject([{ user: { login: DEVELOPER }, draft: true }]);
    expect(made.gitHub.pulls[0]!.body).not.toContain('in a review');
    expect(app.tokens).toEqual([]);
    await postOnThread(made.options, TICKET, { tracker: REPO, key: String(number) }, 'Revised', 'the comment');
    expect(authors(made)).toEqual([APP]);
  });

  test('asked for: the app opens it, as a draft from the spec branch, and its text says how to approve it', async () => {
    const { made, openSpec } = await specPushed(SPEC_APPS);
    expect(await openSpec()).toMatchObject({ number: 101, created: true });
    expect(made.gitHub.pulls).toMatchObject([{ user: { login: APP }, draft: true, head: `${made.branch}-spec`, base: 'main' }]);
    expect(made.gitHub.pulls[0]!.body).toContain('approve this pull request in a review');
    // Again: it is found and kept.
    expect(await openSpec()).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls).toHaveLength(1);
  });

  test('one that is open already is kept, whoever opened it', async () => {
    const { made, openSpec } = await specPushed(APPS);
    await openSpec();
    configure(made, SPEC_APPS);
    expect(await openSpec()).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls).toMatchObject([{ user: { login: DEVELOPER } }]);
  });

  test('the app cannot open it: none is opened, and the ticket stays in spec', async () => {
    const { made, app, openSpec } = await specPushed(SPEC_APPS);
    app.suspendedAt = '2026-01-05T08:00:00Z';
    expect(await messageOf(openSpec())).toContain('is suspended');
    expect(made.gitHub.pulls).toEqual([]);
    app.suspendedAt = undefined;
    expect(await openSpec()).toMatchObject({ created: true });
  });

  test('escape: a code pull request is the developer\'s, also with spec_pull_requests; control: the spec\'s of the same ticket is the app\'s', async () => {
    const at = await inSpecApproval({ config: SPEC_APPS, app: ID });
    moveTicket(at.store, at.ref, 'spec-approval', 'build');
    writeFileSync(join(at.folder, 'export.ts'), 'export {};\n');
    writeFileSync(join(at.folder, '.wozka/out/commit.md'), 'Export orders');
    await commitWork(at.options, at.ref, { author: { name: 'Ana', email: 'ana@acme.example' }, text: '.wozka/out/commit.md' });
    await pushWork(at.options, at.ref);
    writeFileSync(join(at.folder, '.wozka/out/p.md'), 'Export orders');
    const code = await openPullRequest(at.options, at.ref, { text: '.wozka/out/p.md' });
    const by = (number: number) => at.gitHub.pulls.find(pull => pull.number === number)!.user.login;
    expect(by(code.number)).toBe(DEVELOPER);
    expect(by(at.pull)).toBe(APP);
  });
});

describe('one place decides who posts', () => {
  const SRC = join(import.meta.dir, '..', 'src');
  /** What makes something that posts. */
  const MAKES = /\b(?:developerPoster|posterWith|appClient)\s*\(/;
  /** A call that posts a comment or a reply past them. */
  const POSTS = /\/(?:comments|replies)[`'"]/;
  const outside = (root: string) =>
    readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts')).sort().filter(name => {
      const lines = readFileSync(join(root, name), 'utf8').split('\n');
      if (name === 'github/api.ts') return false;
      if (lines.some(line => MAKES.test(line)) && !['github/app.ts', 'host-steps/host-steps.ts'].includes(name)) return true;
      return lines.some(line => POSTS.test(line) && /POST|send/.test(line)) && !name.startsWith('jira/');
    });

  test('only posterFor and the app\'s client make a poster', () => {
    expect(outside(SRC)).toEqual([]);
    const steps = readFileSync(join(SRC, 'host-steps', 'host-steps.ts'), 'utf8');
    // The developer's in one place, and the app's client there and where a spec pull request is opened.
    expect(steps.match(/\bdeveloperPoster\(/g)).toHaveLength(1);
    expect(steps.match(/\bappClient\(/g)).toHaveLength(2);
    expect(steps.match(/\bcreateSpecPullRequest\(/g)).toHaveLength(1);
    // Reading the sources of the API: its class has nothing that posts a comment.
    expect(readFileSync(join(SRC, 'github', 'api.ts'), 'utf8').split('export class GitHub ')[1]!.split('\n}\n')[0]).not.toMatch(/\/(?:comments|replies)`, *\{? *(?:body|method: 'POST')|async (?:comment|reply)\(/);
  });

  test('a second place planted in another file is found and named', () => {
    const root = tempDir();
    for (const [name, text] of Object.entries({
      'host-steps/host-steps.ts': 'return developerPoster({ repo });\n',
      'triage/sneaky.ts': "await developerPoster({ repo, tokens }).comment(12, text);\n",
      'review/direct.ts': 'await send({ method: "POST", path: `/issues/${number}/comments` });\n',
      'work/app.ts': 'const { poster } = await appClient(options);\n',
      'poller/fine.ts': "// The poster is made by posterFor.\nawait gitHub.list(`/issues/${number}/comments?per_page=100`);\n",
    })) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    expect(outside(root)).toEqual(['review/direct.ts', 'triage/sneaky.ts', 'work/app.ts']);
  });
});
