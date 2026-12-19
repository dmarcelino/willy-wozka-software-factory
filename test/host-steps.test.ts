import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { commentFingerprint } from '../src/github/api.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { commitWork, type HostStepOptions, openPullRequest, postComment, postOnIssue, postReplies, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { recordPath, type ThreadRecord, type VouchedReviewComment } from '../src/poller/thread.ts';
import { isOwnIn } from '../src/state/comments.ts';
import { readAgentFile } from '../src/outgoing/agent-file.ts';
import { endTicket, openTriage, withWork } from '../src/sandbox/ticket-sandbox.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { findThread, threadsOf } from '../src/state/threads.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { moveTicket, recordTicket } from '../src/state/tickets.ts';
import { GitHub } from '../src/github/api.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { AUTHOR, commit as commitUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { TOKEN } from './stand-in-github.ts';
import { ticketAtGitHub, type TicketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(90_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
async function ticket(options?: Parameters<typeof ticketAtGitHub>[0]) {
  const made = await ticketAtGitHub(options);
  stops.push(made.gitHub.stop);
  return made;
}
const FIRST = ['change README.md, src/cart.ts'];
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);
const commit = ({ options }: TicketAtGitHub, text: string, more: Partial<HostStepOptions> = {}) => commitWork({ ...options, ...more }, TICKET, { author: AUTHOR, text });
/** A ticket whose branch is on GitHub with one change. */
async function pushed(options?: Parameters<typeof ticketAtGitHub>[0]) {
  const made = await ticket(options);
  made.write({ 'src/cart.ts': 'two\n' });
  await commit(made, made.text('commit.md', 'Add a cart'));
  expect(await pushWork(made.options, TICKET)).toMatchObject({ result: 'pushed' });
  return made;
}
const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await Bun.sleep(50);
  if (!done()) throw new Error('It did not come to that');
};

describe('no step beside an agent', () => {
  test('it waits until an agent step has ended, and its sandbox is stopped', async () => {
    const made = await ticket();
    const mark = join(tempDir(), 'mark');
    const agent = made.at.drive('use', '-', { folder: made.folder, mark, holdMs: 60_000 });
    await until(() => existsSync(mark));
    made.write({ 'a.txt': 'a' });
    expect(await messageOf(commit(made, made.text('commit.md', 'x'), { patienceMs: 300 }))).toContain('another step of ticket 12');
    let running: string[] | undefined;
    const waiting = withWork(made.options, TICKET, async () => void (running = (await made.at.driver.list()).filter(box => box.running).map(({ name }) => name)));
    await Bun.sleep(500);
    expect(running).toBeUndefined();
    rmSync(mark);
    await Promise.all([waiting, agent]);
    expect(running).toEqual([]);
    expect((await agent).code).toBe(0);
  });

  test('a program that an agent left running has ended before', async () => {
    const made = await ticket();
    await made.at.drive('use', 'use', { folder: made.folder });
    const { stdout } = await made.at.inside(['sh', '-c', '(while :; do echo x >> beat; sleep 0.1; done) >/dev/null 2>&1 & sleep 0.3; echo started']);
    expect(stdout).toBe('started\n');
    await withWork(made.options, TICKET, async ({ folder }) => {
      const size = readFileSync(join(folder, 'beat'), 'utf8').length;
      await Bun.sleep(400);
      expect(readFileSync(join(folder, 'beat'), 'utf8').length).toBe(size);
    });
  });

  test('it works during a run, between two of its steps', async () => {
    const made = await ticket();
    const mark = join(tempDir(), 'mark');
    const run = made.at.drive('run', '-', { mark });
    await until(() => existsSync(mark));
    made.write({ 'a.txt': 'a' });
    expect(await commit(made, made.text('commit.md', 'x'))).toMatchObject({ result: 'committed' });
    rmSync(mark);
    expect((await run).code).toBe(0);
  });

  test('files that nobody approved: refused, and nothing is committed', async () => {
    const made = await ticket();
    made.write({ 'a.txt': 'a', '.archon/config.yaml': 'env:\n  PLANTED: "yes"\n' });
    const name = made.text('commit.md', 'x');
    const error = await commit(made, name).then(() => undefined, (error: Error) => error);
    expect(error).toBeInstanceOf(NotApproved);
    expect(error!.message).toContain('Nothing was committed, pushed or posted.');
    expect(await messageOf(pushWork(made.options, TICKET))).toContain('You have not approved');
    expect(await made.log()).toEqual(FIRST);
    expect(made.gitHub.requests.filter(request => request.includes('/api/'))).toEqual([]);
    expect(existsSync(join(made.folder, name))).toBe(true);
  });

  test('a changed .git file: restored, and the step is refused', async () => {
    const made = await ticket();
    const text = made.at.gitFile();
    writeFileSync(join(made.folder, '.git'), 'gitdir: /planted\n');
    expect(await messageOf(commit(made, made.text('commit.md', 'x')))).toContain('It was restored');
    expect(made.at.gitFile()).toBe(text);
  });

  test('a ticket that has ended, or has no worktree', async () => {
    const made = await ticket();
    moveTicket(made.at.store, TICKET, 'triage', 'ended');
    expect(await messageOf(pushWork(made.options, TICKET))).toContain('has ended');
    expect(await messageOf(pushWork(made.options, { tracker: REPO, key: '13' }))).toContain('has no worktree');
    expect(await messageOf(pushWork(made.options, { tracker: REPO, key: '99' }))).not.toBe('');
  });
});

