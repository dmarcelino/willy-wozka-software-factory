// A Jira ticket from its trigger to a run of review-fix, as `wozka watch` takes it, with the stand-ins for Jira, GitHub,
// Archon and sbx. The end of one is in test/jira-close.test.ts. Escape tests are marked, each with its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { jiraTicketOf } from '../src/state/jira.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { jiraDispatchAt } from './jira-dispatch-at.ts';
import { APP, stopRepos } from './repos-at.ts';
import { SITE } from './ticket-at-jira.ts';
import { REPO } from './ticket-factory.ts';

setDefaultTimeout(120_000);
afterEach(stopRepos);

describe('from the trigger to a run of review-fix', () => {
  test('two repos: the work runs in the one that triage chose, its agent reads the key, and a review on GitHub starts review-fix', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview();
    expect(at.runs(ref)).toEqual(['triage succeeded', 'bugfix succeeded']);
    expect(jiraTicketOf(at.store, ref)?.repo).toBe(REPO);
    expect(findWorktree(at.store, ref)).toMatchObject({ repo: REPO, branch: expect.stringMatching(new RegExp(`^wozka/${ref.key}-`)) });
    expect(at.out).toContain(`${SITE} ${ref.key}: bugfix started (run 2)`);
    expect(at.read('ticket')).toMatchObject({ ticket: { repo: REPO, number: null, key: ref.key }, title: 'Cart total wrong' });
    expect(at.app.requests.filter(request => request.includes('git-receive-pack') || request.startsWith('POST /repos/'))).toEqual([]);
    expect(at.stage(ref)).toBe('review');

    await at.gitHub.act.review(pull, 'ana', 'CHANGES_REQUESTED', { body: 'Round the total.' });
    await at.pass();
    expect(at.runs(ref)).toEqual(['triage succeeded', 'bugfix succeeded', 'review-fix succeeded']);
    expect(at.states(ref, 'review')).toEqual(['done']);
    expect(JSON.stringify(at.read('review'))).toContain('Round the total.');
  });

  test('a comment of the developer in Jira during the review starts review-fix with its text; escape: one of a person who cannot start work starts nothing', async () => {
    const at = await jiraDispatchAt();
    const { ref } = await at.inReview();
    at.jira.act.comment(ref.key, 'Do it my way.', 'eve');
    await at.pass();
    expect(at.runs(ref)).toHaveLength(2);
    // The control, and a colleague who can inform only does so in triage.
    at.jira.act.comment(ref.key, 'Do it another way.', 'bob');
    at.jira.act.comment(ref.key, 'Round the total.', 'ana');
    await at.pass();
    expect(at.runs(ref).at(-1)).toBe('review-fix succeeded');
    expect(JSON.stringify(at.read('review'))).toContain('Round the total.');
  });

  test('a comment in Jira while GitHub gives no answer for the record: no run starts without it, said once, and the next pass starts one that has it', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview();
    // Only what the record takes: the events of the pull request are read before.
    at.gitHub.intercept = ({ url }) => (url.includes(`/issues/${pull}/comments`) ? Response.json({ message: 'Server Error' }, { status: 502 }) : undefined);
    at.jira.act.comment(ref.key, 'Round the total.', 'ana');
    for (let n = 0; n < 2; n++) {
      await at.poll().catch(() => {});
      await at.dispatcher.pass();
      await at.dispatcher.settled();
    }
    expect(at.states(ref, 'comment').at(-1)).toBe('new');
    expect(at.runs(ref)).toHaveLength(2);
    expect(at.err.concat(at.out).filter(line => line.startsWith(`${SITE} ${ref.key}: waits.`))).toHaveLength(1);
    at.gitHub.intercept = undefined;
    await at.pass();
    expect(at.runs(ref).at(-1)).toBe('review-fix succeeded');
    expect(at.runs(ref)).toHaveLength(3);
    expect(JSON.stringify(at.read('review'))).toContain('Round the total.');
  });

  test('a comment on the old pull request in the other repo starts nothing, and is said; control: one on the pull request of the work starts review-fix with its text', async () => {
    const at = await jiraDispatchAt();
    const { ref, old, pull } = await at.inReviewElsewhere();
    const before = at.runs(ref).length;
    at.gitHub.act.comment(old, 'Written on the old one.', 'ana');
    await at.pass();
    await at.pass();
    expect(at.runs(ref)).toHaveLength(before);
    expect(at.stage(ref)).toBe('review');
    expect(at.states(ref, 'comment').at(-1)).toBe('done');
    expect(at.out.filter(line => line.includes(`#${old} of ${REPO}`))).toEqual([expect.stringContaining(`its work is in ${APP} now`)]);
    at.app.act.comment(pull, 'Written on the new one.', 'ana');
    await at.pass();
    expect(at.runs(ref)).toHaveLength(before + 1);
    expect(JSON.stringify(at.read('review'))).toContain('Written on the new one.');
  });

  test('a run that failed is told once on the Jira issue, and a comment there starts it again in the same worktree', async () => {
    const at = await jiraDispatchAt({ repos: [REPO] });
    at.answerWith('bugfix');
    at.step('bugfix', 'exit 1');
    const ref = at.issue();
    at.jira.act.label(ref.key, 'wozka', 'ana');
    for (let n = 0; n < 3; n++) await at.pass();
    expect(at.runs(ref)).toEqual(['triage succeeded', 'bugfix failed']);
    expect(at.mine(ref).filter(text => text.includes('did not finish'))).toHaveLength(1);
    const { folder } = findWorktree(at.store, ref)!;
    at.step('bugfix', 'true');
    at.jira.act.comment(ref.key, 'Try again.', 'ana');
    await at.pass();
    expect(at.runs(ref)).toEqual(['triage succeeded', 'bugfix failed', 'bugfix succeeded']);
    expect(findWorktree(at.store, ref)?.folder).toBe(folder);
  });

  test('chosen for the other repo: its worktree, branch and pull request are there, and nothing is in the first', async () => {
    const at = await jiraDispatchAt();
    const { ref, pull } = await at.inReview(APP);
    expect(findWorktree(at.store, ref)?.repo).toBe(APP);
    expect(at.app.pulls.map(({ number }) => number)).toEqual([pull]);
    expect(at.gitHub.pulls).toEqual([]);
    expect(at.jira.issue(ref.key).links).toMatchObject([{ url: `https://${APP}/pull/${pull}` }]);
  });
});
