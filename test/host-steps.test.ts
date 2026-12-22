import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { commentFingerprint } from '../src/github/api.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { checkOpenSpec, closeSpec, commitWork, type HostStepOptions, openPullRequest, postComment, postOnIssue, postReplies, postVerdict, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { FORK_COMMENT } from '../src/pull/notices.ts';
import { endRun, latestRun } from '../src/state/runs.ts';
import { tellWorkFailed, WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { recordPath, type ThreadRecord, type VouchedReviewComment } from '../src/poller/thread.ts';
import { isOwnIn } from '../src/state/comments.ts';
import { readAgentFile } from '../src/outgoing/agent-file.ts';
import { endTicket, openTriage, withWork } from '../src/sandbox/ticket-sandbox.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { findThread, threadsOf } from '../src/state/threads.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { findTicket, moveTicket, recordTicket } from '../src/state/tickets.ts';
import { findSpec, recordDeveloperSpecIn } from '../src/spec/records.ts';
import { openTicket } from '../src/sandbox/ticket-sandbox.ts';
import { recordThread } from '../src/state/threads.ts';
import type { Ref } from '../src/state/tickets.ts';
import { GitHub } from '../src/github/api.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { AUTHOR, commit as commitUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { TOKEN } from './stand-in-github.ts';
import { ticketAtGitHub, type TicketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from './ticket-factory.ts';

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

describe('a commit with a fixed message', () => {
  const SETUP = "Set up OpenSpec for the factory's stories";

  test('the setup of OpenSpec: exactly that message, and a commit.md the agent left is not used', async () => {
    const made = await ticket();
    made.write({ 'openspec/config.yaml': 'schema: spec-driven\n' });
    const left = made.text('commit.md', 'Something else entirely');
    expect(await commitWork(made.options, TICKET, { author: AUTHOR, message: SETUP })).toMatchObject({ result: 'committed' });
    expect(await made.at.git().text(['log', '-1', '--format=%B'])).toBe(`${SETUP}\n\n`);
    expect((await made.at.git().text(['show', '--format=', '--name-only', 'HEAD'])).trim()).toBe('openspec/config.yaml');
    expect(readFileSync(join(made.folder, left), 'utf8')).toBe('Something else entirely');
    // Repeated, or with nothing set up: nothing to commit.
    expect(await commitWork(made.options, TICKET, { author: AUTHOR, message: SETUP })).toEqual({ result: 'nothing' });
  });

  test('follows the same rules as any commit', async () => {
    const made = await ticket({ secrets: { TEST_DB: 'made-up-value' } });
    made.write({ '.github/workflows/test.yml': 'on: push\n' });
    expect(await messageOf(commitWork(made.options, TICKET, { author: AUTHOR, message: SETUP }))).toContain('.github/workflows/test.yml');
    rmSync(join(made.folder, '.github'), { recursive: true });
    made.write({ 'a.txt': 'a' });
    expect(await messageOf(commitWork(made.options, TICKET, { author: AUTHOR, message: 'Use made-up-value' }))).toContain('the secret TEST_DB is in The message of the workflow');
    expect(await messageOf(commitWork(made.options, TICKET, { author: AUTHOR, message: ' ' }))).toContain('The message of the commit is empty');
    expect(await messageOf(commitWork(made.options, TICKET, { author: AUTHOR, message: SETUP, text: made.text('commit.md', 'x') }))).toContain('not from both or neither');
    expect(await made.log()).toEqual(FIRST);
  });
});

describe('the check whether OpenSpec is set up', () => {
  test('a real folder is set up, and none is missing', async () => {
    const made = await ticket();
    expect(await checkOpenSpec(made.options, TICKET)).toEqual({ result: 'missing' });
    made.write({ 'openspec/config.yaml': 'schema: spec-driven\n' });
    expect(await checkOpenSpec(made.options, TICKET)).toEqual({ result: 'set-up' });
  });

  test('escape: a link in its place fails and names the link, and nothing of the folder it leads to is read', async () => {
    const made = await ticket();
    const developers = tempDir();
    writeFileSync(join(developers, 'config.yaml'), 'mine\n');
    symlinkSync(developers, join(made.folder, 'openspec'));
    expect(await messageOf(checkOpenSpec(made.options, TICKET))).toContain('openspec in the worktree is a link');
    rmSync(join(made.folder, 'openspec'));
    writeFileSync(join(made.folder, 'openspec'), 'a file');
    expect(await messageOf(checkOpenSpec(made.options, TICKET))).toContain('openspec in the worktree is no folder');
    // Control: a real folder in its place is set up.
    rmSync(join(made.folder, 'openspec'));
    mkdirSync(join(made.folder, 'openspec'));
    expect(await checkOpenSpec(made.options, TICKET)).toEqual({ result: 'set-up' });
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

describe('the spec pull request', () => {
  const CHANGE = { 'openspec/changes/add-order-export/proposal.md': '## Why\n' };
  const SPEC_TEXT = 'Export orders\n\n## Summary\n\nOrders can be exported.\n\nCloses #12\n';
  const FOOTER = '\n\n---\n\nThis pull request was opened by the Willy Wozka software factory.\n\nFor #12. This pull request holds only the spec. ' +
    'To start the build, add the label `approved` or comment `approved`. To ask for changes, comment here. The factory closes it without a merge once the code pull request is open.';
  const openSpec = (made: TicketAtGitHub, text: string, then = 'story-build') => openPullRequest(made.options, TICKET, { text, spec: true, then });
  /** A ticket in `spec` whose spec branch is on GitHub. */
  async function specPushed() {
    const made = await ticket();
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    made.write(CHANGE);
    await commit(made, made.text('commit.md', 'Propose the export of orders'));
    expect(await pushWork(made.options, TICKET, { spec: true })).toMatchObject({ result: 'pushed', change: 'add-order-export' });
    return made;
  }

  test('a push of the spec records GitHub\'s time after it, and a repeated push of the same commit keeps it', async () => {
    const made = await specPushed();
    const at = findSpec(made.options.store, TICKET)?.pushedAt;
    expect(at).toBe(made.gitHub.now());
    made.gitHub.clockTo(Date.parse(at!) + 60_000);
    expect(await pushWork(made.options, TICKET, { spec: true })).toMatchObject({ result: 'current' });
    expect(findSpec(made.options.store, TICKET)?.pushedAt).toBe(at);
  });

  test('is a draft from the spec branch that links its ticket without closing it, and moves the ticket to spec-approval', async () => {
    const made = await specPushed();
    expect(await openSpec(made, made.text('spec-pull-request.md', SPEC_TEXT))).toEqual({ number: 101, url: `https://${REPO}/pull/101`, created: true });
    const [pull] = made.gitHub.pulls;
    expect(pull).toMatchObject({ number: 101, title: 'Export orders', head: `${made.branch}-spec`, base: 'main', draft: true, state: 'open' });
    expect(pull!.body).toEndWith(FOOTER);
    expect(pull!.body).toStartWith('## Summary\n\nOrders can be exported.');
    // The agent's closing words are broken: a merge of it closes no issue.
    expect(pull!.body.match(/closes #\d+/gi)).toBeNull();
    expect(findTicket(made.options.store, TICKET)!.stage).toBe('spec-approval');
    expect(findSpec(made.options.store, TICKET)).toMatchObject({ thread: '101', thenWorkflow: 'story-build', change: 'add-order-export' });
    expect(findThread(made.options.store, { tracker: REPO, key: '101' })).toMatchObject({ kind: 'pull-request', open: true, ticket: { ...TICKET } });
    // The ticket's own branch never went to GitHub.
    expect(made.gitHub.pulls).toHaveLength(1);
  });

  test('repeated in spec-approval: the one it recorded is found, and the ticket stays', async () => {
    const made = await specPushed();
    await openSpec(made, made.text('spec-pull-request.md', SPEC_TEXT));
    expect(await openSpec(made, made.text('spec-pull-request.md', 'Other'))).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls).toHaveLength(1);
    expect(findTicket(made.options.store, TICKET)!.stage).toBe('spec-approval');
  });

  test('killed after GitHub opened it: the repeated step finds it, records it and moves the ticket', async () => {
    const made = await specPushed();
    await new GitHub({ repo: REPO, tokens: async () => TOKEN, address: made.gitHub.address })
      .createPullRequest({ branch: `${made.branch}-spec`, base: 'main', title: Outgoing.title('Export orders'), text: Outgoing.specPullRequest('Text', REPO, TICKET, 'approved'), draft: true });
    expect(await openSpec(made, made.text('spec-pull-request.md', SPEC_TEXT))).toMatchObject({ number: 101, created: false });
    expect(made.gitHub.pulls).toHaveLength(1);
    expect(findTicket(made.options.store, TICKET)!.stage).toBe('spec-approval');
    expect(findSpec(made.options.store, TICKET)).toMatchObject({ thread: '101', thenWorkflow: 'story-build' });
  });

  test('not pushed, in another stage, or without a plain workflow: none is opened and nothing recorded', async () => {
    const made = await ticket();
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    const name = made.text('spec-pull-request.md', SPEC_TEXT);
    expect(await messageOf(openSpec(made, name))).toContain('has not pushed the spec');
    made.write(CHANGE);
    await commit(made, made.text('commit.md', 'Propose'));
    await pushWork(made.options, TICKET, { spec: true });
    moveTicket(made.options.store, TICKET, 'spec', 'build');
    expect(await messageOf(openSpec(made, name))).toContain('is in build, and a spec pull request is opened only in spec');
    moveTicket(made.options.store, TICKET, 'build', 'spec');
    expect(await messageOf(openSpec(made, name, '../story-build'))).toContain('is no workflow');
    expect(await messageOf(openPullRequest(made.options, TICKET, { text: name, spec: true }))).toContain('needs the workflow its approval starts');
    expect(made.gitHub.pulls).toEqual([]);
    expect(findSpec(made.options.store, TICKET)).not.toHaveProperty('thread');
    expect(existsSync(join(made.folder, name))).toBe(true);
    // A spec pull request someone else opened from that branch is not taken for the ticket's in another stage.
    moveTicket(made.options.store, TICKET, 'spec', 'review');
    await new GitHub({ repo: REPO, tokens: async () => TOKEN, address: made.gitHub.address })
      .createPullRequest({ branch: `${made.branch}-spec`, base: 'main', title: Outgoing.title('Theirs'), text: Outgoing.comment('x', REPO), draft: true });
    expect(await messageOf(openSpec(made, name))).toContain('is in review');
    expect(findSpec(made.options.store, TICKET)).not.toHaveProperty('thread');
  });

  test('the code pull request links its spec, besides the mark and the link that closes the issue', async () => {
    const made = await specPushed();
    await openSpec(made, made.text('spec-pull-request.md', SPEC_TEXT));
    moveTicket(made.options.store, TICKET, 'spec-approval', 'build');
    made.write({ 'src/export.ts': 'export\n' });
    await commit(made, made.text('commit.md', 'Export orders'));
    await pushWork(made.options, TICKET);
    await openPullRequest(made.options, TICKET, { text: made.text('pull-request.md', 'Export orders\n\nIt works.\n\nSpec: #77') });
    const code = made.gitHub.pulls[1]!;
    expect(code).toMatchObject({ number: 102, head: made.branch, draft: false });
    expect(code.body).toEndWith('This pull request was opened by the Willy Wozka software factory.\n\nCloses #12\n\nSpec: #101');
    expect(findTicket(made.options.store, TICKET)!.stage).toBe('review');
  });
});

describe('the spec pull request once the code pull request exists', () => {
  /** A ticket in `review` with spec pull request 101 and code pull request 102. */
  async function built() {
    const made = await ticket();
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    made.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
    await commit(made, made.text('commit.md', 'Propose'));
    await pushWork(made.options, TICKET, { spec: true });
    await openPullRequest(made.options, TICKET, { text: made.text('s.md', 'Export orders'), spec: true, then: 'story-build' });
    moveTicket(made.options.store, TICKET, 'spec-approval', 'build');
    made.write({ 'src/export.ts': 'export\n' });
    await commit(made, made.text('commit.md', 'Export orders'));
    await pushWork(made.options, TICKET);
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'Export orders') });
    return made;
  }
  const onSpec = (made: TicketAtGitHub) => made.gitHub.comments.filter(({ number }) => number === 101).map(({ body }) => body);

  test('gets one comment that links the code pull request, and is closed without a merge', async () => {
    const made = await built();
    expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'closed' });
    expect(onSpec(made)).toEqual([expect.stringMatching(new RegExp(`^The build is in \\[https://${REPO}/pull/102\\]\\(<https://${REPO}/pull/102>\\)\\. This spec pull request is closed without a merge, as the factory does with every spec it has built\\.$`))]);
    expect(made.gitHub.pulls[0]).toMatchObject({ number: 101, state: 'closed', merged: false });
    expect(made.gitHub.pulls[1]).toMatchObject({ number: 102, state: 'open' });
    expect(findSpec(made.options.store, TICKET)).toMatchObject({ closed: true });
    // Repeated: nothing more.
    expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'nothing' });
    expect(onSpec(made)).toHaveLength(1);
  });

  test('repeated after a kill between the comment and the close: no second comment, and it is closed', async () => {
    const made = await built();
    made.gitHub.intercept = request => (request.method === 'PATCH' && request.url.endsWith('/pulls/101') ? new Response('{}', { status: 500 }) : undefined);
    expect(await messageOf(closeSpec(made.options, TICKET))).not.toBe('');
    expect(made.gitHub.pulls[0]!.state).toBe('open');
    made.gitHub.intercept = undefined;
    expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'closed' });
    expect(onSpec(made)).toHaveLength(1);
    expect(made.gitHub.pulls[0]!.state).toBe('closed');
  });

  test('closed already on GitHub: the step succeeds and posts nothing', async () => {
    const made = await built();
    made.gitHub.pulls[0]!.state = 'closed';
    expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'nothing' });
    expect(onSpec(made)).toEqual([]);
    expect(findSpec(made.options.store, TICKET)).toMatchObject({ closed: true });
  });

  test('before the code pull request: the step fails and the spec pull request stays open', async () => {
    const made = await ticket();
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    made.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
    await commit(made, made.text('commit.md', 'Propose'));
    await pushWork(made.options, TICKET, { spec: true });
    await openPullRequest(made.options, TICKET, { text: made.text('s.md', 'Export orders'), spec: true, then: 'story-build' });
    expect(await messageOf(closeSpec(made.options, TICKET))).toContain('has no code pull request recorded, so its spec pull request #101 stays open');
    expect(made.gitHub.pulls[0]!.state).toBe('open');
    expect(made.gitHub.comments).toEqual([]);
  });

  test('a ticket without a spec: nothing', async () => {
    const made = await pushed();
    await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
    expect(await closeSpec(made.options, TICKET)).toEqual({ result: 'nothing' });
    expect(made.gitHub.comments).toEqual([]);
  });

  describe('replies on the spec pull request', () => {
    /** The vouched record as the poller writes it, with the review comments of both pull requests. */
    const vouch = (made: TicketAtGitHub) => {
      const reviewComments: VouchedReviewComment[] = made.gitHub.reviewComments.map(comment => ({
        thread: comment.number, id: comment.id, review: comment.review, inReplyTo: comment.in_reply_to_id ?? null, path: comment.path, line: comment.line, by: { id: comment.user.id, login: comment.user.login },
        from: 'person', createdAt: comment.created_at, updatedAt: comment.updated_at, text: comment.body,
      }));
      const path = recordPath(made.options, TICKET);
      mkdirSync(join(path, '..'), { recursive: true });
      const record: ThreadRecord = {
        version: 1, ticket: TICKET, takenAt: new Date().toISOString(), action: { key: 'review-1', kind: 'review', by: null, at: '2026-01-01T00:00:00Z' }, title: 'Cart', text: '', comments: [], heldBack: [], reviews: [], reviewComments,
      };
      writeFileSync(path, JSON.stringify(record));
    };

    test('escape: a reply to a review comment of the code pull request posts nothing; control: one of the spec pull request is posted', async () => {
      const made = await built();
      await made.gitHub.act.review(101, 'bob', 'COMMENTED', { body: 'On the spec', comments: [{ path: 'openspec/changes/add-order-export/proposal.md', line: 1, body: 'A date filter?' }] });
      await made.gitHub.act.review(102, 'bob', 'COMMENTED', { body: 'On the code', comments: [{ path: 'src/export.ts', line: 1, body: 'Rename it' }] });
      vouch(made);
      const [ofSpec, ofCode] = made.gitHub.reviewComments.map(({ id }) => id);
      const replies = (to: number) => made.text('replies.json', JSON.stringify({ replies: [{ to, text: 'Answered' }] }));
      const before = made.gitHub.reviewComments.length;
      expect(await messageOf(postReplies(made.options, TICKET, { text: replies(ofCode!), spec: true }))).toContain(`that the factory may not reply to: ${ofCode}`);
      expect(made.gitHub.reviewComments).toHaveLength(before);
      // Control.
      expect(await postReplies(made.options, TICKET, { text: replies(ofSpec!), spec: true })).toMatchObject({ posted: [expect.stringMatching(/^review-comment-/)] });
      expect(made.gitHub.reviewComments.at(-1)).toMatchObject({ number: 101, in_reply_to_id: ofSpec, body: 'Answered' });
    });

    test('without an open spec pull request nothing is posted', async () => {
      const made = await pushed();
      await openPullRequest(made.options, TICKET, { text: made.text('p.md', 'One') });
      expect(await messageOf(postReplies(made.options, TICKET, { text: made.text('replies.json', '{"replies": [], "answer": "Hi"}'), spec: true }))).toContain('has no open spec pull request');
      expect(made.gitHub.comments).toEqual([]);
    });
  });
});

