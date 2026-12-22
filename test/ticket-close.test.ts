// The close stage (spec ticket-close) against the stand-ins for GitHub, Archon and sbx: the end of a ticket on a merge
// or a close of its issue, and the start over of one whose pull request was closed without a merge. The dispatcher's
// part is in test/dispatch-review-and-stories.test.ts. Escape tests are marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLOSING_COMMENT, type CloseOptions, closeTicket, SPEC_ENDED_COMMENT, startOver } from '../src/close/close.ts';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { closeSpec, commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { findSpec } from '../src/spec/records.ts';
import { takeSpecCommits } from '../src/spec/take.ts';
import { inSpecApproval } from './spec-at.ts';
import { readRecord, recordPath } from '../src/poller/thread.ts';
import { endTicket, openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { engineAt } from './engine-at.ts';
import { pullAt } from './pull-at.ts';
import { until } from './triage-at.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { OTHER, REPO, TICKET, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

/**
 * Ticket 12 in `review`: issue 12 on GitHub, its branch pushed, pull request 101 open, a run of the engine in its
 * worktree (so Archon has a project folder of it), and a vouched record.
 */
async function reviewed() {
  const at = await engineAt();
  const { gitHub, store, options } = at;
  gitHub.act.issue({ title: 'Cart', by: 'bob', number: 12 });
  moveTicket(store, TICKET, 'triage', 'build');
  at.write({ 'src/cart.ts': 'two\n' });
  await commitWork(options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Fix the cart') });
  expect(await pushWork(options, TICKET)).toMatchObject({ result: 'pushed' });
  const pull = await openPullRequest(options, TICKET, { text: at.text('pull-request.md', 'Fix the cart') });
  expect(findTicket(store, TICKET)?.stage).toBe('review');
  expect(await at.start(at.event())).toMatchObject({ started: true });
  writeFiles(join(recordPath(options, TICKET), '..'), { 'thread.json': JSON.stringify({ version: 1, ticket: TICKET, title: 'Cart', text: '', comments: [], heldBack: [] }) });
  const said: string[] = [];
  const close: CloseOptions = { ...options, engine: at.engine, say: line => said.push(line) };
  let n = 0;
  /** An event of the ticket as the poller records it. */
  const happens = (kind: 'merged' | 'closed' | 'ticket-closed' | 'review' | 'comment', thread = String(pull.number)) => {
    const key = `${kind}-${9100 + ++n}`;
    const via = ({ merged: 'merge', closed: 'close', 'ticket-closed': 'close', review: 'review', comment: 'comment' } as const)[kind];
    recordEvent(store, { tracker: REPO, key, ticket: TICKET, thread, kind, actor: gitHub.people.get('ana')!.id, happenedAt: gitHub.now(), via, ...((kind === 'review' || kind === 'comment') && { comment: key }), ...(kind === 'review' && { commit: 'c'.repeat(40) }) });
    return eventsOf(store, TICKET).find(event => event.key === key)!;
  };
  const projects = () => ['_local', '_folder'].flatMap(kind => (existsSync(join(at.archon.home, 'workspaces', kind)) ? readdirSync(join(at.archon.home, 'workspaces', kind)).map(name => `${kind}/${name}`) : []));
  const onGitHub = async (branch: string) => (await gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0;
  return { ...at, pull: pull.number, close, said, happens, projects, onGitHub, branch: at.branch, worktree: realpathSync(at.folder) };
}
const refusal = (call: Promise<unknown>): Promise<Error> => call.then(() => { throw new Error('It was not refused'); }, (error: Error) => error);

describe('a merge or a close of the issue ends the ticket', () => {
  test('merged: the branch is deleted on GitHub, the sandbox, worktree, local branch and Archon\'s folder are gone, and the ticket ended', async () => {
    const at = await reviewed();
    expect(at.projects()).toEqual(['_local/12']);
    at.gitHub.act.merge(at.pull, 'ana');
    const merged = at.happens('merged');
    const result = await closeTicket(at.close, TICKET, [merged]);
    expect(result).toEqual({ result: 'ended', branch: 'deleted', closedPullRequests: [] });
    expect(await at.onGitHub(at.branch)).toBe(false);
    expect(await at.onGitHub('main')).toBe(true);
    expect(existsSync(at.worktree)).toBe(false);
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
    expect(await at.at.driver.list()).toEqual([]);
    expect(at.projects()).toEqual([]);
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
    expect(at.said).toEqual([`Ticket 12 of ${REPO}: the branch ${at.branch} was deleted on GitHub.`]);
  });

  test('kept: the runs and events in the state store, and the vouched record in the ticket\'s folder', async () => {
    const at = await reviewed();
    await closeTicket(at.close, TICKET, [at.happens('merged')]);
    expect(at.engine.status(TICKET)).toMatchObject({ workflow: 'build' });
    expect(eventsOf(at.store, TICKET).length).toBeGreaterThan(0);
    expect(readRecord(at.options, TICKET)).toMatchObject({ title: 'Cart' });
  });

  test('the issue closes with the merge: the ticket ends once, and both events are done', async () => {
    const at = await reviewed();
    at.gitHub.act.merge(at.pull, 'ana');
    const events = [at.happens('merged'), at.happens('ticket-closed', '12')];
    expect((await closeTicket(at.close, TICKET, events)).closedPullRequests).toEqual([]);
    expect(eventsOf(at.store, TICKET).filter(({ state }) => state === 'new')).toEqual([]);
    // Again: nothing to do.
    expect(await closeTicket(at.close, TICKET, events)).toMatchObject({ result: 'nothing' });
  });

  test('deleted by GitHub already: the ticket ends, and it is said that the branch was gone', async () => {
    const at = await reviewed();
    at.gitHub.deleteMerged = true;
    at.gitHub.act.merge(at.pull, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('merged')])).toMatchObject({ result: 'ended', branch: 'gone' });
    expect(at.said).toEqual([`Ticket 12 of ${REPO}: the branch ${at.branch} was gone from GitHub already.`]);
  });

  test('protected: the ticket ends, and it is said that the branch stays and why', async () => {
    const at = await reviewed();
    at.gitHub.protectedBranches.add(at.branch);
    at.gitHub.act.merge(at.pull, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('merged')])).toMatchObject({ result: 'ended', branch: 'stays' });
    expect(await at.onGitHub(at.branch)).toBe(true);
    expect(at.said[0]).toContain(`the branch ${at.branch} stays on GitHub. GitHub answered 422`);
    expect(at.said[0]).toContain('protected');
  });

  test('escape: a branch the factory did not create is not deleted; control: one it made from the base branch is', async () => {
    const at = await reviewed();
    // As for a worktree that started from an existing branch: test/worktree.test.ts shows the record.
    at.store.transaction(db => db.run('UPDATE worktree SET own_branch = 0'));
    at.gitHub.act.merge(at.pull, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('merged')])).toMatchObject({ result: 'ended', branch: 'kept' });
    expect(await at.onGitHub(at.branch)).toBe(true);
    expect(at.said).toEqual([`Ticket 12 of ${REPO}: the branch ${at.branch} was not made by the factory, so it stays on GitHub.`]);
    const control = await reviewed();
    control.gitHub.act.merge(control.pull, 'ana');
    expect(await closeTicket(control.close, TICKET, [control.happens('merged')])).toMatchObject({ branch: 'deleted' });
  });
});

