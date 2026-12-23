// What the usage budget holds, and how a run that met a limit of the Claude plan goes on (specs ticket-dispatch and
// usage-budget), with the poller, the engine on the stand-ins and a dispatcher as `wozka watch` makes it. The figures are
// made up, and a reset passes by moving it back in the store. People: ana is the developer.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import type { Engine } from '../src/engine/engine.ts';
import { pausedTickets } from '../src/state/breaker.ts';
import { eventsOf } from '../src/state/events.ts';
import { limitReached, recordPlan } from '../src/state/plan.ts';
import { latestRun, runsOf, setWait } from '../src/state/runs.ts';
import type { Store } from '../src/state/store.ts';
import { findTicket, moveTicket, type Ref } from '../src/state/tickets.ts';
import { dispatchAt } from './dispatch-at.ts';
import { inHours } from './plan-at.ts';
import { pullAt } from './pull-at.ts';
import { REPO } from './ticket-factory.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);

const shown = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
/** The limits of the plan and the waits of runs are over. */
const reset = (store: Store) =>
  store.transaction(db => {
    db.run('UPDATE plan_limit SET resets_at = ?', [inHours(-0.01)]);
    db.run('UPDATE run SET waits_until = ? WHERE waits_until IS NOT NULL', [inHours(-0.01)]);
  });
const kinds = (store: Store, ref: Ref) => eventsOf(store, ref).map(({ kind, state }) => `${kind} ${state}`);

type At = Awaited<ReturnType<typeof dispatchAt>>;
const triggered = (at: At, title?: string) => {
  const made = at.issue(title);
  at.gitHub.act.label(made.number, 'wozka', 'ana');
  return made;
};
/** Lets the agent step of `workflow` stay busy, starts it at the next pass, and ends it at a limit as an agent step does. */
async function meets(at: At, ref: Ref, workflow: string, waits: (store: Store) => string): Promise<string> {
  const busy = at.mark(`busy-${workflow}`);
  if (workflow === 'triage') at.agent(`touch "${busy}"; sleep 60`);
  else at.step(workflow, `touch "${busy}"; sleep 60`);
  await at.start();
  await until(() => existsSync(busy));
  const wait = waits(at.store);
  setWait(at.store, latestRun(at.store, ref)!.id, wait);
  await at.dispatcher.settled();
  return wait;
}
const fiveHours = (store: Store) => limitReached(store, 'five_hour', inHours(2))!;