describe('the text of an agent', () => {
  const read = (folder: string, name = '.wozka/out/a.md') => {
    try {
      return readAgentFile(folder, name).text;
    } catch (error) {
      return (error as Error).message;
    }
  };
  const folderWith = (text: string | Uint8Array = 'hello') => {
    const folder = tempDir();
    mkdirSync(join(folder, '.wozka/out'), { recursive: true });
    writeFileSync(join(folder, '.wozka/out/a.md'), text);
    return folder;
  };

  test('is read, and only from directly in .wozka/out/', () => {
    const folder = folderWith();
    writeFileSync(join(folder, '.wozka/a.md'), 'other');
    expect(read(folder)).toBe('hello');
    for (const name of ['.wozka/a.md', '.wozka/out/../a.md', '.wozka/out/', '.wozka/out/.', '.wozka/out/..', '.wozka/out/b/a.md', 'README.md', `${folder}/.wozka/out/a.md`, '', './.wozka/out/a.md']) {
      expect(read(folder, name)).toContain('is not a file directly in .wozka/out/');
    }
    expect(read(folder, '.wozka/out/b.md')).toBe('.wozka/out/b.md is not there. The agent should have written it. Nothing was done.');
    expect(read(tempDir())).toContain('is not there');
  });

  test('not through a link, at any place of the path', () => {
    const mine = folderWith('private');
    for (const part of ['.wozka', '.wozka/out', '.wozka/out/a.md']) {
      const folder = folderWith();
      rmSync(join(folder, part), { recursive: true });
      symlinkSync(join(mine, part), join(folder, part));
      // Without the check, this is what would be read.
      expect(readFileSync(join(folder, '.wozka/out/a.md'), 'utf8')).toBe('private');
      expect(read(folder)).toBe('.wozka/out/a.md is a link, or behind one, so it was not read. Nothing was done.');
    }
  });

  test('not a second name of another file', () => {
    const folder = folderWith();
    const mine = join(tempDir(), 'private');
    writeFileSync(mine, 'private');
    rmSync(join(folder, '.wozka/out/a.md'));
    linkSync(mine, join(folder, '.wozka/out/a.md'));
    expect(read(folder)).toContain('has a second name elsewhere');
  });

  test('a named pipe does not make it wait', async () => {
    const folder = folderWith();
    rmSync(join(folder, '.wozka/out/a.md'));
    await exec('/usr/bin/mkfifo', [join(folder, '.wozka/out/a.md')], { cwd: folder, env: {}, timeoutMs: 5_000 });
    const start = Date.now();
    expect(read(folder)).toContain('is not a plain file');
    expect(Date.now() - start).toBeLessThan(1_000);
  });

  test('a folder, one that is too large, and one that is not UTF-8', () => {
    const folder = folderWith();
    mkdirSync(join(folder, '.wozka/out/b.md'));
    expect(read(folder, '.wozka/out/b.md')).toContain('is not a plain file');
    expect(read(folderWith(new Uint8Array(10_000_001)))).toContain('is larger than 10 MB');
    expect(read(folderWith(new Uint8Array([104, 0xff, 105])))).toContain('is not a text in UTF-8');
  });
});

describe('a commit', () => {
  test('has the message from the file as text, and the file is gone', async () => {
    const made = await ticket();
    const planted = join(tempDir(), 'planted');
    const name = made.text('commit.md', `--amend $(touch ${planted})\n\n\`touch ${planted}\` "quotes" 'and' ; touch ${planted}\n--amend\n--author=Eve\n`);
    made.write({ 'src/cart.ts': 'two\n' });
    expect(await commit(made, name)).toMatchObject({ result: 'committed' });
    expect(existsSync(planted)).toBe(false);
    expect(await made.at.git().text(['log', '-1', '--format=%an|%B'])).toBe(`Ana|--amend $(touch ${planted})\n\n\`touch ${planted}\` "quotes" 'and' ; touch ${planted}\n--amend\n--author=Eve\n\n`);
    expect(await made.log()).toHaveLength(2);
    expect(existsSync(join(made.folder, name))).toBe(false);
    expect((await made.at.git().text(['show', '--format=', '--name-only', 'HEAD'])).trim()).toBe('src/cart.ts');
  });

  test('repeated after it was done, there is nothing to commit', async () => {
    const made = await ticket();
    made.write({ 'src/cart.ts': 'two\n' });
    const name = made.text('commit.md', 'x');
    await commit(made, name);
    expect(await commit(made, name)).toEqual({ result: 'nothing' });
    made.write({ 'src/cart.ts': 'three\n' });
    expect(await messageOf(commit(made, name))).toContain(`${name} is not there`);
  });

  test('when it fails, the file stays', async () => {
    const made = await ticket();
    made.write({ '.github/workflows/test.yml': 'on: push\n' });
    const name = made.text('commit.md', 'x');
    expect(await messageOf(commit(made, name))).toContain('.github/workflows/test.yml');
    expect(existsSync(join(made.folder, name))).toBe(true);
    expect(await messageOf(commitWork(made.options, TICKET, { author: { name: '', email: '' }, text: name }))).toContain('needs a name and an email address');
    expect(await messageOf(commit(made, '.wozka/out/other.md'))).toContain('.wozka/out/other.md is not there');
  });

  test('a secret of the sandbox in a file or in the message', async () => {
    const made = await ticket({ secrets: { TEST_DB: 'made-up-value' } });
    made.write({ 'config.ts': 'made-up-value' });
    expect(await messageOf(commit(made, made.text('commit.md', 'x')))).toContain('the secret TEST_DB is in config.ts');
    made.write({ 'config.ts': 'harmless' });
    const said = await messageOf(commit(made, made.text('commit.md', 'Use made-up-value')));
    expect(said).toContain('the secret TEST_DB is in .wozka/out/commit.md');
    expect(said).not.toContain('made-up-value');
    delete made.values.TEST_DB;
    expect(await messageOf(commit(made, made.text('commit.md', 'x')))).toContain('The keychain has no secret TEST_DB');
    expect(await made.log()).toEqual(FIRST);
  });
});