describe('the issue closed with an open pull request', () => {
  test('abandoned: the pull request gets the comment once, and is closed without a merge', async () => {
    const at = await reviewed();
    at.gitHub.act.close(12, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('ticket-closed', '12')])).toMatchObject({ result: 'ended', closedPullRequests: [at.pull] });
    expect(at.gitHub.comments).toMatchObject([{ number: at.pull, body: CLOSING_COMMENT }]);
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'closed' });
    expect(at.gitHub.pulls[0]!.merged).not.toBe(true);
  });

  test('a paused ticket: the pull request gets the comment, which does not count, and is closed', async () => {
    const at = await reviewed();
    for (let i = 0; i < 11; i++) {
      try {
        count(at.store, TICKET, 'comment', DEFAULT_LIMITS);
      } catch {}
    }
    expect(pauseOf(at.store, TICKET)).toBeDefined();
    const counted = () => at.store.transaction(db => db.query("SELECT count(*) AS n FROM activity WHERE kind = 'comment'").get() as { n: number }).n;
    const before = counted();
    at.gitHub.act.close(12, 'ana');
    await closeTicket(at.close, TICKET, [at.happens('ticket-closed', '12')]);
    expect(at.gitHub.comments.map(({ body }) => body)).toEqual([CLOSING_COMMENT]);
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'closed' });
    expect(counted()).toBe(before);
  });

  test('killed after the comment and before the pull request was closed: no second comment', async () => {
    const at = await reviewed();
    at.gitHub.act.close(12, 'ana');
    const closed = at.happens('ticket-closed', '12');
    at.gitHub.intercept = request => (request.method === 'PATCH' ? new Response('oops', { status: 502 }) : undefined);
    await refusal(closeTicket(at.close, TICKET, [closed]));
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    at.gitHub.intercept = undefined;
    await closeTicket(at.close, TICKET, [closed]);
    expect(at.gitHub.comments).toHaveLength(1);
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'closed' });
  });
});

