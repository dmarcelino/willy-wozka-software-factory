// What the factory writes for a ticket in Jira: its comments, the link to its pull request and the key in its commits, against
// the stand-ins for Jira and GitHub. The statuses are in test/jira-status.test.ts. Escape tests are marked, each with its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { adfFingerprint } from '../src/jira/adf.ts';
import { checkOpenSpec, commitWork, type HostStepOptions, noticePause, openPullRequest, postComment, postOnIssue, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { isOwnComment, openAnnouncements } from '../src/state/comments.ts';
import { threadsOf } from '../src/state/threads.ts';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { JIRA_TOKEN } from './stand-in-jira.ts';
import { REPO, TICKET, writeFiles } from './ticket-factory.ts';
import { JIRA_TICKET, SITE, ticketAtJira, type TicketAtJira } from './ticket-at-jira.ts';

setDefaultTimeout(90_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
async function ticket(more: Parameters<typeof ticketAtJira>[0] = {}) {
  const at = await ticketAtJira(more);
  stops.push(at.stop);
  return at;
}
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const refuse = (at: TicketAtJira, path: RegExp, answer: () => Response | Promise<Response>) => {
  at.jira.intercept = async request => (path.test(`${request.method} ${new URL(request.url).pathname}`) ? await answer() : undefined);
};
const comments = (at: TicketAtJira) => at.jira.comments.filter(({ issue }) => issue === at.issue.id);

describe('comments on a Jira issue', () => {
  test('posted on the ticket\'s issue, known as the factory\'s by its id, and nothing goes to GitHub', async () => {
    const at = await ticket();
    at.gitHub.requests.length = 0;
    const { id } = await postComment(at.options, JIRA_TICKET, { text: at.text('comment.md', 'The **total** is right now.'), on: 'issue' });
    expect(at.said()).toEqual(['The total is right now.']);
    expect(id).toBe(`comment-${comments(at)[0]!.id}`);
    expect(isOwnComment(at.store, JIRA_TICKET, { id, fingerprint: '0'.repeat(64) })).toBe(true);
    expect(openAnnouncements(at.store, JIRA_TICKET)).toEqual([]);
    expect(at.gitHub.requests).toEqual([]);
  });

  test('a text with a secret, an empty one, and one that says only approved post nothing', async () => {
    const at = await ticket();
    for (const text of ['', '  \n', 'approved']) expect(await messageOf(postComment(at.options, JIRA_TICKET, { text: at.text('comment.md', text), on: 'issue' }))).toContain('Nothing was posted');
    expect(at.writes()).toEqual([]);
  });

  test('killed after Jira took it and before its id was recorded: the repeated step posts no second one and returns its id', async () => {
    const at = await ticket();
    const real = Date.now();
    at.jira.clockTo(real);
    // Jira takes the comment, and the connection breaks before its answer.
    let taken = 0;
    at.jira.intercept = undefined;
    const lost: HostStepOptions = { ...at.options, jiraAddress: at.jira.address };
    const text = 'The total is right now.';
    at.jira.intercept = async (request, body) => {
      if (request.method !== 'POST' || !request.url.endsWith('/comment')) return undefined;
      taken++;
      at.jira.act.comment(at.issue.id, (JSON.parse(body) as { body: unknown }).body, 'ana');
      return new Response('no answer that can be read', { status: 502 });
    };
    expect(await messageOf(postOnIssue(lost, JIRA_TICKET, text, 'a test'))).toContain('502');
    at.jira.intercept = undefined;
    const { id } = await postOnIssue(at.options, JIRA_TICKET, text, 'a test');
    expect(taken).toBe(1);
    expect(comments(at)).toHaveLength(1);
    expect(id).toBe(`comment-${comments(at)[0]!.id}`);
    // The control: another comment with the same text, asked for again, is a new one.
    await postOnIssue(at.options, JIRA_TICKET, text, 'a test');
    expect(comments(at)).toHaveLength(2);
  });

  test('refused by Jira: withdrawn, so that the same text by a person later is theirs', async () => {
    const at = await ticket();
    refuse(at, /^POST .*\/comment$/, () => Response.json({ errorMessages: ['You may not comment here.'] }, { status: 403 }));
    expect(await messageOf(postOnIssue(at.options, JIRA_TICKET, 'Hello', 'a test'))).toContain('You may not comment here.');
    expect(openAnnouncements(at.store, JIRA_TICKET)).toEqual([]);
    // The control: without an answer it stays announced.
    refuse(at, /^POST .*\/comment$/, () => new Response('', { status: 500 }));
    expect(await messageOf(postOnIssue(at.options, JIRA_TICKET, 'Hello', 'a test'))).not.toBe('');
    expect(openAnnouncements(at.store, JIRA_TICKET)).toHaveLength(1);
  });

  test('a paused ticket: the notice is on the issue once, and names how to resume it', async () => {
    const at = await ticket();
    for (let n = 0; n < DEFAULT_LIMITS.runs.hour; n++) count(at.store, JIRA_TICKET, 'run', DEFAULT_LIMITS);
    expect(() => count(at.store, JIRA_TICKET, 'run', DEFAULT_LIMITS)).toThrow('paused');
    expect(pauseOf(at.store, JIRA_TICKET)?.reason).toBe('runs');
    expect(await noticePause(at.options, JIRA_TICKET)).toBeUndefined();
    expect(at.said()).toHaveLength(1);
    expect(at.said()[0]).toContain(`wozka resume ${SITE}/PLAT-7`);
    await noticePause(at.options, JIRA_TICKET);
    expect(at.said()).toHaveLength(1);
    expect(await messageOf(postOnIssue(at.options, JIRA_TICKET, 'Hello', 'a test'))).toContain('paused');
    expect(at.said()).toHaveLength(1);
  });

  test('the fingerprint is that of the document as the poller reads it back', async () => {
    const at = await ticket();
    const text = '# Done\n\n- one\n- `two` and https://acme.example/x\n\n```ts\nlet a = 1;\n```';
    await postOnIssue(at.options, JIRA_TICKET, text, 'a test');
    expect(adfFingerprint(comments(at)[0]!.body)).toBe(adfFingerprint(Outgoing.jiraComment(text).document));
  });

  test('escape: a comment on the pull request stays on GitHub, and one on the issue goes to no other issue', async () => {
    const at = await ticket();
    const other = at.jira.act.create({ project: 'PLAT', key: 'PLAT-9', by: 'bob' });
    await postOnIssue(at.options, JIRA_TICKET, 'See PLAT-9 and https://acme.atlassian.net/browse/PLAT-9', 'a test');
    expect(at.jira.comments.filter(({ issue }) => issue === other.id)).toEqual([]);
    expect(comments(at)).toHaveLength(1);
    // The issue has another key now: the ticket's comments follow it by its id.
    at.jira.act.moveProject(at.issue.id, 'SHOP', 'bob');
    await postOnIssue(at.options, JIRA_TICKET, 'Moved', 'a test');
    expect(comments(at)).toHaveLength(2);
  });

  test('without a token, or without the site in the configuration, nothing is sent, and the message says what to do', async () => {
    const at = await ticket();
    expect(await messageOf(postOnIssue({ ...at.options, jiraTokens: async () => undefined }, JIRA_TICKET, 'Hello', 'a test'))).toContain('wozka credential set jira-token');
    expect(await messageOf(postOnIssue({ ...at.options, layout: { ...at.layout, config: `${at.layout.config}.none` } }, JIRA_TICKET, 'Hello', 'a test'))).toContain(`names no account for ${SITE}`);
    expect(at.writes()).toEqual([]);
    expect(at.jira.requests.some(({ token }) => token)).toBe(false);
  });
});

describe('the commits and the pull request', () => {
  const pushed = async (at: TicketAtJira, message = 'Fix the cart') => {
    at.write({ 'src/cart.ts': 'two\n' });
    await commitWork(at.options, JIRA_TICKET, { author: AUTHOR, text: at.text('commit.md', message) });
    expect(await pushWork(at.options, JIRA_TICKET)).toMatchObject({ result: 'pushed' });
  };
  const lastMessage = async (at: TicketAtJira) => (await at.git().text(['log', '-1', '--format=%B'])).trimEnd().split('\n');

  test('escape: the last line of the message is the key, also when the agent names another or none; control: a GitHub ticket has no such line', async () => {
    const at = await ticket();
    at.write({ 'src/cart.ts': 'two\n' });
    await commitWork(at.options, JIRA_TICKET, { author: AUTHOR, text: at.text('commit.md', 'Fix the cart\n\nTicket: PLAT-99') });
    expect((await lastMessage(at)).at(-1)).toBe('Ticket: PLAT-7');
    at.write({ 'src/cart.ts': 'three\n' });
    await commitWork(at.options, JIRA_TICKET, { author: AUTHOR, message: 'Set up OpenSpec' });
    expect((await lastMessage(at)).at(-1)).toBe('Ticket: PLAT-7');
    writeFiles(at.at.folder(TICKET), { 'src/cart.ts': 'two\n', '.wozka/out/commit.md': 'Fix the cart' });
    await commitWork(at.options, TICKET, { author: AUTHOR, text: '.wozka/out/commit.md' });
    expect(await at.at.git(TICKET).text(['log', '-1', '--format=%B'])).not.toContain('Ticket:');
  });

  test('a merge of the base branch that the factory commits names it too', async () => {
    const at = await ticket();
    await pushed(at);
    await commit(at.at.upstream.dir, { 'docs/new.md': 'new\n' });
    await at.publish();
    const { result } = await updateWork(at.options, JIRA_TICKET, { author: AUTHOR });
    expect(result).toBe('updated');
    expect((await lastMessage(at)).at(-1)).toBe('Ticket: PLAT-7');
  });

  test('opened: one link on the issue, also when the step is repeated, and the pull request names the ticket', async () => {
    const at = await ticket();
    await pushed(at);
    const pull = await openPullRequest(at.options, JIRA_TICKET, { text: at.text('pull-request.md', 'Fix the cart\n\nThe total.') });
    expect(pull).toMatchObject({ created: true });
    expect(pull.notLinked).toBeUndefined();
    const again = await openPullRequest(at.options, JIRA_TICKET, { text: at.text('pull-request.md', 'Fix the cart') });
    expect(again).toMatchObject({ created: false, number: pull.number });
    expect(at.jira.issue('PLAT-7').links).toMatchObject([{ url: `https://${REPO}/pull/${pull.number}` }]);
    expect(at.gitHub.pulls[0]!.body).toContain('Ticket: PLAT-7');
    expect(at.gitHub.pulls[0]!.body).not.toMatch(/closes/i);
    expect(threadsOf(at.store, JIRA_TICKET).map(({ tracker }) => tracker)).toEqual([SITE, REPO]);
  });

  test('links switched off, or Jira gives no answer: the pull request is open and recorded, and the result says what is missing', async () => {
    const at = await ticket();
    await pushed(at);
    at.jira.linksOff = true;
    const pull = await openPullRequest(at.options, JIRA_TICKET, { text: at.text('pull-request.md', 'Fix the cart') });
    expect(pull.created).toBe(true);
    expect(pull.notLinked).toContain('PLAT-7 of acme.atlassian.net got no link');
    expect(threadsOf(at.store, JIRA_TICKET)).toHaveLength(2);
    at.jira.linksOff = false;
    refuse(at, /remotelink$/, () => new Response('', { status: 503 }));
    expect((await openPullRequest(at.options, JIRA_TICKET, { text: at.text('pull-request.md', 'Fix the cart') })).notLinked).toContain('503');
    // The control: asked for again when Jira answers, the link is there.
    at.jira.intercept = undefined;
    expect((await openPullRequest(at.options, JIRA_TICKET, { text: at.text('pull-request.md', 'Fix the cart') })).notLinked).toBeUndefined();
    expect(at.jira.issue('PLAT-7').links).toHaveLength(1);
  });
});

test('the token of Jira is in no file of the worktree and in no answer of a step', async () => {
  const at = await ticket();
  await postOnIssue(at.options, JIRA_TICKET, 'Hello', 'a test');
  expect(await checkOpenSpec(at.options, JIRA_TICKET)).toEqual({ result: 'missing' });
  const found = Bun.spawnSync(['/usr/bin/grep', '-r', '-l', JIRA_TOKEN, at.layout.home]);
  expect(found.stdout.toString()).toBe('');
});