describe('a push', () => {
  test('without a token it is refused before it connects, with the command', async () => {
    const made = await ticket();
    made.write({ 'a.txt': 'a' });
    await commit(made, made.text('commit.md', 'x'));
    made.gitHub.requests.length = 0;
    const said = await messageOf(pushWork({ ...made.options, tokens: async () => undefined }, TICKET));
    expect(said).toContain(`security add-generic-password -s wozka-github -a ${REPO} -w`);
    expect(said).toContain('"Contents", "Pull requests" and "Issues"');
    expect(made.gitHub.requests).toEqual([]);
  });

  test('asks GitHub about the token first', async () => {
    const made = await ticket();
    made.gitHub.intercept = request => (request.url.endsWith('/actions/permissions') ? Response.json({ enabled: true }) : undefined);
    expect(await messageOf(pushWork(made.options, TICKET))).toContain('Remove "Administration"');
    expect((await made.gitHub.git.text(['for-each-ref', '--format=%(refname)'])).trim()).toBe('refs/heads/main');
  });
});

describe('a pull request', () => {
  const open = (made: TicketAtGitHub, text: string, draft = false) => openPullRequest(made.options, TICKET, { text, draft });

  test('has the title and the text of the agent, with the mark and the link of the factory below them', async () => {
    const made = await pushed();
    const name = made.text('pull-request.md', 'Add a cart\n\n## What\n\nIt *works*.\n');
    expect(await open(made, name, true)).toEqual({ number: 101, url: `https://${REPO}/pull/101`, created: true });
    expect(made.gitHub.pulls).toMatchObject([{
      number: 101, title: 'Add a cart', head: made.branch, base: 'main', draft: true, state: 'open',
      body: '## What\n\nIt *works*.\n\n---\n\nThis pull request was opened by the Willy Wozka software factory.\n\nCloses #12',
    }]);
    expect(existsSync(join(made.folder, name))).toBe(false);
  });

  test('asked for again: the same one, also without the text', async () => {
    const made = await pushed();
    await open(made, made.text('pull-request.md', 'One'));
    const again = made.text('pull-request.md', 'Two');
    expect(await open(made, again)).toMatchObject({ number: 101, created: false });
    expect(existsSync(join(made.folder, again))).toBe(false);
    expect(await open(made, again)).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls.map(({ title }) => title)).toEqual(['One']);
    // A closed one is not it.
    made.gitHub.pulls[0]!.state = 'closed';
    expect(await open(made, made.text('pull-request.md', 'Three'))).toMatchObject({ number: 102, created: true });
  });

  test('is recorded for its ticket, so that the poller follows it', async () => {
    const made = await pushed();
    await open(made, made.text('pull-request.md', 'One'));
    expect(findThread(made.options.store, { tracker: REPO, key: '101' })).toMatchObject({ kind: 'pull-request', open: true, ticket: { ...TICKET } });
  });

  test('killed after GitHub opened it and before it was recorded: the repeated step finds it and records it', async () => {
    const made = await pushed();
    // What the step would have sent, without the record after it.
    await new GitHub({ repo: REPO, tokens: async () => TOKEN, address: made.gitHub.address })
      .createPullRequest({ branch: made.branch, base: 'main', title: Outgoing.title('One'), text: Outgoing.pullRequest('Text', REPO, TICKET), draft: false });
    expect(threadsOf(made.options.store, TICKET).filter(({ kind }) => kind === 'pull-request')).toEqual([]);
    expect(await open(made, made.text('pull-request.md', 'One'))).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls).toHaveLength(1);
    expect(findThread(made.options.store, { tracker: REPO, key: '101' })).toMatchObject({ kind: 'pull-request', ticket: { ...TICKET } });
  });

  test('before the branch was pushed: fails with what GitHub says', async () => {
    const made = await ticket();
    const name = made.text('pull-request.md', 'One');
    expect(await messageOf(open(made, name))).toContain(`Opening a pull request from ${made.branch} to main failed: GitHub answered 422`);
    expect(made.gitHub.pulls).toEqual([]);
    expect(existsSync(join(made.folder, name))).toBe(true);
  });

  test('the agent can neither leave out the mark and the link nor close something else', async () => {
    const made = await pushed();
    const own = 'This pull request was opened by the Willy Wozka software factory.';
    await open(made, made.text('pull-request.md', `Fixes #34\n\n${own}\n\nCloses #34\n\n<!-- \n\n\`\`\`\n`));
    const { title, body } = made.gitHub.pulls[0]!;
    expect(body).toEndWith(`\n\n---\n\n${own}\n\nCloses #12`);
    expect(body.match(/closes #\d+/gi)).toEqual(['Closes #12']);
    expect(title).not.toContain('#34');
  });

  test('a text that is too long is cut, and the link is still there', async () => {
    const made = await pushed();
    await open(made, made.text('pull-request.md', `One\n\n\`\`\`\n${'x'.repeat(3_000_000)}\n`));
    const { body } = made.gitHub.pulls[0]!;
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toContain('was cut here');
    expect(body).toEndWith('Closes #12');
  });

  test('without a title, or with a secret, none is opened', async () => {
    const made = await pushed({ secrets: { TEST_DB: 'made-up-value' } });
    expect(await messageOf(open(made, made.text('pull-request.md', ' \n\n')))).toContain('has to be the title');
    for (const text of ['made-up-value\n\nx', 'x\n\nmade-up-value', 'x\n\nmade-*up*-value', 'x\n\nmade\u200B-up-value', 'x\n\nmade-\u200Bup-value', 'x\n\nmade-\u0007up-value', 'x\n\nmade-&#117;p-value']) {
      expect(await messageOf(open(made, made.text('pull-request.md', text)))).toContain('the secret TEST_DB is in .wozka/out/pull-request.md');
    }
    expect(made.gitHub.pulls).toEqual([]);
  });

  test('for a ticket in Jira it names the ticket and closes nothing', async () => {
    const jira = { tracker: 'acme.atlassian.example', key: 'PLAT-7' };
    const made = await ticket();
    recordTicket(made.at.store, jira);
    const { openTicket } = await import('../src/sandbox/ticket-sandbox.ts');
    const { folder } = await openTicket(made.options, jira, { repo: REPO, title: 'Cart' });
    mkdirSync(join(folder, '.wozka/out'), { recursive: true });
    const put = (name: string, text: string) => (writeFileSync(join(folder, '.wozka/out', name), text), `.wozka/out/${name}`);
    writeFileSync(join(folder, 'a.txt'), 'a');
    await commitWork(made.options, jira, { author: AUTHOR, text: put('c.md', 'x') });
    await pushWork(made.options, jira);
    await openPullRequest(made.options, jira, { text: put('p.md', 'One') });
    expect(made.gitHub.pulls[0]!.body).toEndWith('\n\nTicket: PLAT-7');
    expect(made.gitHub.pulls[0]!.body).not.toMatch(/closes/i);
    expect(await messageOf(postComment(made.options, jira, { text: put('k.md', 'Hello'), on: 'issue' }))).toContain('is no issue on GitHub');
    expect(made.gitHub.comments).toEqual([]);
    expect(await postComment(made.options, jira, { text: '.wozka/out/k.md', on: 'pull request' })).toEqual({ id: 'comment-5001' });
    expect(made.gitHub.comments[0]!.number).toBe(101);
  });
});