describe('a pull request closed without a merge starts the ticket over', () => {
  test('the issue gets the comment with the link, the branch is deleted, the sandbox and worktree removed, and the ticket is in questions', async () => {
    const at = await reviewed();
    const review = at.happens('review');
    at.gitHub.act.close(at.pull, 'bob');
    const closed = at.happens('closed');
    const later = at.happens('comment', '12');
    expect(await startOver(at.close, TICKET, closed)).toEqual({ result: 'over', branch: 'deleted', closedPullRequests: [] });
    // The link as the rules for outgoing text write every link.
    const link = `https://${REPO}/pull/${at.pull}`;
    expect(at.gitHub.comments.map(({ number }) => number)).toEqual([12]);
    expect(at.gitHub.comments[0]!.body).toContain(`Pull request [${link}](<${link}>) was closed without a merge`);
    expect(at.gitHub.comments[0]!.body).toContain('Comment here to ask the factory for a change');
    expect(await at.onGitHub(at.branch)).toBe(false);
    expect(existsSync(at.worktree)).toBe(false);
    expect(at.projects()).toEqual([]);
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
    const state = (id: number) => eventsOf(at.store, TICKET).find(event => event.id === id)!.state;
    // The waiting review is done; the comment after the close stays new, for triage.
    expect([state(review.id), state(closed.id), state(later.id)]).toEqual(['done', 'done', 'new']);
  });

  test('a branch GitHub keeps: the comment says it stays, and the ticket starts over', async () => {
    const at = await reviewed();
    at.gitHub.protectedBranches.add(at.branch);
    at.gitHub.act.close(at.pull, 'bob');
    expect(await startOver(at.close, TICKET, at.happens('closed'))).toMatchObject({ result: 'over', branch: 'stays' });
    expect(at.gitHub.comments[0]!.body).toContain('so its worktree and sandbox were removed. Its branch stays on GitHub.');
    expect(at.gitHub.comments[0]!.body).not.toContain('its branch, worktree');
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
  });

  test('a token GitHub does not take when the comment is posted: nothing is claimed, and the next try posts it', async () => {
    const at = await reviewed();
    at.gitHub.act.close(at.pull, 'bob');
    const closed = at.happens('closed');
    at.gitHub.intercept = request => (request.method === 'POST' && request.url.endsWith('/issues/12/comments') ? Response.json({ message: 'Bad credentials' }, { status: 401 }) : undefined);
    await refusal(startOver(at.close, TICKET, closed));
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    expect(at.gitHub.comments).toEqual([]);
    at.gitHub.intercept = undefined;
    await startOver(at.close, TICKET, closed);
    expect(at.gitHub.comments.map(({ number }) => number)).toEqual([12]);
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
  });

  test('control: a comment GitHub refuses for the issue itself, such as a locked one, is said, and the close goes on', async () => {
    const at = await reviewed();
    at.gitHub.act.close(at.pull, 'bob');
    at.gitHub.intercept = request => (request.method === 'POST' && request.url.endsWith('/issues/12/comments') ? Response.json({ message: 'Issue is locked' }, { status: 403 }) : undefined);
    await startOver(at.close, TICKET, at.happens('closed'));
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
    expect(at.said.some(line => line.includes('403'))).toBe(true);
  });

  test('a repeat after a kill while the comment was posted posts no second one', async () => {
    const at = await reviewed();
    at.gitHub.act.close(at.pull, 'bob');
    const closed = at.happens('closed');
    // The window around a repeated comment is by this machine's time.
    at.gitHub.clockTo(Date.now());
    at.gitHub.intercept = async (request, body) => {
      if (request.method !== 'POST' || !request.url.endsWith('/issues/12/comments')) return undefined;
      at.gitHub.intercept = undefined;
      at.gitHub.act.comment(12, JSON.parse(body).body, 'ana');
      return new Response('oops', { status: 502 });
    };
    await refusal(startOver(at.close, TICKET, closed));
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    await startOver(at.close, TICKET, closed);
    expect(at.gitHub.comments).toHaveLength(1);
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
    // And once started over, again changes nothing.
    expect(await startOver(at.close, TICKET, closed)).toMatchObject({ result: 'nothing' });
    expect(at.gitHub.comments).toHaveLength(1);
  });
});

describe('the end can be repeated', () => {
  test('killed after the worktree was removed: the next pass ends the ticket, and no error is said for it', async () => {
    const at = await reviewed();
    at.gitHub.act.merge(at.pull, 'ana');
    const merged = at.happens('merged');
    await at.engine.forget([at.worktree]);
    await endTicket(at.options, TICKET);
    expect(await closeTicket(at.close, TICKET, [merged])).toMatchObject({ result: 'ended', branch: 'none' });
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
  });

  test('killed after the branch was deleted on GitHub: the next pass says it was gone, and ends the ticket', async () => {
    const at = await reviewed();
    at.gitHub.act.merge(at.pull, 'ana');
    await at.gitHub.git.text(['update-ref', '-d', `refs/heads/${at.branch}`]);
    expect(await closeTicket(at.close, TICKET, [at.happens('merged')])).toMatchObject({ result: 'ended', branch: 'gone' });
    expect(existsSync(at.worktree)).toBe(false);
  });

  test('a triage sandbox of the ticket is removed too, with its copy', async () => {
    const at = await reviewed();
    const triage = await openTriage(at.options, TICKET, { repo: REPO });
    expect(existsSync(triage.folder)).toBe(true);
    at.gitHub.act.merge(at.pull, 'ana');
    await closeTicket(at.close, TICKET, [at.happens('merged')]);
    expect(existsSync(triage.folder)).toBe(false);
    expect(await at.at.driver.list()).toEqual([]);
  });

  test('GitHub does not answer the deletion of the branch: the ticket stays, and the next try ends it', async () => {
    const at = await reviewed();
    at.gitHub.act.merge(at.pull, 'ana');
    const merged = at.happens('merged');
    at.gitHub.intercept = request => (request.method === 'DELETE' ? new Response('oops', { status: 502 }) : undefined);
    await refusal(closeTicket(at.close, TICKET, [merged]));
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    expect(existsSync(at.worktree)).toBe(true);
    at.gitHub.intercept = undefined;
    expect(await closeTicket(at.close, TICKET, [merged])).toMatchObject({ result: 'ended', branch: 'deleted' });
  });
});

