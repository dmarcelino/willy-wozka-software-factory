// The review loop and the end of a ticket with the real Archon and the compiled factory (e2e/bugfix-factory.ts): a
// ticket that bugfix brought to review, the factory's workflow `review-fix`, and the close. The fix agent is a script
// that the developer's own command `review-fix` gives the stand-in for Claude Code. docs/review.md says what it does.
// Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { CLOSING_COMMENT } from '../src/close/close.ts';
import type { ReviewInput } from '../src/review/input.ts';
import { REVIEW_FIX_FAILED_COMMENT } from '../src/review/notices.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir } from '../test/helpers.ts';
import { until } from '../test/triage-at.ts';
import { bugfixFactory } from './bugfix-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/**
 * The fix agent: keeps what it read, resolves a conflict when there is one, rounds the total, and answers each review
 * comment of a person that it did not answer yet, and the review as a whole.
 */
const FIX_AGENT = `import json, os, shutil
os.makedirs("seen", exist_ok=True)
os.makedirs(".wozka/out", exist_ok=True)
review = json.load(open(".wozka/in/review.json"))
shutil.copy(".wozka/in/review.json", "seen/review.json")
if os.path.exists(".wozka/in/conflict.json"):
    shutil.copy(".wozka/in/conflict.json", "seen/conflict.json")
    open("cart.ts", "w").write("total = sum\\nshipping = 0\\nrounded = true\\n")
else:
    open("cart.ts", "w").write("total = sum\\nrounded = true\\n")
open(".wozka/out/commit.md", "w").write("Round the cart total")
answered = {c["inReplyTo"] for c in review["reviewComments"] if c["mark"] == "factory"}
replies = [{"to": c["id"], "text": "Done in " + c["path"] + "."} for c in review["reviewComments"]
           if c["mark"] != "factory" and c["inReplyTo"] is None and c["id"] not in answered]
json.dump({"replies": replies, "answer": "Rounded the total, as asked."}, open(".wozka/out/replies.json", "w"))
`;

/** A ticket that bugfix brought to review, with its pull request open, and the developer's own fix command. */
async function inReview() {
  const at = await bugfixFactory(stops);
  const agent = join(at.marks, 'fix.py');
  writeFileSync(agent, FIX_AGENT);
  /** The fix command; `before` runs first. */
  const fixWith = (before = '') => at.commands({ 'review-fix.md': `Answer the review.\n\nSH{${before}python3 '${agent}'}SH\n` });
  fixWith();
  const { number, ref } = await at.routed();
  await at.pass();
  expect(findTicket(at.store, ref)?.stage).toBe('review');
  const pull = at.gitHub.pulls[0]!.number;
  const worktree = at.worktreeOf(ref);
  const { branch, folder } = findWorktree(at.store, ref)!;
  const workflows = (ticket: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ticket.tracker, ticket.key) as { workflow: string; state: string }[]);
  /** The review of a colleague with write access, with a comment on each file. */
  const reviewed = () =>
    at.gitHub.act.review(pull, 'bob', 'CHANGES_REQUESTED', {
      body: 'Two things', comments: [{ path: 'cart.ts', line: 1, body: 'Round the total' }, { path: 'cart.test.ts', line: 1, body: 'Test the rounding' }],
    });
  const onPull = () => at.gitHub.comments.filter(comment => comment.number === pull).map(({ body }) => body);
  const branchOnGitHub = async () => (await at.gitHub.git.run(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1, 128] })).code === 0;
  const archonProjects = () => {
    const root = join(at.layout.archonHome, 'workspaces');
    return (existsSync(root) ? readdirSync(root) : []).flatMap(kind => readdirSync(join(root, kind)).map(name => `${kind}/${name}`)).sort();
  };
  return { ...at, number, ref, pull, worktree, branch, folder, fixWith, workflows, reviewed, onPull, branchOnGitHub, archonProjects };
}