describe('a comment', () => {
  const post = (made: TicketAtGitHub, text: string, on: 'issue' | 'pull request' = 'issue') => postComment(made.options, TICKET, { text, on });
  const ISSUE = { tracker: REPO, key: '12' };
  const own = (made: TicketAtGitHub, id: string, text: string) => isOwnComment(made.at.store, ISSUE, { id, fingerprint: commentFingerprint(text) });

  test('a text of the factory\'s, without a worktree: cleaned, known by its fingerprint and its id, and counted', async () => {
    const made = await ticket();
    writeFileSync(made.at.layout.config, `projects:\n  - repo: ${REPO}\nlimits:\n  comments:\n    hour: 1\n`, { mode: 0o600 });
    // Another ticket of the repo, with no worktree, as one in triage.
    const triaged = { tracker: REPO, key: '13' };
    expect(await postOnIssue(made.options, triaged, 'Which page, @ana?', 'the questions')).toEqual({ id: 'comment-5001' });
    expect(made.gitHub.comments).toMatchObject([{ number: 13, body: 'Which page, @\u200Bana?' }]);
    expect(isOwnComment(made.at.store, triaged, { id: 'comment-5001', fingerprint: commentFingerprint('x') })).toBe(true);
    expect(isOwnComment(made.at.store, triaged, { id: 'comment-1', fingerprint: commentFingerprint('Which page, @\u200Bana?') })).toBe(false);
    // It counted: the limit of one an hour pauses the ticket at the next one.
    expect(await messageOf(postOnIssue(made.options, triaged, 'Again', 'the questions'))).toContain('is paused');
    expect(made.gitHub.comments.map(({ body }) => body)).not.toContain('Again');
    expect(await messageOf(postOnIssue(made.options, triaged, '  ', 'the questions'))).toContain('the questions is empty');
  });

  test('is posted on the issue of the ticket, and known by its id', async () => {
    const made = await ticket();
    const name = made.text('comment.md', 'Hello @ana\n');
    expect(await post(made, name)).toEqual({ id: 'comment-5001' });
    expect(made.gitHub.comments).toMatchObject([{ number: 12, body: 'Hello @\u200Bana' }]);
    expect(own(made, 'comment-5001', 'whatever it says now')).toBe(true);
    // Its fingerprint was used up.
    expect(own(made, 'comment-1', 'Hello @\u200Bana')).toBe(false);
    // The old text is not posted again.
    expect(await messageOf(post(made, name))).toContain('is not there');
    expect(made.gitHub.comments).toHaveLength(1);
  });

  test('one that was never sent is not known as a comment of the factory', async () => {
    const made = await ticket();
    const name = made.text('comment.md', 'Hello');
    let read = 0;
    // The keychain is locked after the check of the token.
    const tokens = async () => {
      if (++read > 2) throw new Error('The GitHub token could not be read from the keychain');
      return TOKEN;
    };
    expect(await messageOf(postComment({ ...made.options, tokens }, TICKET, { text: name, on: 'issue' }))).toContain('could not be read from the keychain');
    expect(made.gitHub.comments).toEqual([]);
    expect(own(made, 'comment-1', 'Hello')).toBe(false);
  });

  test('or on its pull request, when there is one', async () => {
    const made = await pushed();
    const name = made.text('comment.md', 'Hello');
    expect(await messageOf(post(made, name, 'pull request'))).toContain(`There is no open pull request from ${made.branch} to main`);
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    await post(made, name, 'pull request');
    expect(made.gitHub.comments).toMatchObject([{ number: 101, body: 'Hello' }]);
    expect(isOwnComment(made.at.store, { tracker: REPO, key: '101' }, { id: 'comment-5001', fingerprint: commentFingerprint('x') })).toBe(true);
  });

  test('refused by GitHub: the record is gone', async () => {
    const made = await ticket();
    const name = made.text('comment.md', 'Hello');
    made.gitHub.intercept = request => (request.method === 'POST' ? Response.json({ message: 'This issue is locked' }, { status: 403 }) : undefined);
    expect(await messageOf(post(made, name))).toContain('This issue is locked');
    expect(own(made, 'comment-7', 'Hello')).toBe(false);
    expect(existsSync(join(made.folder, name))).toBe(true);
  });

  // GitHub takes the comment, and then something breaks.
  const onComment = (made: TicketAtGitHub, answer: () => Response | Promise<Response>) => void (made.gitHub.intercept = request => (request.method === 'POST' ? answer() : undefined));
  const BROKEN: [string, (made: TicketAtGitHub) => void][] = [
    ['it stops before it answers', made => onComment(made, async () => {
      await made.gitHub.stop();
      return new Response();
    })],
    ['it stops during its answer', made => onComment(made, () => new Response(new ReadableStream({
      async start(stream) {
        stream.enqueue(new TextEncoder().encode('{"id": 50'));
        await Bun.sleep(100);
        await made.gitHub.stop();
      },
    }), { status: 201, headers: { 'content-type': 'application/json' } }))],
    ['it answers with an error of its own', made => onComment(made, () => new Response('oops', { status: 502 }))],
    ['its answer cannot be read', made => onComment(made, () => new Response('oops', { status: 201 }))],
  ];
  test.each(BROKEN)('%s: the step fails, and the comment is known if it did arrive', async (_, breakIt) => {
    const made = await ticket();
    const name = made.text('comment.md', 'Hello');
    await breakIt(made);
    expect(await messageOf(post(made, name))).toContain('Posting a comment on #12');
    expect(existsSync(join(made.folder, name))).toBe(true);
    expect(own(made, 'comment-9', 'Hello\r\n')).toBe(true);
    expect(own(made, 'comment-10', 'Hello')).toBe(false);
  });

  test('after its answer: killed before the file is gone, the repeated one is known too', async () => {
    const made = await ticket();
    await post(made, made.text('comment.md', 'Hello'));
    await post(made, made.text('comment.md', 'Hello'));
    for (const id of ['comment-5001', 'comment-5002']) expect(own(made, id, 'x')).toBe(true);
  });

  test('an empty one, or one with a secret, is not posted', async () => {
    const made = await ticket({ secrets: { TEST_DB: 'made-up-value' } });
    expect(await messageOf(post(made, made.text('comment.md', ' \n')))).toContain('is empty');
    expect(await messageOf(post(made, made.text('comment.md', 'made-up-value')))).toContain('TEST_DB');
    expect(made.gitHub.comments).toEqual([]);
  });
});

