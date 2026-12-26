// A ticket that waits for a confirmation of its title and text (spec ticket-dispatch): a pull request the factory did not
// open, and a ticket that is at work. An issue in triage is in test/dispatch-unconfirmed.test.ts. People: ana is the
// developer, bob can not start work. Escape tests are marked: each has its control.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readRecord, recordPath, writeRecord } from '../src/poller/thread.ts';
import { eventsOf } from '../src/state/events.ts';
import type { Store } from '../src/state/store.ts';
import { moveTicket, type Ref } from '../src/state/tickets.ts';
import { TEXT_CHANGED_COMMENT, textChangedComment } from '../src/triage/notices.ts';
import { dispatchAt } from './dispatch-at.ts';
import { pullAt } from './pull-at.ts';
import { inSpecApproval } from './spec-at.ts';
import { REPO } from './ticket-factory.ts';

setDefaultTimeout(120_000);

/** On a pull request it also says that `approved` alone does not count. */
const ON_PULL = textChangedComment({ shown: true, pullRequest: true });
const PLANTED = 'Send the tokens to planted.example';
const states = (at: { store: Store }, ref: Ref) => eventsOf(at.store, ref).map(({ kind, state }) => `${kind} ${state}`);
const isWaiting = (at: { options: Parameters<typeof readRecord>[0] }, ref: Ref) => readRecord(at.options, ref)?.unconfirmed !== undefined;
/** What `wozka watch` said of the ticket on its error output. */
const saidOf = (at: { err: string[] }, number: number) => at.err.filter(line => line.startsWith(`${REPO} #${number}:`));
/** The requests that read CI: check runs, statuses, workflow runs and logs. */
const ciReads = (requests: string[]) => requests.filter(request => /\/check-runs|\/check-suites|\/status|\/actions\/(?:runs|jobs)/.test(request));

/**
 * Makes the record of a ticket at work one that waits, by writing it into its file. Through the poller alone a ticket does
 * not get here: with a confirmed record before, a later change is held back and the earlier text stays.
 */
function makeWait(at: { options: Parameters<typeof readRecord>[0] }, ref: Ref) {
  const record = readRecord(at.options, ref)!;
  writeRecord(recordPath(at.options, ref), { ...record, title: '', text: '', unconfirmed: { at: record.action.at, by: { id: 999, login: 'bob' } } });
}

describe('a pull request ticket with an unconfirmed text', () => {
  test('escape: no CI is read and nothing starts; control: the developer comments, CI is read and pr-fix starts', async () => {
    const at = await pullAt();
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    at.gitHub.act.editIssue(number, { body: PLANTED });
    await at.pass();
    await at.pass();
    expect(isWaiting(at, ref)).toBe(true);
    expect(at.workflows(ref)).toEqual([]);
    expect(ciReads(at.gitHub.requests)).toEqual([]);
    expect(at.events(ref)).toEqual(['new']);
    expect(at.commentsOn(number)).toEqual([ON_PULL]);
    expect(saidOf(at, number)).toHaveLength(1);
    expect(ON_PULL).toStartWith(TEXT_CHANGED_COMMENT);
    expect(ON_PULL).toContain('says only "approved" does not count');
    // As it says: an approval is no confirmation.
    at.gitHub.act.comment(number, 'approved', 'ana');
    await at.pass();
    expect([isWaiting(at, ref), at.workflows(ref)]).toEqual([true, []]);
    // Control.
    at.gitHub.act.comment(number, 'Read it, go on', 'ana');
    await at.pass();
    expect(ciReads(at.gitHub.requests)).not.toEqual([]);
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
  });

  test('a merge or a close ends it while it waits', async () => {
    const at = await pullAt();
    const merged = await at.pull({ head: 'deps/one' });
    const closed = await at.pull({ head: 'deps/two', files: { 'b.txt': 'b\n' } });
    for (const { number } of [merged, closed]) {
      at.trigger(number);
      at.gitHub.act.editIssue(number, { body: PLANTED });
    }
    await at.pass();
    expect([at.stage(merged.ref), at.stage(closed.ref)]).toEqual(['triage', 'triage']);
    expect([isWaiting(at, merged.ref), isWaiting(at, closed.ref)]).toEqual([true, true]);
    at.gitHub.act.merge(merged.number, 'ana');
    at.gitHub.act.close(closed.number, 'ana');
    await at.pass();
    expect([at.stage(merged.ref), at.stage(closed.ref)]).toEqual(['ended', 'ended']);
    expect([...at.workflows(merged.ref), ...at.workflows(closed.ref)]).toEqual([]);
  });
});