describe('the review loop with the real Archon', () => {
  test('a review with two comments: review-fix pushes a fix and posts two replies and an answer, which start nothing more', async () => {
    const at = await inReview();
    const review = await at.reviewed();
    await at.pass();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    // What the agent read.
    const input = JSON.parse(readFileSync(join(at.worktree, 'seen', 'review.json'), 'utf8')) as ReviewInput;
    expect(input).toMatchObject({ pullRequest: at.pull, started: [`review-${review.id}`], heldBack: 0 });
    expect(input.reviewComments.map(({ text, mark }) => `${mark}: ${text}`)).toEqual(['person: Round the total', 'person: Test the rounding']);
    // On GitHub: the fix, without the agent's files, the two replies in their threads, and the answer.
    expect(await at.onGitHub(at.ref, 'cart.ts')).toBe('total = sum\nrounded = true\n');
    expect(await at.onGitHub(at.ref, '.wozka/out/replies.json')).toBe('');
    const roots = at.gitHub.reviewComments.filter(comment => comment.review === review.id);
    const replies = at.gitHub.reviewComments.filter(comment => comment.in_reply_to_id !== undefined && comment.in_reply_to_id !== null);
    expect(replies.map(({ in_reply_to_id, body }) => [in_reply_to_id, body])).toEqual([
      [roots[0]!.id, 'Done in cart.ts.'],
      [roots[1]!.id, 'Done in cart.test.ts.'],
    ]);
    expect(at.onPull().some(body => body.startsWith('Rounded the total, as asked.'))).toBe(true);
    // The replies and the reviews GitHub made of them are the factory's own: nothing more starts.
    await at.pass();
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix', 'review-fix']);
    expect(findTicket(at.store, at.ref)?.stage).toBe('review');
  });

  test('a base branch that moved and conflicts: resolved in the fix run, and pushed as a merge commit', async () => {
    const at = await inReview();
    await commit(at.at.upstream.dir, { 'cart.ts': 'total = sum - 1 + 0\n' });
    await at.publish();
    await at.reviewed();
    await at.pass();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(JSON.parse(readFileSync(join(at.worktree, 'seen', 'conflict.json'), 'utf8'))).toEqual({ files: ['cart.ts'] });
    expect(await at.onGitHub(at.ref, 'cart.ts')).toBe('total = sum\nshipping = 0\nrounded = true\n');
    expect(await at.parents(at.ref)).toBe(2);
    // The merge commit, with the message the agent wrote.
    expect((await at.subjects(at.ref))[0]).toBe('Round the cart total');
  });
});

describe('the end of a ticket with the real Archon', () => {
  test('a merge ends the ticket: no sandbox, worktree, branch or Archon folder of it is left', async () => {
    const at = await inReview();
    expect(at.archonProjects()).toContain(`_local/${basename(at.worktree)}`);
    at.gitHub.act.merge(at.pull, 'ana');
    await at.pass();
    expect(findTicket(at.store, at.ref)?.stage).toBe('ended');
    expect(at.err).toEqual([`Ticket ${at.number} of ${at.ref.tracker}: the branch ${at.branch} was deleted on GitHub.`]);
    expect(at.out.at(-1)).toBe(`${at.ref.tracker} #${at.number}: merged, so the ticket ended: its sandbox, worktree and Archon's folders were removed`);
    expect(findSandbox(at.store, at.ref, 'work')).toBeUndefined();
    expect(findSandbox(at.store, at.ref, 'triage')).toBeUndefined();
    expect(findWorktree(at.store, at.ref)).toBeUndefined();
    expect(existsSync(at.worktree)).toBe(false);
    expect(await at.branchOnGitHub()).toBe(false);
    expect(at.archonProjects()).toEqual([]);
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
  });

  test('the issue closed during a fix run: the run is cancelled, no further step runs, and the pull request is closed', async () => {
    const at = await inReview();
    const [fixing, go] = [join(at.marks, 'fixing'), join(at.marks, 'go')];
    at.fixWith(`touch '${fixing}'; while [ ! -f '${go}' ]; do sleep 0.1; done; `);
    await at.reviewed();
    await at.start();
    await until(() => existsSync(fixing), 120_000);
    at.gitHub.act.close(at.number, 'ana');
    await at.start();
    expect(at.err).toContain(`${at.ref.tracker} #${at.number}: closed on GitHub, so its run is cancelled`);
    await at.dispatcher.settled();
    expect(latestRun(at.store, at.ref)).toMatchObject({ workflow: 'review-fix', state: 'cancelled' });
    // The steps after the agent's did not run: nothing was committed or pushed.
    expect(await at.subjects(at.ref)).not.toContain('Round the cart total');
    await at.pass();
    expect(findTicket(at.store, at.ref)?.stage).toBe('ended');
    expect(at.gitHub.pulls[0]).toMatchObject({ state: 'closed', merged: false });
    expect(at.onPull().filter(body => body.startsWith(CLOSING_COMMENT))).toHaveLength(1);
    expect(at.onPull().filter(body => body.startsWith(REVIEW_FIX_FAILED_COMMENT))).toEqual([]);
    // Nor answered.
    expect(at.gitHub.reviewComments.filter(comment => comment.in_reply_to_id !== undefined && comment.in_reply_to_id !== null)).toEqual([]);
    expect(existsSync(at.worktree)).toBe(false);
    expect(at.archonProjects()).toEqual([]);
    writeFileSync(go, '');
  });
});
