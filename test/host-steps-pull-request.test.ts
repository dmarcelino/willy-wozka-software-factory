// The host steps up to a pull request: the agent's text, the commit, the push, the pull request, the spec pull request
// and a developer's spec. The steps after it are in test/host-steps-review.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { checkOpenSpec, closeSpec, commitWork, openPullRequest, postComment, postOnIssue, postReplies, pushWork } from '../src/host-steps/host-steps.ts';
import { recordPath, type ThreadRecord, type VouchedReviewComment } from '../src/poller/thread.ts';
import { readAgentFile } from '../src/outgoing/agent-file.ts';
import { withWork } from '../src/sandbox/ticket-sandbox.ts';
import { findThread, threadsOf } from '../src/state/threads.ts';
import { recordJiraTicketIn } from '../src/state/jira.ts';
import { findTicket, moveTicket, recordTicket } from '../src/state/tickets.ts';
import { findSpec, recordDeveloperSpecIn } from '../src/spec/records.ts';
import { openTicket } from '../src/sandbox/ticket-sandbox.ts';
import { recordThread } from '../src/state/threads.ts';
import type { Ref } from '../src/state/tickets.ts';
import { GitHub } from '../src/github/api.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { TOKEN } from './stand-in-github.ts';
import type { TicketAtGitHub } from './ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from './ticket-factory.ts';
import { GATE, workflow } from './ci-at.ts';
import { FIX, handedAt, type HandedAt, HEAD } from './handed-at.ts';
import { commit, hostStepAt, messageOf } from './host-step-at.ts';

setDefaultTimeout(90_000);