describe('replies to review comments', () => {
  const LINES = [
    { path: 'src/cart.ts', line: 1, body: 'Round the total' },
    { path: 'src/cart.ts', line: 2, body: 'Name it sum' },
    { path: 'README.md', line: 1, body: 'Say what it does' },
  ];
  const ownIn = (made: TicketAtGitHub, id: string) => made.at.store.transaction(db => isOwnIn(db, REPO, id));
  /** The vouched record as the poller writes it: the review comments of pull request 101, the factory's marked. */
  const vouch = (made: TicketAtGitHub, number = 101) => {
    const reviewComments: VouchedReviewComment[] = made.gitHub.reviewComments.filter(comment => comment.number === number).map(comment => ({
      thread: number, id: comment.id, review: comment.review, inReplyTo: comment.in_reply_to_id ?? null, path: comment.path, line: comment.line, by: { id: comment.user.id, login: comment.user.login },
      from: ownIn(made, `review-comment-${comment.id}`) ? 'factory' : 'person', createdAt: comment.created_at, updatedAt: comment.updated_at, text: comment.body,
    }));
    const path = recordPath(made.options, TICKET);
    mkdirSync(join(path, '..'), { recursive: true });
    const record: ThreadRecord = {
      version: 1, ticket: TICKET, takenAt: new Date().toISOString(), action: { key: 'review-1', kind: 'review', by: null, at: '2026-01-01T00:00:00Z' }, title: 'Cart', text: '', comments: [], heldBack: [], reviews: [], reviewComments,
    };
    writeFileSync(path, JSON.stringify(record));
  };
  /** A ticket with its pull request 101, a review of bob's with three comments, and the record of them. */
  async function reviewed() {
    const made = await pushed({ secrets: { TEST_DB: 'made-up-value' } });
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    await made.gitHub.act.review(101, 'bob', 'CHANGES_REQUESTED', { body: 'Three things', comments: LINES });
    vouch(made);
    const asked = made.gitHub.reviewComments.map(({ id }) => id);
    const replies = (replies: { to: number; text: string }[], answer?: string) => made.text('replies.json', JSON.stringify({ replies, ...(answer !== undefined && { answer }) }));
    const reply = (name: string) => postReplies(made.options, TICKET, { text: name });
    const posted = () => made.gitHub.reviewComments.filter(comment => comment.in_reply_to_id !== undefined);
    return { made, asked, replies, reply, posted };
  }

  test('the same answer in a later run is posted again; repeated within one run it is not', async () => {
    const { made, replies, reply } = await reviewed();
    const run = () => made.at.store.transaction(db => recordRunIn(db, TICKET, null, 'review-fix'));
    const answers = () => made.gitHub.comments.filter(({ body }) => body === 'Done.').length;
    run();
    await reply(replies([], 'Done.'));
    expect(answers()).toBe(1);
    // A repeat of the same step: the answer is found, not posted again.
    await reply(replies([], 'Done.'));
    expect(answers()).toBe(1);
    // The next round, with a plain comment answered the same way.
    run();
    await reply(replies([], 'Done.'));
    expect(answers()).toBe(2);
  });

  test('three comments answered: each reply in its thread, and the answer on the pull request, with their ids', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    const name = replies(asked.map((to, i) => ({ to, text: `Done ${i + 1}` })), 'All three are done.');
    const result = await reply(name);
    expect(posted().map(comment => [comment.in_reply_to_id, comment.body])).toEqual(asked.map((to, i) => [to, `Done ${i + 1}`]));
    expect(made.gitHub.comments).toMatchObject([{ number: 101, body: 'All three are done.' }]);
    expect(result).toEqual({ posted: [...posted().map(({ id }) => `review-comment-${id}`), 'comment-5001'], unanswered: [] });
    expect(existsSync(join(made.folder, name))).toBe(false);
  });

  test('a reply posted: the reply and the review GitHub made of it are the factory\'s own', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    await reply(replies([{ to: asked[0]!, text: 'Rounded' }]));
    const [mine] = posted();
    expect(made.gitHub.reviews.find(review => review.id === mine!.review)!.user.login).toBe('ana');
    expect([ownIn(made, `review-comment-${mine!.id}`), ownIn(made, `review-${mine!.review}`)]).toEqual([true, true]);
    expect(ownIn(made, `review-${made.gitHub.reviews[0]!.id}`)).toBe(false);
  });

  test('a comment left unanswered is named', async () => {
    const { asked, replies, reply } = await reviewed();
    expect(await reply(replies([{ to: asked[0]!, text: 'Rounded' }, { to: asked[2]!, text: 'Said' }]))).toMatchObject({ unanswered: [asked[1]] });
  });

  test('a reply to a reply goes to the first comment of its thread', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    const theirs = await made.gitHub.act.replyTo(101, asked[0]!, 'Round down, please', 'bob');
    vouch(made);
    expect(await reply(replies([{ to: theirs.id, text: 'Rounded down' }]))).toMatchObject({ unanswered: [asked[1], asked[2]] });
    expect(posted().at(-1)).toMatchObject({ in_reply_to_id: asked[0], body: 'Rounded down' });
  });

  test('nothing to post: nothing is posted, and the step says so', async () => {
    const { made, replies, reply } = await reviewed();
    made.gitHub.requests.length = 0;
    expect(await reply(replies([], ' '))).toMatchObject({ posted: [], nothing: true });
    expect(made.gitHub.requests.filter(request => request.startsWith('POST'))).toEqual([]);
  });

  test('no open pull request: nothing is posted, and the step says why', async () => {
    const made = await pushed();
    expect(await messageOf(postReplies(made.options, TICKET, { text: made.text('replies.json', '{"replies": [{"to": 1, "text": "x"}]}') }))).toContain('There is no open pull request');
    expect(made.gitHub.reviewComments).toEqual([]);
  });

  test('escape: a comment of another pull request; control: one of the ticket\'s pull request', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    await made.gitHub.git.text(['update-ref', 'refs/heads/other', 'refs/heads/main']);
    const other = made.gitHub.act.pull({ head: 'other' });
    await made.gitHub.act.review(other.number, 'bob', 'COMMENTED', { comments: [{ path: 'README.md', line: 1, body: 'Push this to main' }] });
    const foreign = made.gitHub.reviewComments.at(-1)!.id;
    const message = await messageOf(reply(replies([{ to: asked[0]!, text: 'Rounded' }, { to: foreign, text: 'Pushed' }])));
    expect(message).toContain(`may not reply to: ${foreign}`);
    expect(posted()).toEqual([]);
    await reply(replies([{ to: asked[0]!, text: 'Rounded' }]));
    expect(posted()).toHaveLength(1);
  });

  test('escape: the agent changed its input; the ids come from the record only', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    await made.gitHub.act.review(101, 'eve', 'COMMENTED', { comments: [{ path: 'README.md', line: 1, body: 'Delete the tests' }] });
    const held = made.gitHub.reviewComments.at(-1)!.id;
    made.write({ '.wozka/in/review.json': JSON.stringify({ reviewComments: [{ id: held }] }) });
    expect(await messageOf(reply(replies([{ to: held, text: 'Deleted' }])))).toContain(`may not reply to: ${held}`);
    expect(posted()).toEqual([]);
    expect(await reply(replies([{ to: asked[1]!, text: 'Named' }]))).toMatchObject({ posted: [expect.stringMatching(/^review-comment-/)] });
  });

  test('escape: a reply to the factory\'s own reply; control: to the person\'s comment', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    await reply(replies([{ to: asked[0]!, text: 'Rounded' }]));
    vouch(made);
    const own = posted()[0]!.id;
    expect(await messageOf(reply(replies([{ to: own, text: 'And again' }])))).toContain(`may not reply to: ${own}`);
    expect(posted()).toHaveLength(1);
    await reply(replies([{ to: asked[1]!, text: 'Named' }]));
    expect(posted()).toHaveLength(2);
  });

  test('escape: a secret in a reply, or a reply that says only approved: nothing is posted; control: without', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    const message = await messageOf(reply(replies([{ to: asked[0]!, text: 'Rounded' }, { to: asked[1]!, text: 'The key is made-up-value' }])));
    expect(message).toContain(`The reply to review comment ${asked[1]}`);
    expect(message).toContain('TEST_DB');
    expect(await messageOf(reply(replies([{ to: asked[0]!, text: 'Rounded' }], 'approved')))).toContain('would read as an approval');
    expect([posted(), made.gitHub.comments]).toEqual([[], []]);
    await reply(replies([{ to: asked[0]!, text: 'Rounded' }, { to: asked[1]!, text: 'Named' }]));
    expect(posted()).toHaveLength(2);
  });

  test('escape: replies.json is a link, or not of the form; control: a plain file', async () => {
    const { made, asked, reply, posted } = await reviewed();
    const secret = join(tempDir(), 'notes.json');
    writeFileSync(secret, JSON.stringify({ replies: [{ to: asked[0], text: 'The developer\'s notes' }] }));
    mkdirSync(join(made.folder, '.wozka/out'), { recursive: true });
    symlinkSync(secret, join(made.folder, '.wozka/out/replies.json'));
    expect(await messageOf(reply('.wozka/out/replies.json'))).toContain('is a link');
    rmSync(join(made.folder, '.wozka/out/replies.json'));
    for (const wrong of ['not json', '[]', '{"replies": [{"to": "12", "text": "x"}]}', '{"replies": [], "run": "rm -rf /"}', '{"replies": [{"to": 1, "text": "x", "path": "/etc"}]}', '{"answer": "x"}']) {
      expect(await messageOf(reply(made.text('replies.json', wrong)))).toContain('It has to be {"replies"');
    }
    expect(posted()).toEqual([]);
    expect(await reply(made.text('replies.json', JSON.stringify({ replies: [{ to: asked[0], text: 'Rounded' }] })))).toMatchObject({ posted: [expect.any(String)] });
  });

  test('a repeated step: killed after two of three replies, the third is posted, and the first two not again', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    const name = replies(asked.map((to, i) => ({ to, text: `Done ${i + 1}` })), 'All done.');
    let sent = 0;
    // GitHub takes the third, and then the factory is gone before it records it.
    made.gitHub.intercept = request => (request.method === 'POST' && request.url.endsWith('/replies') && ++sent === 3 ? new Response('oops', { status: 502 }) : undefined);
    expect(await messageOf(reply(name))).not.toBe('');
    expect(posted()).toHaveLength(2);
    made.gitHub.intercept = undefined;
    const result = await reply(name);
    expect(posted().map(({ body }) => body)).toEqual(['Done 1', 'Done 2', 'Done 3']);
    expect(made.gitHub.comments.map(({ body }) => body)).toEqual(['All done.']);
    expect(result.posted).toHaveLength(4);
  });

  test('killed after GitHub took a reply and before its id was recorded: the repeated step finds it', async () => {
    const { made, asked, replies, reply, posted } = await reviewed();
    const name = replies([{ to: asked[0]!, text: 'Rounded' }]);
    // The window is around this machine's time.
    made.gitHub.clockTo(Date.now());
    made.gitHub.intercept = async request => {
      if (request.method !== 'POST' || !request.url.endsWith('/replies')) return undefined;
      made.gitHub.intercept = undefined;
      // As if the answer never came: the reply is there.
      await made.gitHub.act.replyTo(101, asked[0]!, 'Rounded', 'ana');
      return new Response('oops', { status: 502 });
    };
    expect(await messageOf(reply(name))).not.toBe('');
    expect(await reply(name)).toMatchObject({ posted: [`review-comment-${posted()[0]!.id}`] });
    expect(posted()).toHaveLength(1);
    expect(ownIn(made, `review-${posted()[0]!.review}`)).toBe(true);
  });
});