describe('Archon\'s folders are removed without following a link', () => {
  /** A folder of the developer's with a file in it. */
  const developers = () => {
    const folder = join(tempDir(), 'notes');
    mkdirSync(folder);
    writeFileSync(join(folder, 'plan.md'), 'mine');
    return folder;
  };

  test('escape: a link in the place of the project folder is removed, and the developer\'s folder is unchanged', async () => {
    const at = await reviewed();
    const project = join(at.archon.home, 'workspaces', '_local', '12');
    rmSync(project, { recursive: true });
    const mine = developers();
    symlinkSync(mine, project);
    expect(await at.engine.forget([at.worktree])).toEqual([project]);
    expect(lstatSync(project, { throwIfNoEntry: false })).toBeUndefined();
    expect(readdirSync(mine)).toEqual(['plan.md']);
  });

  test('control: a removal that follows links empties the developer\'s folder', async () => {
    const at = await reviewed();
    const project = join(at.archon.home, 'workspaces', '_local', '12');
    rmSync(project, { recursive: true });
    const mine = developers();
    symlinkSync(mine, project);
    rmSync(realpathSync(project), { recursive: true });
    expect(existsSync(mine)).toBe(false);
  });

  test('the link inside a project folder is removed as a link, and the worktree it leads to is not touched', async () => {
    const at = await reviewed();
    const source = join(at.archon.home, 'workspaces', '_local', '12', 'source');
    expect(readlinkSync(source)).toBe(at.worktree);
    await at.engine.forget([at.worktree]);
    expect(existsSync(join(at.worktree, 'src', 'cart.ts'))).toBe(true);
  });

  test('another ticket\'s folder, and a folder of another kind in the list, are left alone', async () => {
    const at = await reviewed();
    const other = await at.open(OTHER);
    expect(await at.start(at.event(OTHER), 'build', OTHER)).toMatchObject({ started: true });
    const otherFolder = realpathSync(other.folder);
    expect(at.projects()).toEqual(['_local/12', '_local/13']);
    at.gitHub.act.merge(at.pull, 'ana');
    await closeTicket(at.close, TICKET, [at.happens('merged')]);
    expect(at.projects()).toEqual(['_local/13']);
    expect(existsSync(join(at.archon.home, 'workspaces', '_local', '13', 'source'))).toBe(true);
    expect(existsSync(otherFolder)).toBe(true);
  });
});

/**
 * Ticket 12 of a story: its spec pushed and its spec pull request open, in `spec-approval`. With `built`, its code
 * pushed and its code pull request open, in `review`. With `theirs`, GitHub had the spec branch with a commit of
 * someone else's before the factory's first push, which was refused: the ticket stays in `spec`.
 */