describe('while the budget holds runs', () => {
  test('ready after the reset: nothing starts, one line says why, and then the oldest start, as many as parallel allows', async () => {
    const at = await dispatchAt('parallel: 2\n');
    at.holding();
    const made = ['One', 'Two', 'Three'].map(title => triggered(at, title));
    const resetsAt = inHours(20);
    recordPlan(at.store, { five_hour: { used: 40, resetsAt: inHours(1) }, weekly: { used: 83, resetsAt } });
    await at.pass();
    await at.pass();
    for (const { ref } of made) expect([at.workflows(ref), kinds(at.store, ref)]).toEqual([[], ['triggered new']]);
    expect(at.err).toEqual([`No run starts until ${shown(resetsAt)}, because of the weekly limit of the Claude plan (budget.weekly). Runs that are at work go on, and the events wait.`]);
    expect([at.out, at.comments(made[0]!.number)]).toEqual([[], []]);
    reset(at.store);
    await at.start();
    await until(() => at.started(made[0]!.number) && at.started(made[1]!.number));
    expect(at.out[0]).toBe('Runs start again.');
    expect(at.workflows(made[2]!.ref)).toEqual([]);
    at.step('triage', 'exit 0');
    await Bun.write(at.mark('go'), '');
    await at.dispatcher.settled();
    await at.pass();
    expect(at.workflows(made[2]!.ref)).toHaveLength(1);
    expect([at.out, at.err].flat().filter(line => /^(No run starts|Runs start again)/.test(line))).toHaveLength(2);
  });

  test('the share is raised: the next pass starts what waited', async () => {
    const at = await dispatchAt();
    at.ask('1. Which page?');
    const { ref } = triggered(at);
    recordPlan(at.store, { five_hour: { used: 83, resetsAt: inHours(2) } });
    await at.pass();
    expect(at.workflows(ref)).toEqual([]);
    at.config('budget: { five_hour: 95 }\n');
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(1);
  });

  test('a close and a merge while runs are held: the tickets end, and nothing starts', async () => {
    const at = await dispatchAt();
    at.ask('1. Which page?');
    const [asked, closed] = [triggered(at, 'One'), triggered(at, 'Two')];
    await at.pass();
    moveTicket(at.store, asked.ref, 'questions', 'spec');
    recordPlan(at.store, { five_hour: { used: 90, resetsAt: inHours(2) } });
    at.gitHub.act.close(asked.number, 'ana');
    at.gitHub.act.close(closed.number, 'ana');
    await at.pass();
    for (const { ref } of [asked, closed]) expect([findTicket(at.store, ref)?.stage, at.workflows(ref).length]).toEqual(['ended', 1]);
  });

  test('a pull request while runs are held: its CI is not read, one that was merged ends, and after the reset its run starts', async () => {
    const at = await pullAt();
    const merged = await at.pull();
    at.trigger(merged.number);
    await at.pass();
    moveTicket(at.store, merged.ref, 'spec', 'review');
    // The control: for a start that is not held, CI was read.
    const readsOfCi = () => at.gitHub.requests.filter(line => /\/(check-runs|check-suites|status|statuses|actions)\b/.test(line)).length;
    expect(readsOfCi()).toBeGreaterThan(0);
    recordPlan(at.store, { weekly: { used: 100, resetsAt: inHours(30) } });
    const waiting = await at.pull({ head: 'deps/left-pad' });
    at.gitHub.ci.check(waiting.sha, { name: 'test', conclusion: 'failure' });
    at.trigger(waiting.number);
    at.gitHub.act.merge(merged.number, 'ana');
    at.gitHub.requests.length = 0;
    await at.pass();
    await at.pass();
    expect(at.stage(merged.ref)).toBe('ended');
    expect([at.workflows(waiting.ref), at.events(waiting.ref), readsOfCi()]).toEqual([[], ['new'], 0]);
    reset(at.store);
    await at.pass();
    expect(at.workflows(waiting.ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
  });

  test('the cap on runs: of two tickets one starts, the other waits without a pause, and starts once the first run is a day old', async () => {
    const at = await dispatchAt('budget: { runs: 1 }\n');
    at.ask('1. Which page?');
    const [one, two] = [triggered(at, 'One'), triggered(at, 'Two')];
    await at.pass();
    await at.pass();
    expect([at.workflows(one.ref).length, at.workflows(two.ref), kinds(at.store, two.ref)]).toEqual([1, [], ['triggered new']]);
    expect(pausedTickets(at.store)).toEqual([]);
    expect(at.err).toEqual([expect.stringMatching(/^No run starts until [-\d]+ [:\d]+ UTC, because of the cap on runs in 24 hours \(budget\.runs\)\./)]);
    at.store.transaction(db => db.run('UPDATE run SET started_at = ?', [inHours(-24.1)]));
    await at.pass();
    expect(at.workflows(two.ref)).toHaveLength(1);
  });

  test('a share reached after the dispatcher looked: the admission refuses, nothing is said for the ticket, and the event stays new', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { ref, number } = triggered(at);
    let late = true;
    const engine: Engine = {
      ...at.options.engine,
      start: request => {
        if (late) recordPlan(at.store, { five_hour: { used: 85, resetsAt: inHours(2) } });
        return at.options.engine.start(request);
      },
    };
    const dispatcher = at.dispatcherOf({ ...at.options, engine });
    await at.pass(dispatcher);
    expect([at.workflows(ref), kinds(at.store, ref), at.out, at.err, at.comments(number)]).toEqual([[], ['triggered new'], [], [], []]);
    // The same for work that a triage chose.
    late = false;
    reset(at.store);
    await at.pass(dispatcher);
    late = true;
    [at.out.length, at.err.length] = [0, 0];
    await at.pass(dispatcher);
    expect([at.workflows(ref).length, at.out, at.err]).toEqual([1, [], []]);
    late = false;
    reset(at.store);
    await at.pass(dispatcher);
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
  });
});

describe('a run that met a limit goes on by itself', () => {
  /** A ticket that triage routed to `bugfix`. */
  async function routed() {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = triggered(at);
    await at.pass();
    return { at, ...made, line: `${REPO} #${made.number}` };
  }

  test('after the reset: continued once for the same event, no other ticket starts before, and the ticket is told nothing', async () => {
    const { at, ref, number, line } = await routed();
    const told = at.comments(number).length;
    const wait = await meets(at, ref, 'bugfix', fiveHours);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'interrupted', reason: 'usage-limit', waitsUntil: wait });
    expect(at.out.at(-1)).toBe(`${line}: bugfix ended: it waits for the five-hour limit of the Claude plan, and goes on by itself after ${shown(wait)}`);
    expect(at.err).toEqual([]);
    const other = triggered(at, 'Other');
    at.gitHub.act.comment(number, 'Any news?', 'ana');
    await at.pass();
    await at.pass();
    expect([at.workflows(ref).length, at.workflows(other.ref).length, at.comments(number).length, at.err.length]).toEqual([2, 0, told, 1]);
    // `wozka watch` was not running at the reset: another dispatcher, as at its next start.
    at.step('bugfix', 'exit 0');
    reset(at.store);
    const next = at.dispatcherOf();
    await at.pass(next);
    await at.pass(next);
    const [triage, met, continued] = runsOf(at.store, ref);
    expect(continued).toMatchObject({ workflow: 'bugfix', state: 'succeeded', continues: met!.id, event: triage!.event });
    expect([at.workflows(ref).length, at.comments(number).length]).toEqual([3, told]);
    expect(at.workflows(other.ref).length).toBeGreaterThan(0);
  });

  test('stopped at the share, which is then raised: the run goes on at the next pass. Control: before that it does not', async () => {
    const { at, ref } = await routed();
    await meets(at, ref, 'bugfix', store => {
      const until = inHours(50);
      recordPlan(store, { weekly: { used: 85, resetsAt: until } });
      return until;
    });
    at.step('bugfix', 'exit 0');
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(2);
    at.config('budget: { weekly: 95 }\n');
    await at.pass();
    expect(at.workflows(ref).at(-1)).toEqual({ workflow: 'bugfix', state: 'succeeded' });
  });

  test('a triage: the ticket is not told that it did not finish, and triage is continued', async () => {
    const at = await dispatchAt();
    const { ref, number } = triggered(at);
    const wait = await meets(at, ref, 'triage', fiveHours);
    await at.pass();
    expect([at.workflows(ref), at.comments(number)]).toEqual([[{ workflow: 'triage', state: 'interrupted' }], []]);
    expect(at.out.at(-1)).toBe(`${REPO} #${number}: triage ended: it waits for the five-hour limit of the Claude plan, and goes on by itself after ${shown(wait)}`);
    expect([...at.err, ...at.said].filter(line => !line.startsWith('No run starts until'))).toEqual([]);
    at.answerWith('bugfix');
    reset(at.store);
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'succeeded', continues: 1, routedTo: 'bugfix' });
  });

  test('closed while it waits: the ticket ends at the next pass, and nothing is continued after the reset', async () => {
    const { at, ref, number } = await routed();
    await meets(at, ref, 'bugfix', fiveHours);
    at.gitHub.act.close(number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    reset(at.store);
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(2);
  });

  test('one ticket waits for a limit of its own: a comment starts nothing for it, another ticket starts, and it goes on after its wait', async () => {
    const at = await dispatchAt();
    const { ref, number } = triggered(at);
    const wait = await meets(at, ref, 'triage', () => inHours(0.25));
    expect(at.out.at(-1)).toBe(`${REPO} #${number}: triage ended: it waits for a limit of Claude, and goes on by itself after ${shown(wait)}`);
    at.ask('1. Which page?');
    const other = triggered(at, 'Other');
    at.gitHub.act.comment(number, 'It is the cart page', 'ana');
    await at.pass();
    expect([at.workflows(ref).length, kinds(at.store, ref).at(-1), at.workflows(other.ref).length]).toEqual([1, 'comment new', 1]);
    // No hold for the machine.
    expect(at.err).toEqual([]);
    reset(at.store);
    await at.pass();
    expect([at.workflows(ref).length, kinds(at.store, ref).at(-1)]).toEqual([2, 'comment done']);
  });
});