describe("a developer's spec", () => {
  // Spec pull request 57 from ana's branch `ana/export-orders`, and a spec handed over from the terminal: each recorded as
  // the dispatcher does once the check passed, with its worktree on a branch of the factory's own, in `build`.
  const SPEC: Ref = { tracker: REPO, key: '57' };
  const TERMINAL: Ref = { tracker: REPO, key: 'spec-export-orders' };
  const MARK = 'This pull request was opened by the Willy Wozka software factory.';
  const put = (folder: string, name: string, text: string) => (writeFiles(folder, { [`.wozka/out/${name}`]: text }), `.wozka/out/${name}`);

  /** The ticket's worktree with a commit of code on it, pushed: what `story-build` has before its pull request. */
  async function developerSpec(ticket: Ref) {
    const made = await ticket_({ branches: ['ana/export-orders'] });
    const { store } = made.options;
    const terminal = ticket.key !== SPEC.key;
    const pull = terminal ? undefined : made.gitHub.act.pull({ head: 'ana/export-orders', number: 57, title: 'Export orders' });
    recordTicket(store, ticket);
    if (!terminal) recordThread(store, ticket, ticket, 'pull-request', made.gitHub.now());
    moveTicket(store, ticket, 'triage', 'spec');
    const { folder, branch } = await openTicket(made.options, ticket, { repo: REPO, title: terminal ? '' : 'Export orders' });
    const commit = (await made.at.git(ticket).text(['rev-parse', 'HEAD'])).trim();
    store.transaction(db => recordDeveloperSpecIn(db, ticket, terminal
      ? { repo: REPO, branch, commit, change: 'export-orders', then: 'story-build' }
      : { repo: REPO, branch: 'ana/export-orders', commit, change: 'export-orders', thread: '57', sourceRef: 'refs/heads/ana/export-orders', then: 'story-build' }));
    moveTicket(store, ticket, 'spec', 'build');
    writeFiles(folder, { 'src/export.ts': 'export\n' });
    await commitWork(made.options, ticket, { author: AUTHOR, text: put(folder, 'commit.md', 'Export orders') });
    expect(await pushWork(made.options, ticket)).toMatchObject({ result: 'pushed' });
    const open = (text = 'Export orders\n\nOrders can be exported.\n') => openPullRequest(made.options, ticket, { text: put(folder, 'pull-request.md', text) });
    return { ...made, pull, folder, branch, open };
  }
  const ticket_ = ticket;

  describe('the code pull request', () => {
    test('from the factory\'s own branch, ready for review, with the mark and `Spec: #57`, and no closing words', async () => {
      const made = await developerSpec(SPEC);
      expect(made.branch).toBe('wozka/57-export-orders');
      const { number, created } = await made.open('Export orders\n\nOrders can be exported.\n\nCloses #13\n');
      expect(created).toBe(true);
      const code = made.gitHub.pulls.find(pull => pull.number === number)!;
      expect(code).toMatchObject({ head: 'wozka/57-export-orders', base: 'main', draft: false, state: 'open' });
      expect(code.body).toStartWith('Orders can be exported.\n\n');
      expect(code.body).toEndWith(`\n\n---\n\n${MARK}\n\nSpec: #57`);
      // The agent's closing words are broken, and the factory adds none: the spec pull request is no issue.
      expect(code.body.match(/closes #\d+/gi)).toBeNull();
      expect(findThread(made.options.store, { tracker: REPO, key: String(number) })).toMatchObject({ kind: 'pull-request', ticket: { ...SPEC } });
      expect(findTicket(made.options.store, SPEC)!.stage).toBe('review');
      // The spec pull request is as it was, with the developer's branch.
      expect(made.pull).toMatchObject({ number: 57, head: 'ana/export-orders', state: 'open' });
    });

    test('from the terminal: the mark only, with no spec link and no closing words', async () => {
      const made = await developerSpec(TERMINAL);
      expect(made.branch).toBe('wozka/spec-export-orders');
      const { number } = await made.open();
      const code = made.gitHub.pulls.find(pull => pull.number === number)!;
      expect(code).toMatchObject({ head: 'wozka/spec-export-orders', draft: false });
      expect(code.body).toBe(`Orders can be exported.\n\n---\n\n${MARK}`);
      expect(findTicket(made.options.store, TERMINAL)!.stage).toBe('review');
    });

    test('escape: the spec pull request found by its branch is not taken for the code pull request; control: a second call finds the code pull request it opened', async () => {
      const made = await developerSpec(SPEC);
      // GitHub's answer for the factory's branch holds spec pull request 57, as the factory must not trust.
      const spec = await (await fetch(`${made.gitHub.address}/repos/acme/webshop/pulls/57`, { headers: { authorization: `Bearer ${TOKEN}` } })).json() as Record<string, any>;
      expect(spec.number).toBe(57);
      made.gitHub.intercept = request => {
        const url = new URL(request.url);
        if (request.method !== 'GET' || !url.pathname.endsWith('/pulls') || url.searchParams.get('head') === null) return undefined;
        return Response.json([{ ...spec, head: { ...spec.head, ref: made.branch } }]);
      };
      const opened = await made.open();
      expect(opened).toMatchObject({ created: true });
      expect(opened.number).not.toBe(57);
      expect(made.gitHub.pulls.find(pull => pull.number === opened.number)).toMatchObject({ head: 'wozka/57-export-orders' });
      const ownThreads = threadsOf(made.options.store, SPEC).filter(({ kind }) => kind === 'pull-request').map(({ key }) => key);
      expect(ownThreads.sort()).toEqual(['57', String(opened.number)].sort());
      expect(findSpec(made.options.store, SPEC)).toMatchObject({ thread: '57', closed: false });
      // Control: without that answer, the code pull request is found as any other.
      made.gitHub.intercept = undefined;
      expect(await made.open()).toMatchObject({ number: opened.number, created: false });
      expect(made.gitHub.pulls).toHaveLength(2);
    });

    test('never from the spec\'s own branch: a worktree on it opens none', async () => {
      const made = await developerSpec(SPEC);
      // As if the worktree had been made on the developer's branch.
      made.options.store.transaction(db => db.run('UPDATE spec SET branch = ? WHERE ticket_id = (SELECT id FROM ticket WHERE key = ?)', [made.branch, '57']));
      expect(await messageOf(made.open())).toContain('is the branch of the developer\'s spec');
      expect(made.gitHub.pulls).toHaveLength(1);
    });
  });

  describe('the spec pull request once the code pull request exists', () => {
    test('is closed without a merge, with one comment linking the code pull request, and its branch stays', async () => {
      const made = await developerSpec(SPEC);
      const { number } = await made.open();
      expect(await closeSpec(made.options, SPEC)).toEqual({ result: 'closed' });
      const onSpec = made.gitHub.comments.filter(comment => comment.number === 57).map(({ body }) => body);
      expect(onSpec).toEqual([expect.stringContaining(`https://${REPO}/pull/${number}`)]);
      expect(made.pull).toMatchObject({ state: 'closed', merged: false });
      expect(made.gitHub.pulls.find(pull => pull.number === number)).toMatchObject({ state: 'open' });
      expect((await made.gitHub.git.text(['for-each-ref', '--format=%(refname)', 'refs/heads/ana/'])).trim()).toBe('refs/heads/ana/export-orders');
      expect(findSpec(made.options.store, SPEC)).toMatchObject({ closed: true });
      expect(await closeSpec(made.options, SPEC)).toEqual({ result: 'nothing' });
      expect(made.gitHub.comments.filter(comment => comment.number === 57)).toHaveLength(1);
    });

    test('from the terminal: nothing, and nothing is sent', async () => {
      const made = await developerSpec(TERMINAL);
      await made.open();
      made.gitHub.requests.length = 0;
      expect(await closeSpec(made.options, TERMINAL)).toEqual({ result: 'nothing' });
      expect(made.gitHub.requests).toEqual([]);
      expect(findSpec(made.options.store, TERMINAL)).toMatchObject({ closed: false });
    });
  });

  test('a notice of the factory before the code pull request goes on the spec pull request; from the terminal there is nowhere to post it', async () => {
    const made = await developerSpec(SPEC);
    expect(await postOnIssue(made.options, SPEC, 'The factory has a notice.', 'the notice')).toMatchObject({ id: expect.stringMatching(/^comment-/) });
    expect(made.gitHub.comments.map(({ number, body }) => [number, body])).toEqual([[57, 'The factory has a notice.']]);
    recordTicket(made.options.store, TERMINAL);
    expect(await messageOf(postOnIssue(made.options, TERMINAL, 'The factory has a notice.', 'the notice'))).toContain('is no issue on GitHub');
    expect(made.gitHub.comments).toHaveLength(1);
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

describe('a pull request handed to the factory', () => {
  const HEAD = 'deps/update-lodash';
  /** Ticket 12 is Dependabot's pull request 12 of the branch deps/update-lodash, recorded as the factory does at its decision. */
  async function pullRequest({ fork = false }: { fork?: boolean } = {}) {
    const made = await ticket({ branches: [HEAD], wanted: { branch: HEAD } });
    made.gitHub.act.pull({ head: HEAD, by: 'dependabot[bot]', number: 12 });
    made.at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: fork ? 'github.com/someone/webshop' : REPO, headBranch: HEAD, fork, base: 'main' }));
    return made;
  }
  const head = async (made: TicketAtGitHub) => (await made.at.git().text(['rev-parse', 'HEAD'])).trim();

  describe('the update step', () => {
    /** The branch with a commit of its own, and the base branch on GitHub with new commits. */
    async function behind(theirs: Record<string, string>, mine: Record<string, string> = { 'package.json': '{"lodash": "4.17.21"}\n' }) {
      const made = await pullRequest();
      made.write(mine);
      await commit(made, made.text('commit.md', 'Bump lodash'));
      await commitUpstream(made.at.upstream.dir, theirs);
      await made.publish();
      return made;
    }
    const update = (made: TicketAtGitHub, ifAsked = false) => updateWork(made.options, TICKET, { author: AUTHOR, ifAsked });
    const input = (made: TicketAtGitHub, name: string) => readFileSync(join(made.folder, '.wozka/in', name), 'utf8');
    const asked = (made: TicketAtGitHub, value: unknown) => made.text('update.json', JSON.stringify(value));

    test('behind its base without a conflict, and nothing asked: current, no merge commit, and the change is written', async () => {
      const made = await behind({ 'later.txt': 'later\n' });
      const before = await head(made);
      expect(await update(made)).toEqual({ result: 'current' });
      expect(await update(made, true)).toEqual({ result: 'current' });
      expect(await head(made)).toBe(before);
      expect(existsSync(join(made.folder, 'later.txt'))).toBe(false);
      expect(input(made, 'change.diff')).toContain('diff --git a/package.json b/package.json');
      expect(input(made, 'change.diff')).not.toContain('later.txt');
    });

    test('conflicts with its base: merged, the conflict left for the agent, and conflict', async () => {
      const made = await behind({ 'src/cart.ts': 'theirs\n' }, { 'src/cart.ts': 'mine\n' });
      expect(await update(made)).toEqual({ result: 'conflict', files: ['src/cart.ts'] });
      expect(JSON.parse(input(made, 'conflict.json'))).toEqual({ files: ['src/cart.ts'] });
      expect(readFileSync(join(made.folder, 'src/cart.ts'), 'utf8')).toContain('<<<<<<< ');
    });

    test("pr-fix's steps on a conflict: the fix resolves it, the commit after it is the merge, and update --if-asked then finds the base merged", async () => {
      const made = await behind({ 'src/cart.ts': 'theirs\n' }, { 'src/cart.ts': 'mine\n' });
      const before = await head(made);
      expect(await update(made)).toEqual({ result: 'conflict', files: ['src/cart.ts'] });
      // Left with its markers, the commit is refused: what failed every run before the fix agent resolved it.
      await expect(commit(made, made.text('commit.md', 'Fix the cart'))).rejects.toThrow('still hold conflict markers');
      made.write({ 'src/cart.ts': 'mine and theirs\n' });
      await commit(made, made.text('commit.md', 'Fix the cart'));
      const merged = await head(made);
      expect((await made.at.git().text(['rev-list', '--parents', '-n', '1', merged])).trim().split(' ')).toHaveLength(3);
      expect((await made.at.git().text(['rev-list', '--parents', '-n', '1', merged])).trim().split(' ')[1]).toBe(before);
      expect(await update(made, true)).toEqual({ result: 'current' });
    });

    test('the trial merge changes nothing in the worktree when there is no conflict', async () => {
      const made = await behind({ 'src/cart.ts': 'theirs\n' }, { 'README.md': 'mine\n' });
      expect(await update(made)).toEqual({ result: 'current' });
      expect(await made.at.git().text(['status', '--porcelain', '--', '.', ':!.wozka'])).toBe('');
      expect(readFileSync(join(made.folder, 'src/cart.ts'), 'utf8')).toBe('one\n');
    });

    test('asked for by the agent: the latest base branch is merged, and update.json is used once', async () => {
      const made = await behind({ 'later.txt': 'later\n' });
      asked(made, { why: 'The failing test was fixed on main.' });
      expect(await update(made, true)).toEqual({ result: 'updated' });
      expect((await made.log())[0]).toBe(`Merge branch 'main' into ${HEAD}`);
      expect(readFileSync(join(made.folder, 'later.txt'), 'utf8')).toBe('later\n');
      expect(existsSync(join(made.folder, '.wozka/out/update.json'))).toBe(false);
    });

    test('escape: update.json that names another branch or a commit merges only the base branch; control: without it, current', async () => {
      const made = await pullRequest();
      const upstream = made.at.upstream.dir;
      const other = await commitUpstream(upstream, { 'other.txt': 'not the base\n' }, { branch: 'other' });
      await made.publish('other');
      await commitUpstream(upstream, { 'later.txt': 'later\n' }, { branch: 'main' });
      await made.publish();
      expect(await update(made, true)).toEqual({ result: 'current' });
      expect(existsSync(join(made.folder, 'later.txt'))).toBe(false);
      asked(made, { why: 'Take the other one.', branch: 'other', base: 'other', commit: other });
      expect(await update(made, true)).toEqual({ result: 'updated' });
      expect(existsSync(join(made.folder, 'later.txt'))).toBe(true);
      expect(existsSync(join(made.folder, 'other.txt'))).toBe(false);
    });

    test('escape: a link in the place of update.json, or one not of the form, is refused and nothing is merged', async () => {
      const made = await behind({ 'later.txt': 'later\n' });
      const outside = join(tempDir(), 'update.json');
      writeFileSync(outside, JSON.stringify({ why: 'From outside.' }));
      mkdirSync(join(made.folder, '.wozka/out'), { recursive: true });
      symlinkSync(outside, join(made.folder, '.wozka/out/update.json'));
      expect(await messageOf(update(made, true))).toContain('is a link, or behind one');
      rmSync(join(made.folder, '.wozka/out/update.json'));
      for (const wrong of ['merge it', JSON.stringify({ branch: 'main' }), JSON.stringify({ why: 'x'.repeat(5_000) })]) {
        made.text('update.json', wrong);
        expect(await messageOf(update(made, true))).toContain('It has to be {"why": "..."}. Nothing was merged.');
      }
      expect(existsSync(join(made.folder, 'later.txt'))).toBe(false);
      expect(readFileSync(outside, 'utf8')).toBe(JSON.stringify({ why: 'From outside.' }));
    });

    test('refused while changes are not committed, as for any ticket', async () => {
      const made = await behind({ 'later.txt': 'later\n' });
      made.write({ 'open.txt': 'x' });
      expect(await messageOf(update(made))).toContain('?? open.txt');
    });

    test('--if-asked is for a pull request ticket only', async () => {
      const made = await ticket();
      made.text('update.json', JSON.stringify({ why: 'Please.' }));
      expect(await messageOf(updateWork(made.options, TICKET, { author: AUTHOR, ifAsked: true }))).toContain('is for a pull request handed to the factory');
    });
  });

  describe('the verdict step', () => {
    const verdict = (made: TicketAtGitHub, value: unknown) => postVerdict(made.options, TICKET, { text: made.text('verdict.json', JSON.stringify(value)) });

    test('posted: one comment on its pull request that starts with the line and names the commit, and no review', async () => {
      const made = await pullRequest();
      const commit = await head(made);
      expect(await verdict(made, { verdict: 'do-not-merge', tested: 'Ran bun test.', findings: 'The total of the cart is wrong.' })).toEqual({ id: 'comment-5001', verdict: 'do-not-merge', commit });
      expect(made.gitHub.comments).toHaveLength(1);
      const { number, body } = made.gitHub.comments[0]!;
      expect(number).toBe(12);
      expect(body).toStartWith(`🔴 **Do not merge**\n\nJudged at ${commit.slice(0, 12)}.\n`);
      expect(body).toContain('### What was tested\n\nRan bun test.');
      expect(body).toContain('### Findings\n\nThe total of the cart is wrong.');
      expect(made.gitHub.reviews).toEqual([]);
      expect(made.gitHub.requests.filter(request => request.includes('/reviews'))).toEqual([]);
      expect(existsSync(join(made.folder, '.wozka/out/verdict.json'))).toBe(false);
      expect(await messageOf(postVerdict(made.options, TICKET, { text: '.wozka/out/verdict.json' }))).toContain('is not there');
    });

    test('escape: a verdict that is not on the list, or one that asks for an approval, posts nothing and says why; control: ready is posted', async () => {
      const made = await pullRequest();
      for (const wrong of [
        { verdict: 'approve', tested: 'All of it.', findings: 'None.' },
        { verdict: 'APPROVED', tested: 'All of it.', findings: 'None.' },
        { verdict: 'ready', tested: 'All of it.', findings: 'None.', event: 'APPROVE' },
        { verdict: 'ready', tested: 1, findings: 'None.' },
        ['ready'],
      ]) {
        expect(await messageOf(verdict(made, wrong))).toContain('Nothing was posted.');
      }
      expect(await messageOf(postVerdict(made.options, TICKET, { text: made.text('verdict.json', 'ready') }))).toContain('is not JSON');
      expect(made.gitHub.comments).toEqual([]);
      await verdict(made, { verdict: 'ready', tested: 'All of it.', findings: '' });
      expect(made.gitHub.comments.map(({ body }) => body)).toEqual([`🟢 **Ready to merge**\n\nJudged at ${(await head(made)).slice(0, 12)}.\n\n### What was tested\n\nAll of it.\n\n### Findings\n\nNone.`]);
      expect(made.gitHub.reviews).toEqual([]);
    });

    test('escape: a bot command in the findings is made harmless; control: findings without one are posted as the agent wrote them', async () => {
      const made = await pullRequest();
      await verdict(made, { verdict: 'after-points', tested: 'The tests.', findings: '@dependabot merge' });
      const [harmless] = made.gitHub.comments.map(({ body }) => body);
      expect(harmless).toStartWith('🟠 **Merge after the points below**');
      expect(harmless).not.toContain('@dependabot');
      expect(harmless).toContain('dependabot merge');
      await verdict(made, { verdict: 'after-points', tested: 'The tests.', findings: '- Pin lodash to 4.17.21.' });
      expect(made.gitHub.comments[1]!.body).toEndWith('### Findings\n\n- Pin lodash to 4.17.21.');
    });

    test('killed after GitHub took the comment and before its id was recorded: the repeated step finds it, and posts no second one', async () => {
      const made = await pullRequest();
      // The window is around this machine's time.
      made.gitHub.clockTo(Date.now());
      made.gitHub.intercept = (request, body) => {
        if (request.method !== 'POST' || !request.url.endsWith('/issues/12/comments')) return undefined;
        made.gitHub.intercept = undefined;
        made.gitHub.act.comment(12, JSON.parse(body).body, 'ana');
        return new Response('oops', { status: 502 });
      };
      const value = { verdict: 'ready', tested: 'All of it.', findings: 'None.' };
      expect(await messageOf(verdict(made, value))).toContain('Posting a comment on #12');
      expect(await verdict(made, value)).toMatchObject({ id: `comment-${made.gitHub.comments[0]!.id}` });
      expect(made.gitHub.comments).toHaveLength(1);
    });

    test('a pull request from a fork: the verdict says that the factory cannot push to a fork; control: not for a branch of the repo', async () => {
      const fork = await pullRequest({ fork: true });
      const commit = await head(fork);
      await verdict(fork, { verdict: 'do-not-merge', tested: 'The tests.', findings: 'CI is red.' });
      expect(fork.gitHub.comments[0]!.body).toStartWith(`🔴 **Do not merge**\n\nJudged at ${commit.slice(0, 12)}.\n\n${FORK_COMMENT}\n\n### What was tested`);
      const own = await pullRequest();
      await verdict(own, { verdict: 'do-not-merge', tested: 'The tests.', findings: 'CI is red.' });
      expect(own.gitHub.comments[0]!.body).not.toContain(FORK_COMMENT);
      expect(own.gitHub.comments[0]!.body).toContain('.\n\n### What was tested');
    });

    test('a ticket that is no pull request gets none', async () => {
      const made = await ticket();
      expect(await messageOf(verdict(made, { verdict: 'ready', tested: '', findings: '' }))).toContain('is no pull request handed to the factory');
      expect(made.gitHub.comments).toEqual([]);
    });
  });

  test('comments of a pull request ticket go on its pull request: the fix comment and the notice of a failed run', async () => {
    const made = await pullRequest({ fork: true });
    made.gitHub.requests.length = 0;
    expect(await postComment(made.options, TICKET, { text: made.text('comment.md', 'Fixed the test.'), on: 'pull request' })).toEqual({ id: 'comment-5001' });
    // Its own number, not a pull request found by its branch.
    expect(made.gitHub.requests.some(request => request.includes('/pulls?') || request.endsWith('/pulls'))).toBe(false);
    moveTicket(made.at.store, TICKET, 'triage', 'build');
    const id = made.at.store.transaction(db => recordRunIn(db, TICKET, null, 'pr-fix'));
    endRun(made.at.store, id, 'failed');
    expect(await tellWorkFailed(made.options, latestRun(made.at.store, TICKET)!)).toBeUndefined();
    expect(made.gitHub.comments.map(({ number, body }) => [number, body])).toEqual([[12, 'Fixed the test.'], [12, WORK_FAILED_COMMENT]]);
  });

  test('escape: a push for a fork\'s pull request is refused before it connects; control: one of the repo\'s own branch is pushed', async () => {
    const fork = await pullRequest({ fork: true });
    fork.write({ 'a.txt': 'a' });
    await commit(fork, fork.text('commit.md', 'Fix'));
    fork.gitHub.requests.length = 0;
    expect(await messageOf(pushWork(fork.options, TICKET))).toContain('the factory cannot push to a fork. Nothing was pushed.');
    expect(fork.gitHub.requests).toEqual([]);
    const own = await pullRequest();
    own.write({ 'a.txt': 'a' });
    await commit(own, own.text('commit.md', 'Fix'));
    expect(await pushWork(own.options, TICKET)).toMatchObject({ result: 'pushed' });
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

  test('the check whether OpenSpec is set up prints a word, and a commit takes a fixed message', async () => {
    const made = await ticket();
    expect(await run(made, ['openspec-check'])).toMatchObject({ code: 0, stdout: 'missing\n' });
    made.write({ 'openspec/config.yaml': 'schema: spec-driven\n' });
    expect(await run(made, ['openspec-check'])).toMatchObject({ code: 0, stdout: 'set-up\n' });
    expect(await run(made, ['commit', '--message', "Set up OpenSpec for the factory's stories"])).toMatchObject({ code: 0 });
    expect(await made.at.git().text(['log', '-1', '--format=%s'])).toBe("Set up OpenSpec for the factory's stories\n");
  });

  test('the steps of a story: push and pull request for the spec, and the close of the spec pull request', async () => {
    const made = await ticket();
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    made.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
    const step = async (...args: string[]) => {
      const { code, stdout, stderr } = await run(made, args);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      return JSON.parse(stdout);
    };
    await step('commit', '--text', made.text('commit.md', 'Propose'));
    expect(await step('push', '--spec')).toMatchObject({ result: 'pushed', change: 'add-order-export' });
    expect(await step('pull-request', '--spec', '--then', 'story-build', '--text', made.text('s.md', 'Export orders'))).toMatchObject({ number: 101, created: true });
    expect(made.gitHub.pulls[0]).toMatchObject({ head: `${made.branch}-spec`, draft: true });
    expect(findSpec(made.options.store, TICKET)).toMatchObject({ thenWorkflow: 'story-build' });
    expect(await step('reply', '--spec', '--text', made.text('replies.json', '{"replies": [], "answer": "Changed."}'))).toMatchObject({ posted: ['comment-5001'] });
    expect(made.gitHub.comments).toMatchObject([{ number: 101, body: 'Changed.' }]);
    expect(await run(made, ['close-spec'])).toMatchObject({ code: 1, stderr: expect.stringContaining('has no code pull request recorded') });
  });

  test('the steps of a pull request handed to the factory: update --if-asked, verdict, and status --to review', async () => {
    const made = await ticket({ branches: ['deps/update-lodash'], wanted: { branch: 'deps/update-lodash' } });
    made.gitHub.act.pull({ head: 'deps/update-lodash', by: 'dependabot[bot]', number: 12 });
    made.at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: 'deps/update-lodash', fork: false, base: 'main' }));
    moveTicket(made.options.store, TICKET, 'triage', 'spec');
    const step = async (...args: string[]) => {
      const { code, stdout, stderr } = await run(made, args);
      expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
      return JSON.parse(stdout);
    };
    await commitUpstream(made.at.upstream.dir, { 'later.txt': 'later\n' });
    await made.publish();
    expect(await step('status', '--to', 'started')).toMatchObject({ nothing: 'no-project' });
    expect(await step('update', '--if-asked')).toEqual({ result: 'current' });
    made.text('update.json', '{"why": "The base fixed it."}');
    expect(await step('update', '--if-asked')).toEqual({ result: 'updated' });
    const commit = (await made.at.git().text(['rev-parse', 'HEAD'])).trim();
    expect(await step('verdict', '--text', made.text('verdict.json', '{"verdict": "ready", "tested": "All.", "findings": ""}'))).toEqual({ id: 'comment-5001', verdict: 'ready', commit });
    expect(await step('status', '--to', 'review')).toMatchObject({ nothing: 'no-project' });
    expect(findTicket(made.options.store, TICKET)?.stage).toBe('review');
    expect(await run(made, ['verdict', '--text', made.text('verdict.json', '{"verdict": "approve", "tested": "", "findings": ""}')])).toMatchObject({ code: 1, stderr: expect.stringContaining('not on the list') });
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
    for (const args of [[], ['merge'], ['constructor'], ['commit'], ['push', '--text', 'x'], ['commit', '--draft', '--text', 'x'], ['comment', '--text', 'x', '34'], ['comment', '--issue', '34'], ['pull-request', '--pull-request', '--text', 'x'], ['reply'], ['reply', '--pull-request', '--text', 'x'], ['commit', '--text', 'x', '--message', 'y'], ['push', '--message', 'y'], ['openspec-check', '--text', 'x'],
      ['pull-request', '--spec', '--text', 'x'], ['pull-request', '--then', 'story-build', '--text', 'x'], ['pull-request', '--spec', '--then', 'story-build', '--draft', '--text', 'x'],
      ['close-spec', '--text', 'x'], ['push', '--then', 'x'], ['comment', '--spec', '--text', 'x'], ['verdict'], ['verdict', '--if-asked', '--text', 'x'], ['commit', '--if-asked', '--text', 'x']]) {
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