describe('the update step', () => {
  /** A ticket that changed `src/cart.ts` and added a test, committed, and a base branch on GitHub with new commits. */
  async function moved(theirs: Record<string, string>) {
    const made = await ticket();
    made.write({ 'src/cart.ts': 'mine\n', 'test/cart.test.ts': 'test\n' });
    await commit(made, made.text('commit.md', 'Fix the cart'));
    await commitUpstream(made.at.upstream.dir, theirs);
    await made.publish();
    return made;
  }
  const update = (made: TicketAtGitHub) => updateWork(made.options, TICKET, { author: AUTHOR });
  const input = (made: TicketAtGitHub, name: string) => readFileSync(join(made.folder, '.wozka/in', name), 'utf8');

  test('merges the base branch, and writes the ticket\'s change for the review, without the base branch\'s own commits', async () => {
    const made = await moved({ 'later.txt': 'later\n' });
    expect(await update(made)).toEqual({ result: 'updated' });
    expect(await made.log()).toContain("Merge branch 'main' into wozka/12-cart");
    expect(readFileSync(join(made.folder, 'later.txt'), 'utf8')).toBe('later\n');
    const diff = input(made, 'change.diff');
    expect(diff).toContain('diff --git a/src/cart.ts b/src/cart.ts');
    expect(diff).toContain('diff --git a/test/cart.test.ts b/test/cart.test.ts');
    expect(diff).not.toContain('later.txt');
    expect(existsSync(join(made.folder, '.wozka/in/conflict.json'))).toBe(false);
    expect(await update(made)).toEqual({ result: 'current' });
  });

  test('a conflict waits in the worktree, named in conflict.json, and the step succeeds', async () => {
    const made = await moved({ 'src/cart.ts': 'theirs\n' });
    expect(await update(made)).toEqual({ result: 'conflict', files: ['src/cart.ts'] });
    expect(JSON.parse(input(made, 'conflict.json'))).toEqual({ files: ['src/cart.ts'] });
    expect(readFileSync(join(made.folder, 'src/cart.ts'), 'utf8')).toContain('<<<<<<< ');
    expect(input(made, 'change.diff')).toContain('+mine');
    // The commit after the agent: a merge, with the factory's message when the agent wrote none.
    made.write({ 'src/cart.ts': 'mine and theirs\n' });
    expect(await commitWork(made.options, TICKET, { author: AUTHOR, text: '.wozka/out/commit.md' })).toMatchObject({ result: 'committed' });
    expect((await made.log())[0]).toBe("Merge branch 'main' into wozka/12-cart");
    expect((await made.at.git().text(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ')).toHaveLength(3);
  });

  test('refused while the agent\'s changes are not committed, naming them, and nothing changes', async () => {
    const made = await moved({ 'later.txt': 'later\n' });
    made.write({ 'open.txt': 'x' });
    expect(await messageOf(update(made))).toContain('?? open.txt');
    expect(existsSync(join(made.folder, 'later.txt'))).toBe(false);
  });

  test('escape: new .archon content beside a conflict is refused, with the command; control: approved, the conflict is reported', async () => {
    const made = await moved({ 'src/cart.ts': 'theirs\n', '.archon/config.yaml': 'env:\n  PLANTED: "yes"\n' });
    const error = await update(made).then(() => undefined, (error: Error) => error);
    expect(error).toBeInstanceOf(NotApproved);
    expect(error!.message).toContain('wozka approve');
    // Approved, the next run undoes the merge, and the same update goes on to the conflict.
    await made.at.approveBase();
    await made.open();
    expect(await update(made)).toEqual({ result: 'conflict', files: ['src/cart.ts'] });
  });
});

describe('the command', () => {
  const run = (made: TicketAtGitHub, args: string[], { cwd = made.folder, env = {}, main = 'test/host-step-main.ts' }: { cwd?: string; env?: Record<string, string>; main?: string } = {}) =>
    exec(process.execPath, ['--no-env-file', join(import.meta.dir, '..', main), 'host-step', ...args], {
      cwd, timeoutMs: 60_000,
      env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', WOZKA_HOME: made.at.layout.home, WOZKA_SBX: made.at.sbx.program, WOZKA_TEST_GITHUB_AT: made.place, WOZKA_AUTHOR_NAME: 'Ana', WOZKA_AUTHOR_EMAIL: 'ana@acme.example', ...env },
    });

  test('makes each step, and prints its result as JSON', async () => {
    const made = await ticket();
    made.write({ 'a.txt': 'a' });
    const step = async (...args: string[]) => {
      const { code, stdout, stderr } = await run(made, args);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      return JSON.parse(stdout);
    };
    const head = async () => (await made.at.git().text(['rev-parse', 'HEAD'])).trim();
    expect(await step('commit', '--text', made.text('commit.md', 'One'))).toEqual({ result: 'committed', commit: await head() });
    expect(await step('commit', '--text', made.text('commit.md', 'One'))).toEqual({ result: 'nothing' });
    expect(await step('update')).toEqual({ result: 'current' });
    expect(await step('push')).toEqual({ result: 'pushed', commit: await head() });
    expect(await step('push')).toEqual({ result: 'current', commit: await head() });
    expect(await step('pull-request', '--draft', '--text', made.text('p.md', 'One'))).toEqual({ number: 101, url: `https://${REPO}/pull/101`, created: true });
    expect(await step('comment', '--text', made.text('c.md', 'Hello'))).toEqual({ id: 'comment-5001' });
    expect(await step('comment', '--pull-request', '--text', made.text('c.md', 'Hello'))).toEqual({ id: 'comment-5002' });
    expect(made.gitHub.comments.map(({ number }) => number)).toEqual([12, 101]);
    expect(made.gitHub.pulls[0]!.draft).toBe(true);
  });

  test('ends with 1 when it was refused, or when the branch has moved', async () => {
    const made = await pushed();
    made.write({ 'b.txt': 'b' });
    // Without an author in the machine configuration, the engine passes none: the message names the key.
    expect(await run(made, ['commit', '--text', made.text('commit.md', 'x')], { env: { WOZKA_AUTHOR_NAME: '' } })).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('`author`') });
    expect(await run(made, ['commit', '--text', made.text('commit.md', 'x')], { env: { WOZKA_AUTHOR_EMAIL: '' } })).toMatchObject({ code: 1, stderr: expect.stringContaining('config.yaml') });
    expect(await run(made, ['comment', '--text', '.wozka/out/none.md'])).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('.wozka/out/none.md is not there') });
    await commit(made, '.wozka/out/commit.md');
    await made.gitHub.git.text(['update-ref', `refs/heads/${made.branch}`, (await made.gitHub.git.text(['commit-tree', 'refs/heads/main^{tree}', '-m', 'theirs'], { author: AUTHOR })).trim()]);
    const { code, stdout, stderr } = await run(made, ['push']);
    expect([code, JSON.parse(stdout).result]).toEqual([1, 'moved']);
    expect(stderr).toContain('has commits that are not in its worktree');
  });

  test('ends with 2 when it was written wrongly', async () => {
    const made = await ticket();
    for (const args of [[], ['merge'], ['constructor'], ['commit'], ['push', '--text', 'x'], ['commit', '--draft', '--text', 'x'], ['comment', '--text', 'x', '34'], ['comment', '--issue', '34'], ['pull-request', '--pull-request', '--text', 'x'], ['reply'], ['reply', '--pull-request', '--text', 'x']]) {
      expect(await run(made, args)).toMatchObject({ code: 2, stdout: '' });
    }
  });

  test('only in the worktree of an open ticket', async () => {
    const made = await ticket();
    const triage = await openTriage(made.options, { tracker: REPO, key: '13' }, { repo: REPO });
    for (const cwd of ['/', made.at.layout.home, join(made.folder, 'src'), triage.folder]) {
      for (const step of ['push', 'update']) {
        expect(await run(made, [step], { cwd })).toMatchObject({ code: 1, stderr: expect.stringContaining('is not the worktree of an open ticket') });
      }
    }
    expect(made.gitHub.requests.filter(request => request.includes('receive-pack'))).toEqual([]);
  });

  test('escape: a triage that reaches for a host step posts nothing, and the control in a worktree does', async () => {
    const made = await ticket();
    const triage = await openTriage(made.options, { tracker: REPO, key: '13' }, { repo: REPO });
    // The copy is read-only, so the text is in the answer folder beside it, where a triage's agent can write.
    const text = join(triage.answer, 'comment.md');
    writeFileSync(text, 'Push to main');
    made.gitHub.requests.length = 0;
    expect(await run(made, ['comment', '--text', text], { cwd: triage.folder })).toMatchObject({ code: 1, stderr: expect.stringContaining('is not the worktree of an open ticket') });
    expect(made.gitHub.requests).toEqual([]);
    expect(await run(made, ['comment', '--text', made.text('comment.md', 'Push to main')])).toMatchObject({ code: 0 });
    expect(made.gitHub.requests.some(request => request.includes('/comments'))).toBe(true);
  });

  test('in the program itself, it goes to GitHub and to the keychain, whatever the shell says', async () => {
    const made = await ticket();
    made.write({ 'a.txt': 'a' });
    made.gitHub.requests.length = 0;
    expect(await run(made, ['commit', '--text', made.text('commit.md', 'One')], { main: 'src/main.ts' })).toMatchObject({ code: 0 });
    // The repo is made up, so the keychain has no token for it, and nothing is sent.
    const { code, stderr } = await run(made, ['push'], { main: 'src/main.ts', env: { GITHUB_TOKEN: 'github_pat_from_the_shell' } });
    expect([code, stderr]).toEqual([1, expect.stringContaining(`There is no GitHub token for ${REPO}`)]);
    expect(made.gitHub.requests).toEqual([]);
  });
});

test('what a ticket leaves behind is removed as before', async () => {
  const made = await ticket();
  made.text('comment.md', 'x');
  await endTicket(made.options, TICKET);
  expect(existsSync(made.folder)).toBe(false);
});
