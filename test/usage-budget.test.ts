// The budget (spec usage-budget): what is known of the Claude plan, what holds runs and until when, on the state store
// alone. All figures are made up. How a step reads them is in test/plan-usage.test.ts and test/usage-steps.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { type Budget, DEFAULT_BUDGET, DEFAULT_LIMITS, readRunSettings } from '../src/config/machine.ts';
import { layoutOf } from '../src/layout.ts';
import { admitRun } from '../src/state/admission.ts';
import { pauseOf } from '../src/state/breaker.ts';
import { eventsOf, newEvents, recordEvent } from '../src/state/events.ts';
import { forgetPlan, holdOf, isReadWithin, knownOf, limitReached, recordPlan, runsToday, waitIsFor, wasEverRead } from '../src/state/plan.ts';
import { endRun, recordRunIn, runOf, setWait } from '../src/state/runs.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { moveTicket, recordTicket, type Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';

setDefaultTimeout(30_000);

const REPO = 'github.com/acme/webshop';
const NOW = Date.parse('2026-01-05T12:00:00.000Z');
const HOUR = 3_600_000;
const at = (hours: number, from = NOW) => new Date(from + hours * HOUR).toISOString();
const ready = (): Store => openStore(layoutOf(tempDir()));
const hold = (store: Store, time = NOW, budget: Partial<Budget> = {}) => holdOf(store, { ...DEFAULT_BUDGET, ...budget }, time);

let made = 0;
/** A new event of a ticket, as the poller records it. */
function event(store: Store, key: string): number {
  const ticket: Ref = { tracker: REPO, key };
  recordTicket(store, ticket);
  const name = `comment-${8000 + ++made}`;
  recordEvent(store, { tracker: REPO, key: name, ticket, thread: key, kind: 'comment', actor: 501, happenedAt: at(0), via: 'comment', comment: name });
  return eventsOf(store, ticket).find(found => found.key === name)!.id;
}
const admit = (store: Store, id: number, budget: Partial<Budget> = {}) => admitRun(store, id, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 500, budget: { ...DEFAULT_BUDGET, ...budget } });
/** Runs admitted that many hours ago, each of a ticket of its own. */
function runs(store: Store, count: number, hoursAgo: number, from = NOW): void {
  for (let n = 0; n < count; n++) {
    const ticket: Ref = { tracker: REPO, key: String(1000 + ++made) };
    recordTicket(store, ticket);
    store.transaction(db => db.run("UPDATE run SET state = 'succeeded', started_at = ? WHERE id = ?", [at(-hoursAgo, from), recordRunIn(db, ticket, null, 'bugfix')]));
  }
}

describe('a share of the plan is left to the developer', () => {
  test('over the share: no run starts for any ticket before the reset, the events stay new, and they start after it', () => {
    const store = ready();
    const now = Date.now();
    recordPlan(store, { five_hour: { used: 83, resetsAt: at(3, now) } }, now);
    expect(hold(store, now)).toEqual({ for: 'five_hour', until: at(3, now) });
    expect(hold(store, now + 3 * HOUR)).toBeUndefined();
    const ids = [event(store, '12'), event(store, '13')];
    for (const id of ids) expect(admit(store, id)).toMatchObject({ admitted: false, why: 'held', hold: { for: 'five_hour', until: at(3, now) }, event: { state: 'new' } });
    expect(newEvents(store).map(({ id }) => id)).toEqual(ids);
    // The reset has passed.
    store.transaction(db => db.run('UPDATE plan_limit SET resets_at = ?', [at(-1, now)]));
    for (const id of ids) expect(admit(store, id).admitted).toBe(true);
  });

  test('under the share: runs start. At the share they do not', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 79, resetsAt: at(3) }, weekly: { used: 40, resetsAt: at(90) } }, NOW);
    expect(hold(store)).toBeUndefined();
    recordPlan(store, { five_hour: { used: 80, resetsAt: at(3) } }, NOW);
    expect(hold(store)?.for).toBe('five_hour');
  });

  test('the share is raised in the file: it counts at the next look', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 83, resetsAt: at(3) } }, NOW);
    const file = layoutOf(tempDir()).config;
    const budgetWith = (share: string) => {
      writeFileSync(file, `projects:\n  - repo: ${REPO}\n${share}`, { mode: 0o600 });
      return readRunSettings(file).budget;
    };
    expect(holdOf(store, budgetWith(''), NOW)?.for).toBe('five_hour');
    expect(holdOf(store, budgetWith('budget: { five_hour: 95 }\n'), NOW)).toBeUndefined();
  });

  test('with several, the one that lasts longest is named', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 90, resetsAt: at(3) }, weekly: { used: 90, resetsAt: at(90) } }, NOW);
    expect(hold(store)).toEqual({ for: 'weekly', until: at(90) });
  });
});

