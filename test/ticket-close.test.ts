// The close stage (spec ticket-close) against the stand-ins for GitHub, Archon and sbx: the end of a ticket on a merge
// or a close of its issue, and the start over of one whose pull request was closed without a merge. The dispatcher's
// part is in test/dispatch-review-and-stories.test.ts. Escape tests are marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLOSING_COMMENT, type CloseOptions, closeTicket, startOver } from '../src/close/close.ts';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { readRecord, recordPath } from '../src/poller/thread.ts';
import { endTicket, openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { engineAt } from './engine-at.ts';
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
  const projects = () => ['_local', '_folder'].flatMap(kind => (existsSync(join(at.archon.home, 'workspaces', kind)) ? readdirSync(join(at.archon.home, 'workspaces', kind)).map(name => `${kind}/${name}`) : [])).sort();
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