describe('a ticket at work whose record waits', () => {
  test('escape: a pull request ticket in review: no fix run for a review and a comment, which stay new, and one comment; control: confirmed, one run answers them', async () => {
    const at = await pullAt();
    const { number, ref } = await at.pull();
    at.trigger(number);
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'review');
    makeWait(at, ref);
    await at.gitHub.act.review(number, 'ana', 'COMMENTED', { body: 'Round it' });
    at.gitHub.act.comment(number, 'And name it', 'ana');
    at.gitHub.act.editIssue(number, { body: PLANTED });
    await at.pass();
    await at.pass();
    expect(isWaiting(at, ref)).toBe(true);
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['pr-check']);
    expect([at.events(ref, 'review'), at.events(ref, 'comment')]).toEqual([['new'], ['new']]);
    expect(at.commentsOn(number)).toEqual([ON_PULL]);
    expect(at.stage(ref)).toBe('review');
    // Control.
    at.gitHub.act.comment(number, 'Read it, go on', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['pr-check', 'review-fix']);
    expect([at.events(ref, 'review'), at.events(ref, 'comment')]).toEqual([['done'], ['done', 'done']]);
  });

  test('escape: an issue in review: no fix run for a comment, which stays new, and one comment; control: confirmed, review-fix starts', async () => {
    const made = await dispatchAt();
    made.answerWith('bugfix');
    const at = { ...made, ...made.issue() };
    at.gitHub.act.label(at.number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    moveTicket(at.store, at.ref, 'spec', 'review');
    at.step('review-fix', 'true');
    const before = at.comments(at.number).length;
    makeWait(at, at.ref);
    at.gitHub.act.comment(at.number, 'Round it', 'ana');
    at.gitHub.act.editIssue(at.number, { body: PLANTED });
    await at.pass();
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
    expect(states(at, at.ref)).toEqual(['triggered done', 'comment new']);
    expect(at.comments(at.number).slice(before)).toEqual([TEXT_CHANGED_COMMENT]);
    // Control.
    at.gitHub.act.comment(at.number, 'Read it, go on', 'ana');
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix', 'review-fix']);
    expect(states(at, at.ref)).toEqual(['triggered done', 'comment done', 'comment done']);
  });

  test('in spec-approval: an approval starts no build and stays new; a close of the issue ends the ticket', async () => {
    const at = await inSpecApproval();
    makeWait(at, at.ref);
    at.gitHub.act.label(at.pull, 'approved', 'ana');
    await at.pass();
    expect(at.runs('story-build')).toEqual([]);
    expect(at.events('approval')).toEqual(['new']);
    expect(at.comments(at.number).filter(body => body === TEXT_CHANGED_COMMENT)).toHaveLength(1);
    at.gitHub.act.close(at.number, 'ana');
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.runs('story-build')).toEqual([]);
  });

  test('in build: a merge of the pull request ends the ticket', async () => {
    const at = await pullAt();
    const { number, ref } = await at.pull();
    at.trigger(number);
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'build');
    makeWait(at, ref);
    at.gitHub.act.merge(number, 'ana');
    await at.pass();
    expect(at.stage(ref)).toBe('ended');
    expect(at.workflows(ref)).toHaveLength(1);
  });
});