async function story({ built = false, theirs = false }: { built?: boolean; theirs?: boolean } = {}) {
  const at = await engineAt();
  const { gitHub, store, options } = at;
  gitHub.act.issue({ title: 'Export orders', by: 'bob', number: 12 });
  moveTicket(store, TICKET, 'triage', 'spec');
  at.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n' });
  await commitWork(options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Propose the export of orders') });
  const specBranch = `${at.branch}-spec`;
  if (theirs) {
    const foreign = (await gitHub.git.text(['commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Theirs'])).trim();
    await gitHub.git.text(['update-ref', `refs/heads/${specBranch}`, foreign]);
  }
  expect(await pushWork(options, TICKET, { spec: true })).toMatchObject({ result: theirs ? 'moved' : 'pushed' });
  const spec = theirs ? 0 : (await openPullRequest(options, TICKET, { text: at.text('spec-pull-request.md', 'Export orders'), spec: true, then: 'story-build' })).number;
  let code = 0;
  if (built) {
    moveTicket(store, TICKET, 'spec-approval', 'build');
    at.write({ 'src/export.ts': 'export {}\n' });
    await commitWork(options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Export the orders') });
    await pushWork(options, TICKET);
    code = (await openPullRequest(options, TICKET, { text: at.text('pull-request.md', 'Export orders') })).number;
    expect(findTicket(store, TICKET)?.stage).toBe('review');
  }
  const said: string[] = [];
  const close: CloseOptions = { ...options, engine: at.engine, say: line => said.push(line) };
  let n = 0;
  const happens = (kind: 'merged' | 'closed' | 'ticket-closed', thread: number | string) => {
    const key = `${kind}-${9200 + ++n}`;
    const via = ({ merged: 'merge', closed: 'close', 'ticket-closed': 'close' } as const)[kind];
    recordEvent(store, { tracker: REPO, key, ticket: TICKET, thread: String(thread), kind, actor: gitHub.people.get('ana')!.id, happenedAt: gitHub.now(), via });
    return eventsOf(store, TICKET).find(event => event.key === key)!;
  };
  const onGitHub = async (branch: string) => (await gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0;
  const pullOf = (number: number) => gitHub.pulls.find(pull => pull.number === number)!;
  const commentsOn = (number: number) => gitHub.comments.filter(comment => comment.number === number).map(({ body }) => body);
  return { ...at, spec, code, specBranch, close, said, happens, onGitHub, pullOf, commentsOn, worktree: realpathSync(at.folder) };
}

describe('a story at the end and at a start over', () => {
  test('the issue closed in spec-approval: the spec pull request gets the closing comment and is closed, its branch deleted, and the ticket ends', async () => {
    const at = await story();
    at.gitHub.act.close(12, 'ana');
    const result = await closeTicket(at.close, TICKET, [at.happens('ticket-closed', 12)]);
    expect(result).toMatchObject({ result: 'ended', closedPullRequests: [at.spec] });
    expect(at.commentsOn(at.spec)).toEqual([expect.stringContaining(CLOSING_COMMENT)]);
    expect(at.pullOf(at.spec)).toMatchObject({ state: 'closed', merged: false });
    expect(await at.onGitHub(at.specBranch)).toBe(false);
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
    expect(findSpec(at.store, TICKET)?.closed).toBe(true);
    // The ticket's own branch was never pushed: that it is gone is not said.
    expect(at.said).toEqual([`Ticket 12 of ${REPO}: the spec branch ${at.specBranch} was deleted on GitHub.`]);
  });

  test('the spec branch: deleted with the branch when the code pull request is merged', async () => {
    const at = await story({ built: true });
    expect(await closeSpec(at.options, TICKET)).toEqual({ result: 'closed' });
    at.gitHub.act.merge(at.code, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('merged', at.code)])).toMatchObject({ result: 'ended', branch: 'deleted' });
    expect([await at.onGitHub(at.branch), await at.onGitHub(at.specBranch), await at.onGitHub('main')]).toEqual([false, false, true]);
    expect(at.said).toEqual([`Ticket 12 of ${REPO}: the branch ${at.branch} was deleted on GitHub.`, `Ticket 12 of ${REPO}: the spec branch ${at.specBranch} was deleted on GitHub.`]);
  });

  test('closing the spec failed during the build: at the merge the spec pull request gets its comment once, and is closed', async () => {
    const at = await story({ built: true });
    at.gitHub.act.merge(at.code, 'ana');
    const merged = at.happens('merged', at.code);
    expect(await closeTicket(at.close, TICKET, [merged])).toMatchObject({ result: 'ended', closedPullRequests: [] });
    expect(at.commentsOn(at.spec)).toEqual([expect.stringContaining(SPEC_ENDED_COMMENT)]);
    expect(at.pullOf(at.spec)).toMatchObject({ state: 'closed', merged: false });
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
  });

  test('killed after the comment on the spec pull request and before its close: no second comment', async () => {
    const at = await story({ built: true });
    at.gitHub.act.merge(at.code, 'ana');
    const merged = at.happens('merged', at.code);
    at.gitHub.intercept = request => (request.method === 'PATCH' ? new Response('oops', { status: 502 }) : undefined);
    await refusal(closeTicket(at.close, TICKET, [merged]));
    expect(findTicket(at.store, TICKET)?.stage).toBe('review');
    expect(await at.onGitHub(at.specBranch)).toBe(true);
    at.gitHub.intercept = undefined;
    await closeTicket(at.close, TICKET, [merged]);
    expect(at.commentsOn(at.spec)).toHaveLength(1);
    expect(at.pullOf(at.spec)).toMatchObject({ state: 'closed' });
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
  });

  test('killed after the spec branch was deleted: the next try says it was gone, and ends the ticket', async () => {
    const at = await story({ built: true });
    await closeSpec(at.options, TICKET);
    at.gitHub.act.merge(at.code, 'ana');
    await at.gitHub.git.text(['update-ref', '-d', `refs/heads/${at.specBranch}`]);
    expect(await closeTicket(at.close, TICKET, [at.happens('merged', at.code)])).toMatchObject({ result: 'ended' });
    expect(at.said).toContain(`Ticket 12 of ${REPO}: the spec branch ${at.specBranch} was gone from GitHub already.`);
    expect(existsSync(at.worktree)).toBe(false);
  });

  test('escape: a spec branch the factory did not push stays on GitHub; control: one it pushed first is deleted', async () => {
    const at = await story({ theirs: true });
    expect(findSpec(at.store, TICKET)).toMatchObject({ ownBranch: false });
    at.gitHub.act.close(12, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('ticket-closed', 12)])).toMatchObject({ result: 'ended' });
    expect(await at.onGitHub(at.specBranch)).toBe(true);
    expect(at.said).toContain(`Ticket 12 of ${REPO}: the spec branch ${at.specBranch} was not made by the factory, so it stays on GitHub.`);
    // Control.
    const ours = await story();
    ours.gitHub.act.close(12, 'ana');
    await closeTicket(ours.close, TICKET, [ours.happens('ticket-closed', 12)]);
    expect(await ours.onGitHub(ours.specBranch)).toBe(false);
  });

  test('the spec rejected: the issue gets the comment with the link to it, the spec branch is deleted, the worktree removed, and the ticket is in questions', async () => {
    const at = await story();
    at.gitHub.act.close(at.spec, 'ana');
    const closed = at.happens('closed', at.spec);
    expect(await startOver(at.close, TICKET, closed)).toMatchObject({ result: 'over' });
    const link = `https://${REPO}/pull/${at.spec}`;
    expect(at.commentsOn(12)).toEqual([expect.stringContaining(`Pull request [${link}](<${link}>) was closed without a merge, so its branch, worktree and sandbox were removed.`)]);
    expect(await at.onGitHub(at.specBranch)).toBe(false);
    expect(existsSync(at.worktree)).toBe(false);
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
    // Kept, and closed: the next spec push replaces it.
    expect(findSpec(at.store, TICKET)).toMatchObject({ thread: String(at.spec), closed: true });
    // A repeat after the start over changes nothing, and posts no second comment.
    expect(await startOver(at.close, TICKET, closed)).toMatchObject({ result: 'nothing' });
    expect(at.commentsOn(12)).toHaveLength(1);
  });

  test('a spec branch GitHub keeps at the rejection: the comment says that its branch stays', async () => {
    const at = await story();
    at.gitHub.protectedBranches.add(at.specBranch);
    at.gitHub.act.close(at.spec, 'ana');
    await startOver(at.close, TICKET, at.happens('closed', at.spec));
    expect(at.commentsOn(12)).toEqual([expect.stringContaining('Its branch stays on GitHub.')]);
  });

  test('built on a story whose code is rejected: both branches are deleted, and the ticket is in questions', async () => {
    const at = await story({ built: true });
    await closeSpec(at.options, TICKET);
    at.gitHub.act.close(at.code, 'bob');
    expect(await startOver(at.close, TICKET, at.happens('closed', at.code))).toMatchObject({ result: 'over', branch: 'deleted' });
    expect([await at.onGitHub(at.branch), await at.onGitHub(at.specBranch)]).toEqual([false, false]);
    const link = `https://${REPO}/pull/${at.code}`;
    expect(at.commentsOn(12)).toEqual([expect.stringContaining(`Pull request [${link}](<${link}>)`)]);
    expect(findTicket(at.store, TICKET)?.stage).toBe('questions');
  });
});