describe('figures from a sandbox are bounded', () => {
  test('escape: a reset in a year holds runs for 5 hours, or 7 days. Control: one in 2 hours for 2 hours', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 100, resetsAt: at(24 * 365) } }, NOW);
    expect(hold(store)).toEqual({ for: 'five_hour', until: at(5) });
    // Claimed again later: not longer from then.
    recordPlan(store, { five_hour: { used: 100, resetsAt: at(24 * 365) } }, NOW + 4 * HOUR);
    expect(hold(store, NOW + 4 * HOUR)).toEqual({ for: 'five_hour', until: at(5) });
    const weekly = ready();
    recordPlan(weekly, { weekly: { used: 100, resetsAt: at(24 * 365) } }, NOW);
    expect(hold(weekly)).toEqual({ for: 'weekly', until: at(7 * 24) });
    const control = ready();
    recordPlan(control, { five_hour: { used: 100, resetsAt: at(2) } }, NOW);
    expect(hold(control)).toEqual({ for: 'five_hour', until: at(2) });
  });

  test('escape: a lower figure before the reset changes nothing, nor does another reset. Control: after the reset it counts', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 90, resetsAt: at(2) } }, NOW);
    recordPlan(store, { five_hour: { used: 1, resetsAt: at(0.1) } }, NOW + 1000);
    expect(hold(store, NOW + HOUR)).toEqual({ for: 'five_hour', until: at(2) });
    expect(knownOf(store, NOW + HOUR)).toMatchObject([{ used: 90, resetsAt: at(2), readAt: new Date(NOW + 1000).toISOString() }]);
    recordPlan(store, { five_hour: { used: 1, resetsAt: at(7) } }, NOW + 2 * HOUR);
    expect(hold(store, NOW + 2 * HOUR)).toBeUndefined();
    expect(knownOf(store, NOW + 2 * HOUR)).toMatchObject([{ used: 1, resetsAt: at(7) }]);
  });

  test.each([
    ['a text', '90'], ['a long text', 'x'.repeat(10_000)], ['nothing', null], ['no number', NaN], ['no end', Infinity], ['less than nothing', -1], ['a list', [90]],
  ])('escape: %s where a figure belongs is not recorded. Control: a number is', (_, used) => {
    const store = ready();
    recordPlan(store, { five_hour: { used, resetsAt: at(2) }, weekly: { used: 7, resetsAt: at(50) } }, NOW);
    expect(knownOf(store, NOW)).toMatchObject([{ name: 'weekly', used: 7 }]);
    recordPlan(store, { five_hour: { used: 90, resetsAt: at(2) } }, NOW);
    expect(knownOf(store, NOW)).toHaveLength(2);
  });

  test.each([['none', null], ['a text', 'soon'], ['one in the past', at(-1)], ['a number', NOW + HOUR], ['words around a time', `${at(1)} or later`]])('a figure with a reset that is %s is not recorded', (_, resetsAt) => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 100, resetsAt } }, NOW);
    expect(knownOf(store, NOW)).toEqual([]);
    expect(wasEverRead(store)).toBe(false);
  });

  test('more than 100 is 100, and a fraction is rounded down', () => {
    const store = ready();
    recordPlan(store, { five_hour: { used: 1e9, resetsAt: at(2) }, weekly: { used: 79.9, resetsAt: at(50) } }, NOW);
    expect(knownOf(store, NOW).map(({ used }) => used)).toEqual([100, 79]);
  });
});

