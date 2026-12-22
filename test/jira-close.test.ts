// The end of a Jira ticket (spec ticket-close, "A Jira ticket ends as a GitHub ticket does" and "A ticket that starts over
// chooses its repo again"), through the dispatcher, with the stand-ins. Escape tests are marked, each with its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { beginSpecIn, closeSpecIn, recordSpecPullIn, recordSpecPushIn } from '../src/spec/records.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { jiraDispatchAt } from './jira-dispatch-at.ts';
import { APP, stopRepos } from './repos-at.ts';
import { REPO } from './ticket-factory.ts';

setDefaultTimeout(120_000);
afterEach(stopRepos);

describe('a Jira ticket ends as a GitHub ticket does', () => {
  test('merged: the ticket ends, its worktree, sandbox and branch are gone, and the issue stays in the status it had', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview();
    at.jira.act.move(ref.key, 'In Review', 'ana');
    const folder = at.folder(ref);
    const { branch } = findWorktree(at.store, ref)!;
    at.gitHub.act.merge(pull, 'ana');
    at.jira.requests.length = 0;
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(existsSync(folder)).toBe(false);
    expect(findWorktree(at.store, ref)).toBeUndefined();
    expect(findSandbox(at.store, ref, 'work')).toBeUndefined();
    expect(await at.onGitHub(branch)).toBe(false);
    expect(at.jira.issue(ref.key).status).toBe('In Review');
    expect(at.jira.writes()).toEqual([]);
  });

  test('moved to Done with an open pull request: it gets the comment and is closed, and the ticket ends; a merge is not waited for', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview();
    at.jira.act.move(ref.key, 'Done', 'bob');
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(at.states(ref, 'ticket-closed')).toEqual(['done']);
    expect(at.gitHub.pulls.find(({ number }) => number === pull)).toMatchObject({ state: 'closed' });
    expect(at.gitHub.comments.filter(({ number }) => number === pull)).toHaveLength(1);
  });

  test('moved to Done while triage waits for an answer: the ticket ends and nothing starts; control: a move to In Progress ends nothing', async () => {
    const at = await jiraDispatchAt();
    at.ask('Which total?');
    const ref = at.issue();
    at.jira.act.label(ref.key, 'wozka', 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    at.jira.act.move(ref.key, 'In Progress', 'bob');
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    at.jira.act.move(ref.key, 'Done', 'bob');
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(at.runs(ref)).toEqual(['triage succeeded']);
    expect(findSandbox(at.store, ref, 'triage')).toBeUndefined();
  });

  test('moved to Done after the work ran and before a pull request: the ticket ends, and its worktree is gone', async () => {
    const at = await jiraDispatchAt();
    const ref = await at.routed();
    const folder = at.folder(ref);
    at.jira.act.move(ref.key, 'Done', 'bob');
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(existsSync(folder)).toBe(false);
  });
});

describe('a pull request closed without a merge', () => {
  test('the issue gets one comment with the link, the repo is forgotten, and the next triage can choose the other', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview();
    expect(at.repo(ref)).toBe(REPO);
    at.gitHub.act.close(pull, 'ana');
    await at.pass();
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    expect(at.mine(ref).filter(text => text.includes(`https://${REPO}/pull/${pull}`))).toHaveLength(1);
    expect(findWorktree(at.store, ref)).toBeUndefined();
    expect(at.repo(ref)).toBeUndefined();

    at.answerWith('bugfix', APP);
    at.jira.act.comment(ref.key, 'It belongs in the app.', 'ana');
    await at.pass();
    await at.pass();
    expect(at.repo(ref)).toBe(APP);
    expect(at.runs(ref).slice(2)).toEqual(['triage succeeded', 'bugfix succeeded']);
    expect(findWorktree(at.store, ref)?.repo).toBe(APP);
  });

  test('the old pull request in the other repo has the number of the new one: a close of the old one changes nothing; control: a close of the new one starts the ticket over', async () => {
    const at = await jiraDispatchAt();
    const { ref, old, pull } = await at.inReviewElsewhere();
    expect(pull).toBe(old);
    at.gitHub.act.reopen(old, 'ana');
    at.gitHub.act.close(old, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('review');
    expect(at.repo(ref)).toBe(APP);
    at.app.act.close(pull, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    expect(at.repo(ref)).toBeUndefined();
  });

  test('the closed spec pull request in the other repo has the number of the new one: a close of the new one starts the ticket over', async () => {
    const at = await jiraDispatchAt();
    const { ref, old, pull } = await at.inReviewElsewhere();
    expect(pull).toBe(old);
    at.store.transaction(db => {
      beginSpecIn(db, ref, { repo: REPO, branch: 'wozka/spec', exists: false });
      recordSpecPushIn(db, ref, { commit: 'a'.repeat(40), change: 'cart' });
      recordSpecPullIn(db, ref, { thread: String(old), then: 'story-build' });
      closeSpecIn(db, ref);
    });
    at.app.act.close(pull, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    expect(findWorktree(at.store, ref)).toBeUndefined();
  });

  test('a project with one repo keeps it', async () => {
    const at = await jiraDispatchAt({ repos: [REPO] });
    const { ref, pull } = await at.inReview();
    at.gitHub.act.close(pull, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('questions');
    expect(at.repo(ref)).toBe(REPO);
  });
});