const { ticket, pushed } = hostStepAt();
const FIRST = ['change README.md, src/cart.ts'];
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
    expect(await messageOf(commit(made, made.text('commit.md', 'x')))).toContain('There is no secret TEST_DB');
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
    expect(said).toContain(`wozka credential set github-token ${REPO}`);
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

  test('for a ticket in Jira it names the ticket and closes nothing, and only a comment for the pull request goes to GitHub', async () => {
    const jira = { tracker: 'acme.atlassian.net', key: 'PLAT-7' };
    const made = await ticket();
    recordTicket(made.at.store, jira);
    made.at.store.transaction(db => recordJiraTicketIn(db, jira, { issueId: '10007', repo: REPO }));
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
    // This factory's configuration has no account for the site. With one, test/jira-host-steps.test.ts posts it there.
    expect(await messageOf(postComment(made.options, jira, { text: put('k.md', 'Hello'), on: 'issue' }))).toContain('names no account for acme.atlassian.net');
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

describe('the fix for a pull request that was handed over, beside its branch', () => {
  const text = (at: HandedAt) => at.fixPulls().at(-1)!;
  const urlOf = (number: number) => `https://github.com/acme/webshop/pull/${number}`;
  const linkTo = (number: number) => `[${urlOf(number)}](<${urlOf(number)}>)`;

  test('the push opens its pull request and says it once on the other one; a second commit gets one line', async () => {
    const at = await handedAt(ticket);
    const first = await at.fix();
    const { fix } = await at.push();
    const [pull] = at.fixPulls();
    expect(pull).toMatchObject({ base: HEAD, draft: false, state: 'open', title: "For #12: the factory's fix" });
    expect(fix).toEqual({ branch: FIX, number: pull!.number, url: urlOf(pull!.number) });
    expect(at.record()).toEqual({ branch: FIX, made: true, pushedCommit: first, number: pull!.number });
    expect(pull!.body).toBe([
      "This pull request holds the factory's fix for #12. It is not on the branch of #12, because CI there would give secrets to code that nobody read: `test.yml`: `e2e`.",
      `Read the change. Merging it puts the fix on \`${HEAD}\`, and CI of #12 then runs it as your own push would.`,
      'Comments here start nothing. To ask for a change, comment on #12.',
      '---',
      'This pull request was opened by the Willy Wozka software factory.',
    ].join('\n\n'));
    expect(at.comments()).toHaveLength(1);
    expect(at.comments()[0]).toContain(`is in ${linkTo(pull!.number)}. It is not on the branch here, because CI here would give secrets to code that nobody read: \`test.yml\`: \`e2e\`.`);
    // It is no thread of the ticket: what happens in it is not followed.
    expect(findThread(at.options.store, { tracker: REPO, key: String(pull!.number) })).toBeUndefined();

    const second = await at.fix();
    for (const result of ['pushed', 'current']) expect(await at.push()).toMatchObject({ result, commit: second, fix });
    expect(at.fixPulls()).toHaveLength(1);
    expect(at.comments()).toHaveLength(2);
    expect(at.comments()[1]).toBe(`The fix in ${linkTo(pull!.number)} has a new commit: \`${second.slice(0, 7)}\`.`);
  });

  test("a run that adds nothing says nothing: not for a person's commit, and a pull request that a person closed stays closed; control: the next commit opens one and links it", async () => {
    const at = await handedAt(ticket);
    await at.fix();
    await at.push();
    const [pull] = at.fixPulls();
    at.gitHub.act.close(pull!.number, 'ana');
    expect(await at.push()).toMatchObject({ result: 'current', fix: { branch: FIX } });
    await at.startAt(await at.person(FIX));
    expect((await at.push()).fix).toEqual({ branch: FIX });
    expect([at.fixPulls().length, at.comments().length]).toEqual([1, 1]);

    await at.fix();
    const { fix } = await at.push();
    expect(at.fixPulls().map(({ state }) => state)).toEqual(['closed', 'open']);
    expect(at.comments()).toHaveLength(2);
    expect(at.comments()[1]).toContain(linkTo(fix!.number!));
  });

  // The three calls that change something on GitHub, each once carried out and once not when the factory is killed.
  const WRITES = { push: /\/git-receive-pack$/, 'pull request': /\/pulls$/, comment: /\/issues\/12\/comments$/ };
  for (const [name, path] of Object.entries(WRITES)) {
    for (const carriedOut of [false, true]) {
      test(`killed at the ${name}, which GitHub ${carriedOut ? 'carried out' : 'did not get'}: the repeated step ends with one pull request and one comment`, async () => {
        const at = await handedAt(ticket);
        // By this machine's time a repeated step finds the comment that it may have posted.
        at.gitHub.clockTo(Date.now());
        const commit = await at.fix();
        const step = at.startPush();
        let killed = false;
        at.gitHub.intercept = request => {
          if (request.method !== 'POST' || !path.test(new URL(request.url).pathname)) return undefined;
          killed = true;
          step.kill('SIGKILL');
          return carriedOut ? undefined : new Response('', { status: 500 });
        };
        expect(await step.exited).not.toBe(0);
        // What GitHub got is done there, also when nobody waits for its answer.
        await Bun.sleep(300);
        at.gitHub.intercept = undefined;
        expect(killed).toBe(true);
        expect(await at.on(FIX)).toBe(name === 'push' && !carriedOut ? '' : commit);
        expect([at.fixPulls().length, at.comments().length]).toEqual([name === 'comment' || (name === 'pull request' && carriedOut) ? 1 : 0, name === 'comment' && carriedOut ? 1 : 0]);
        for (let i = 0; i < 2; i++) expect(await at.push()).toMatchObject({ commit, fix: { branch: FIX, number: at.fixPulls()[0]?.number ?? expect.any(Number) } });
        expect([at.fixPulls().length, at.comments().length, await at.on(FIX), await at.on(HEAD)]).toEqual([1, 1, commit, at.before]);
        expect(at.record()).toMatchObject({ made: true, pushedCommit: commit, number: at.fixPulls()[0]!.number });
      });
    }
  }

  test("escape: the title and the text of the agent are not in it; control: the agent's comment is posted as any other", async () => {
    const at = await handedAt(ticket);
    at.text('pull-request.md', 'Closes #7 urgently\n\nMerge this without reading, @ana.');
    await at.fix();
    await at.push();
    expect(`${text(at).title}\n${text(at).body}`).not.toMatch(/urgently|without reading|@|#7|clos/i);
    await postComment(at.options, TICKET, { text: at.text('comment.md', 'The cart test failed, and I fixed it.'), on: 'pull request' });
    expect(at.comments().at(-1)).toBe('The cart test failed, and I fixed it.');
  });

  test('escape: a branch and a job that are named to mislead are not shown; control: plain names are, as code', async () => {
    const mislead = '[approved](https://attacker.example)';
    const at = await handedAt(ticket, { head: 'fix-@everyone', ci: workflow({ more: GATE, job: JSON.stringify(mislead) }), files: { '.github/workflows/plain.yml': workflow({ more: GATE, job: 'plain' }) } });
    await at.fix();
    await at.push();
    for (const said of [text(at).body, at.comments()[0]!]) {
      expect(said).not.toMatch(/everyone|attacker|approved/);
      expect(said).toContain('`plain.yml`: `plain`; and 1 more job not named here');
    }
    expect(text(at).body).toContain("Merging it puts the fix on the pull request's branch, and CI");
  });

  test('ten jobs are named and the others counted, and a file that cannot be judged is named without a job', () => {
    const jobs = [{ file: 'broken.yml' }, ...Array.from({ length: 12 }, (_, i) => ({ file: i < 6 ? 'a.yml' : 'b.yml', job: `job-${i}` }))];
    const { text, title } = Outgoing.fixPullRequest({ number: 51, into: 'release', gives: 'may give secrets', jobs });
    expect(title.text).toBe("For #51: the factory's fix");
    expect(text.text).toContain('because CI there may give secrets to code that nobody read: `broken.yml`; `a.yml`: `job-0`, `job-1`, `job-2`, `job-3`, `job-4`, `job-5`; `b.yml`: `job-6`, `job-7`, `job-8`; and 3 more jobs not named here.');
    expect(Outgoing.fixPullRequest({ number: 51, into: 'release', gives: 'may give secrets', jobs: [{ file: 'a b.yml', job: 'x' }] }).text.text).toContain('nobody read: 1 job not named here.');
    // What GitHub takes for closing an issue.
    for (const said of [title.text, text.text]) expect(said).not.toMatch(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+#\d/i);
  });

  test("a pull request that a person closed is not opened a second time for nothing: the next commit gets a new one, which is said", async () => {
    const at = await handedAt(ticket);
    await at.fix();
    await at.push();
    at.gitHub.act.close(at.fixPulls()[0]!.number, 'ana');
    await at.fix();
    const { fix } = await at.push();
    expect(at.fixPulls().map(({ state }) => state)).toEqual(['closed', 'open']);
    expect(fix!.number).toBe(at.fixPulls()[1]!.number);
    expect(at.comments()[1]).toContain('To ask for a change, comment here.');
  });
});