describe('a limit that was reached', () => {
  test('is used up until the reset that is known, else until the one that was named', () => {
    const store = ready();
    expect(limitReached(store, 'weekly', at(50), NOW)).toBe(at(50));
    recordPlan(store, { five_hour: { used: 60, resetsAt: at(2) } }, NOW);
    expect(limitReached(store, 'five_hour', undefined, NOW)).toBe(at(2));
    expect(knownOf(store, NOW).map(({ used }) => used)).toEqual([100, 100]);
    expect([waitIsFor(store, at(2)), waitIsFor(store, at(50)), waitIsFor(store, at(1))]).toEqual(['five_hour', 'weekly', 'run']);
  });

  test('without a reset, none is recorded', () => {
    const store = ready();
    expect(limitReached(store, 'five_hour', undefined, NOW)).toBeUndefined();
    expect(knownOf(store, NOW)).toEqual([]);
  });
});

describe('a cap on runs per machine', () => {
  test('the cap is reached: no run starts, no ticket is paused, and one starts when the oldest is more than 24 hours old', () => {
    const store = ready();
    runs(store, 1, 23);
    runs(store, 99, 2);
    expect(runsToday(store, NOW)).toBe(100);
    expect(hold(store)).toEqual({ for: 'runs', until: at(1) });
    expect(hold(store, NOW + HOUR)).toBeUndefined();
  });

  test('a cap that was lowered: until enough of them are old enough', () => {
    const store = ready();
    for (const hours of [23, 20, 10, 1]) runs(store, 1, hours);
    expect(hold(store, NOW, { runs: 2 })).toEqual({ for: 'runs', until: at(14) });
    expect(hold(store, NOW + 14 * HOUR, { runs: 2 })).toBeUndefined();
  });

  test('escape: sandboxes that always claim 0% do not get past it. Control: with a higher cap the next run starts', () => {
    const store = ready();
    const now = Date.now();
    runs(store, 5, 2, now);
    recordPlan(store, { five_hour: { used: 0, resetsAt: at(4, now) }, weekly: { used: 0, resetsAt: at(90, now) } }, now);
    const id = event(store, '12');
    expect(admit(store, id, { runs: 5 })).toMatchObject({ admitted: false, why: 'held', hold: { for: 'runs' }, event: { state: 'new' } });
    expect(pauseOf(store, { tracker: REPO, key: '12' })).toBeUndefined();
    expect(admit(store, id, { runs: 6 }).admitted).toBe(true);
  });
});

test('forgetting the plan ends the wait of an open ticket\'s run, and counts none of a ticket that ended', () => {
  const store = ready();
  const waiting = ['12', '13'].map(key => {
    const ticket: Ref = { tracker: REPO, key };
    recordTicket(store, ticket);
    const run = store.transaction(db => recordRunIn(db, ticket, null, 'bugfix'));
    setWait(store, run, at(3, Date.now()));
    endRun(store, run, 'interrupted', 'usage-limit');
    return run;
  });
  moveTicket(store, { tracker: REPO, key: '13' }, 'triage', 'ended');
  expect(forgetPlan(store)).toEqual({ known: 0, waited: 1 });
  expect(Date.parse(runOf(store, waiting[0]!)!.waitsUntil!)).toBeLessThanOrEqual(Date.now());
});

describe('what is known a moment ago', () => {
  test('counts only when every limit that was read is known and was read since', () => {
    const store = ready();
    const minutes = (n: number) => n * 60_000;
    expect(isReadWithin(store, minutes(5), NOW)).toBe(false);
    recordPlan(store, { five_hour: { used: 1, resetsAt: at(1) }, weekly: { used: 1, resetsAt: at(50) } }, NOW);
    expect(isReadWithin(store, minutes(5), NOW + minutes(4))).toBe(true);
    expect(isReadWithin(store, minutes(5), NOW + minutes(6))).toBe(false);
    recordPlan(store, { weekly: { used: 1, resetsAt: at(50) } }, NOW + HOUR);
    expect(isReadWithin(store, minutes(5), NOW + HOUR)).toBe(false);
  });

  test('is forgotten when the developer asks, and the count of runs is not', () => {
    const store = ready();
    recordPlan(store, { weekly: { used: 100, resetsAt: at(50) } }, NOW);
    runs(store, 3, 1);
    expect(forgetPlan(store)).toEqual({ known: 1, waited: 0 });
    expect(hold(store)).toBeUndefined();
    expect(wasEverRead(store)).toBe(false);
    expect(runsToday(store, NOW)).toBe(3);
  });
});