/** A person pushes a commit with `files` on top of the head of `branch` on GitHub. Returns the commit. */
async function personPushes(at: Awaited<ReturnType<typeof story>>, branch: string, files: Record<string, string>): Promise<string> {
  const { git } = at.gitHub;
  const head = (await git.text(['rev-parse', `refs/heads/${branch}`])).trim();
  const dir = tempDir();
  const index = join(dir, 'index');
  await git.text(['read-tree', head], { index });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, 'file'), content);
    const id = (await git.text(['hash-object', '-w', '--no-filters', join(dir, 'file')])).trim();
    await git.text(['update-index', '--add', '--cacheinfo', `100644,${id},${name}`], { index, exactNames: true });
  }
  const tree = (await git.text(['write-tree'], { index })).trim();
  const commit = (await git.text(['commit-tree', tree, '-p', head, '-m', 'Theirs'], { author: AUTHOR })).trim();
  await git.text(['update-ref', `refs/heads/${branch}`, commit]);
  return commit;
}

describe('a spec branch with commits of others is kept', () => {
  test('escape: a spec branch with commits the factory did not take stays on GitHub, and that is said; control: one whose head the factory pushed is deleted', async () => {
    const at = await story();
    const theirs = await personPushes(at, at.specBranch, { 'src/orders.ts': 'export {}\n' });
    at.gitHub.act.close(12, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('ticket-closed', 12)])).toMatchObject({ result: 'ended' });
    expect((await at.gitHub.git.text(['rev-parse', `refs/heads/${at.specBranch}`])).trim()).toBe(theirs);
    expect(at.said).toContain(`Ticket 12 of ${REPO}: the spec branch ${at.specBranch} holds commits the factory did not take, so it stays on GitHub.`);
    expect(findTicket(at.store, TICKET)?.stage).toBe('ended');
    // Control: the head is the commit the factory pushed.
    const ours = await story();
    ours.gitHub.act.close(12, 'ana');
    await closeTicket(ours.close, TICKET, [ours.happens('ticket-closed', 12)]);
    expect(await ours.onGitHub(ours.specBranch)).toBe(false);
    expect(ours.said).toContain(`Ticket 12 of ${REPO}: the spec branch ${ours.specBranch} was deleted on GitHub.`);
  });

  test('the same at a start over: the comment on the issue says that its branch stays', async () => {
    const at = await story();
    await personPushes(at, at.specBranch, { 'src/orders.ts': 'export {}\n' });
    at.gitHub.act.close(at.spec, 'ana');
    expect(await startOver(at.close, TICKET, at.happens('closed', at.spec))).toMatchObject({ result: 'over' });
    expect(await at.onGitHub(at.specBranch)).toBe(true);
    expect(at.commentsOn(12)).toEqual([expect.stringContaining('Its branch stays on GitHub.')]);
  });

  test("a taken commit: a spec branch whose head is a person's commit that the factory took is deleted at the end", async () => {
    const at = await story();
    const theirs = await personPushes(at, at.specBranch, { 'openspec/changes/add-order-export/tasks.md': '- [ ] 1.1 Export the orders\n' });
    expect(await takeSpecCommits(at.options, TICKET)).toMatchObject({ result: 'taken', commit: theirs });
    expect(findSpec(at.store, TICKET)?.pushedCommit).toBe(theirs);
    at.gitHub.act.close(12, 'ana');
    expect(await closeTicket(at.close, TICKET, [at.happens('ticket-closed', 12)])).toMatchObject({ result: 'ended' });
    expect(await at.onGitHub(at.specBranch)).toBe(false);
    expect(at.said).toContain(`Ticket 12 of ${REPO}: the spec branch ${at.specBranch} was deleted on GitHub.`);
  });
});

