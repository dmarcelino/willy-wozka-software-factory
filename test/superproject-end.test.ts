// How a ticket with several repos ends (spec superproject-pull-requests, "The ticket ends with its last pull request" and "The issue is
// closed when all are merged", ticket-close, "Several repos"), through the poller and the dispatcher. A merge or a close
// while another pull request is open is in test/superproject-close.test.ts. A kill is what it leaves: the steps before it
// were done, and the ones after it were not.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { closeTicket } from '../src/close/close.ts';
import { GitHub } from '../src/github/api.ts';
import { eventsOf } from '../src/state/events.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import { API, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { inReview, isGone, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

/** The calls that would change issue 12. */
const closes = (at: InReview) => at.platform.requests.filter(call => call.startsWith('PATCH ') && call.endsWith('/issues/12'));

describe('the last pull request is merged', () => {
  test('all merged, one after the other: the ticket ends, the issue is closed as completed, and nothing is left', async () => {
    const at = await inReview();
    await at.merge(API, { squash: true });
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.issue().state).toBe('open');
    await at.merge(PLATFORM, { squash: true });
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue()).toMatchObject({ state: 'closed', state_reason: 'completed' });
    await isGone(at);
    expect(at.said(PLATFORM)).toEqual([]);
    expect(at.out.at(-1)).toContain('each of its pull requests was merged, so the ticket ended');
    // The close of the issue is the factory's own, and comes back as an event: it starts nothing.
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(closes(at)).toHaveLength(1);
  });

  test('both merged in one pass: the ticket ends once, and both events are done', async () => {
    const at = await inReview();
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.events('merged')).toEqual(['done', 'done']);
    expect(at.issue().state).toBe('closed');
    await isGone(at);
  });

  test('during a fix run: the run is cancelled, and then the ticket ends', async () => {
    const at = await inReview();
    at.holding(`touch "${at.mark('finished')}"`);
    await at.platform.act.review(101, 'bob', 'COMMENTED', { body: 'One' });
    await at.start();
    await until(at.isFixing);
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.pass();
    expect(at.runs()).toEqual(['cancelled']);
    expect(existsSync(at.mark('finished'))).toBe(false);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(at.issue().state).toBe('closed');
    await isGone(at);
  });

  test('killed after the issue was closed: the next pass ends the ticket, and closes it no second time', async () => {
    const at = await inReview();
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.poll();
    await new GitHub({ repo: PLATFORM, tokens: at.options.tokens!, address: at.address }).closeIssue(12);
    await at.dispatcher.pass();
    await at.dispatcher.settled();
    expect(at.stage()).toBe('ended');
    expect(closes(at)).toHaveLength(1);
    expect(at.err.some(line => line.includes('its issue is closed on GitHub'))).toBe(true);
    await isGone(at);
  });

  test('killed after the worktrees were removed: the next pass ends the ticket, and says no error', async () => {
    const at = await inReview();
    await at.merge(API);
    await at.merge(PLATFORM);
    await at.poll();
    const merged = eventsOf(at.store, TICKET).filter(({ kind }) => kind === 'merged');
    // The last step throws in the place of the kill.
    const { transaction } = at.store;
    let armed = false;
    at.store.transaction = (work => {
      if (armed && worktreesOf({ ...at.store, transaction } as typeof at.store, TICKET).length === 0) throw new Error('killed');
      return transaction.call(at.store, work);
    }) as typeof transaction;
    armed = true;
    await expect(closeTicket(at.close, TICKET, merged)).rejects.toThrow('killed');
    at.store.transaction = transaction;
    expect(at.stage()).toBe('review');
    expect(worktreesOf(at.store, TICKET)).toEqual([]);
    await at.pass();
    expect(at.stage()).toBe('ended');
    expect(closes(at)).toHaveLength(1);
    expect(at.events('merged')).toEqual(['done', 'done']);
  });
});