describe('a story at the end, through the dispatcher', () => {
  test('the spec merged: the ticket does not end; the issue closed after it: it ends', async () => {
    const at = await inSpecApproval();
    at.gitHub.act.merge(at.pull, 'ana');
    await at.pass();
    expect(at.stage()).toBe('spec-approval');
    at.gitHub.act.close(at.number, 'ana');
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(await at.gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${findSpec(at.store, at.ref)!.branch}`], { accept: [0, 1] })).toMatchObject({ code: 1 });
  });
});

describe('a pull request ticket ends without a start over', () => {
  /** A handed-over pull request whose pr-check ran, in `review` as its steps would leave it. */
  async function pullInReview(script?: string) {
    const at = await pullAt();
    if (script !== undefined) at.copying('pr-fix', script);
    const made = await at.pull();
    at.trigger(made.number);
    return { ...at, ...made };
  }
  const projectsOf = (home: string) => ['_local', '_folder'].flatMap(kind => (existsSync(join(home, 'workspaces', kind)) ? readdirSync(join(home, 'workspaces', kind)).map(name => `${kind}/${name}`) : []));

  test('closed after a verdict: no comment, the ticket ended and not in questions, and what was removed is said', async () => {
    const at = await pullInReview();
    await at.pass();
    moveTicket(at.store, at.ref, 'spec', 'review');
    const worktree = at.folder(at.ref);
    expect(projectsOf(at.archon.home)).toContain(`_local/${at.number}`);
    expect(findSandbox(at.store, at.ref, 'work')).toBeDefined();
    at.gitHub.act.close(at.number, 'ana');
    await at.pass();
    expect(at.stage(at.ref)).toBe('ended');
    expect(at.commentsOn(at.number)).toEqual([]);
    expect(existsSync(worktree)).toBe(false);
    expect(findWorktree(at.store, at.ref)).toBeUndefined();
    expect(projectsOf(at.archon.home)).not.toContain(`_local/${at.number}`);
    expect(findSandbox(at.store, at.ref, 'work')).toBeUndefined();
    expect(eventsOf(at.store, at.ref).map(({ state }) => state)).not.toContain('new');
    expect(at.out).toContain(`${REPO} #${at.number}: its pull request was closed without a merge, so the ticket ended: its sandbox, worktree and Archon's folders were removed, and its branch is left to GitHub`);
    // A comment afterwards starts nothing: the ticket ended.
    at.gitHub.act.comment(at.number, 'Why?', 'ana');
    await at.pass();
    expect(at.workflows(at.ref)).toHaveLength(1);
  });

  test("escape: the pull request's branch stays on GitHub after its merge; control: the branch of an issue's ticket is deleted", async () => {
    const at = await pullInReview();
    await at.pass();
    moveTicket(at.store, at.ref, 'spec', 'review');
    const head = await at.headOf('deps/lodash');
    at.gitHub.act.merge(at.number, 'ana');
    await at.pass();
    expect(at.stage(at.ref)).toBe('ended');
    expect(await at.headOf('deps/lodash')).toBe(head);
    // Fetches only: nothing written, deleted or posted.
    expect(at.gitHub.requests.filter(call => !call.startsWith('GET') && !call.endsWith('/git-upload-pack'))).toEqual([]);
    // Control.
    const issue = await reviewed();
    issue.gitHub.act.merge(issue.pull, 'ana');
    expect(await closeTicket(issue.close, TICKET, [issue.happens('merged')])).toMatchObject({ result: 'ended', branch: 'deleted' });
    expect(await issue.onGitHub(issue.branch)).toBe(false);
  });

  test('merged during a pr-fix run: the run is cancelled, and the ticket ends once it has ended', async () => {
    const at = await pullInReview(`while [ ! -f "${join(tempDir(), 'never')}" ]; do sleep 0.1; done`);
    at.gitHub.ci.check(at.sha, { name: 'test', conclusion: 'failure' });
    await at.start();
    await until(() => existsSync(at.mark('pr-fix-0')));
    at.gitHub.act.merge(at.number, 'ana');
    await at.pass();
    await at.pass();
    expect(at.workflows(at.ref)).toEqual([{ workflow: 'pr-fix', state: 'cancelled' }]);
    expect(at.stage(at.ref)).toBe('ended');
    expect(at.commentsOn(at.number)).toEqual([]);
    expect(at.err).toContain(`${REPO} #${at.number}: closed on GitHub, so its run is cancelled`);
  });

  test('closed while CI waits: the ticket ends from triage, nothing starts, and nothing is posted', async () => {
    const at = await pullAt();
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', status: 'queued' });
    at.trigger(number);
    await at.pass();
    expect(at.stage(ref)).toBe('triage');
    at.gitHub.act.close(number, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(at.workflows(ref)).toEqual([]);
    expect(at.commentsOn(number)).toEqual([]);
    expect(findWorktree(at.store, ref)).toBeUndefined();
  });

  test('killed during the end, after the worktree was removed: the next try ends the ticket, with nothing posted', async () => {
    const at = await pullInReview();
    await at.pass();
    moveTicket(at.store, at.ref, 'spec', 'review');
    at.gitHub.act.merge(at.number, 'ana');
    await at.poll();
    const merged = eventsOf(at.store, at.ref).filter(({ kind }) => kind === 'merged');
    await at.engine.forget([realpathSync(at.folder(at.ref))]);
    await endTicket(at.options, at.ref);
    const close: CloseOptions = { ...at.options, engine: at.engine, say: () => {} };
    expect(await closeTicket(close, at.ref, merged, { pull: true })).toMatchObject({ result: 'ended', branch: 'none' });
    expect(at.stage(at.ref)).toBe('ended');
    expect(at.commentsOn(at.number)).toEqual([]);
    expect(await at.headOf('deps/lodash')).toBe(at.sha);
  });
});

describe("a developer's spec ends without a start over", () => {
  const SPEC_BRANCH = 'ana/export-orders';

  /** Spec pull request 57's kind, built: its code pull request opened by the steps of story-build, and the spec closed. */
  async function developerSpecBuilt({ hold = false }: { hold?: boolean } = {}) {
    const at = await pullAt();
    at.workflow('story-build', 'name: story-build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
    at.step('story-build', hold ? `touch "${at.mark('building')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done` : 'true');
    const files = { 'openspec/changes/export-orders/proposal.md': '# Proposal\n', 'openspec/changes/export-orders/tasks.md': '- [ ] 1.1 Export\n' };
    const spec = await at.pull({ head: SPEC_BRANCH, files, by: 'ana', draft: true, title: 'Export orders' });
    at.trigger(spec.number);
    const own = `wozka/${spec.number}-export-orders`;
    const openCode = async () => {
      moveTicket(at.store, spec.ref, 'spec', 'build');
      writeFiles(at.folder(spec.ref), { 'src/export.ts': 'export {}\n', '.wozka/out/commit.md': 'Export the orders', '.wozka/out/pull-request.md': 'Export the orders' });
      await commitWork(at.options, spec.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
      await pushWork(at.options, spec.ref);
      const code = (await openPullRequest(at.options, spec.ref, { text: '.wozka/out/pull-request.md' })).number;
      await closeSpec(at.options, spec.ref);
      return code;
    };
    const onGitHub = async (branch: string) => (await at.gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0;
    return { ...at, spec, own, openCode, onGitHub };
  }

  test('the spec pull request closed during the build: the run is cancelled, the ticket ends, and wozka watch says why and what was removed', async () => {
    const at = await developerSpecBuilt({ hold: true });
    await at.start();
    await until(() => existsSync(at.mark('building')));
    at.gitHub.act.close(at.spec.number, 'ana');
    await at.start();
    await at.dispatcher.settled();
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'cancelled' }]);
    expect(at.stage(at.spec.ref)).toBe('ended');
    expect(at.err).toContain(`${REPO} #${at.spec.number}: closed on GitHub, so its run is cancelled`);
    expect(at.out.filter(line => line.includes('so the ticket ended'))).toEqual([
      `${REPO} #${at.spec.number}: its pull request was closed without a merge, so the ticket ended: its sandbox, worktree and Archon's folders were removed, and the developer's spec branch was left as it is`,
    ]);
    expect(findWorktree(at.store, at.spec.ref)).toBeUndefined();
  });

  test("code pull request merged: the ticket ends and the factory's branch is deleted; escape: the developer's spec branch is not", async () => {
    const at = await developerSpecBuilt();
    await at.pass();
    const code = await at.openCode();
    expect(await at.onGitHub(at.own)).toBe(true);
    at.gitHub.act.merge(code, 'ana');
    await at.pass();
    expect(at.stage(at.spec.ref)).toBe('ended');
    // Control: the factory's own branch is deleted.
    expect(await at.onGitHub(at.own)).toBe(false);
    // Escape: the developer's spec branch stays, at the commit they pushed.
    expect(await at.headOf(SPEC_BRANCH)).toBe(at.spec.sha);
    expect(findSpec(at.store, at.spec.ref)).toMatchObject({ closed: true, ownBranch: false });
  });

  test('code pull request closed without a merge: the ticket ends, is not in questions, and the spec stays in the closed pull requests', async () => {
    const at = await developerSpecBuilt();
    await at.pass();
    const code = await at.openCode();
    at.gitHub.act.close(code, 'ana');
    await at.pass();
    expect(at.stage(at.spec.ref)).toBe('ended');
    expect(at.out.filter(line => line.includes('The spec stays in the closed pull requests'))).toHaveLength(1);
    expect(await at.headOf(SPEC_BRANCH)).toBe(at.spec.sha);
    // No start over: nothing is posted on the spec pull request about it.
    expect(at.gitHub.comments.filter(({ body }) => body.includes('triages the ticket again'))).toEqual([]);
  });

  test("the spec pull request's events after the code: a comment on the closed spec starts nothing, and is done", async () => {
    const at = await developerSpecBuilt();
    await at.pass();
    await at.openCode();
    await at.pass();
    at.gitHub.act.comment(at.spec.number, 'Also handle refunds', 'ana');
    await at.pass();
    expect(at.workflows(at.spec.ref)).toEqual([{ workflow: 'story-build', state: 'succeeded' }]);
    expect(at.events(at.spec.ref, 'comment')).toEqual(['done']);
    expect(at.stage(at.spec.ref)).toBe('review');
  });

  test('killed during the end, after the worktree was removed: the next try ends the ticket, with nothing posted', async () => {
    const at = await developerSpecBuilt();
    await at.pass();
    const code = await at.openCode();
    const comments = at.gitHub.comments.length;
    at.gitHub.act.merge(code, 'ana');
    await at.poll();
    const merged = eventsOf(at.store, at.spec.ref).filter(({ kind }) => kind === 'merged');
    await at.engine.forget([realpathSync(at.folder(at.spec.ref))]);
    await endTicket(at.options, at.spec.ref);
    const close: CloseOptions = { ...at.options, engine: at.engine, say: () => {} };
    expect(await closeTicket(close, at.spec.ref, merged, { developer: true })).toMatchObject({ result: 'ended', branch: 'none' });
    expect(at.stage(at.spec.ref)).toBe('ended');
    expect(at.gitHub.comments).toHaveLength(comments);
    expect(await at.headOf(SPEC_BRANCH)).toBe(at.spec.sha);
  });
});
