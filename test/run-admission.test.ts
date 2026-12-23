// The check before a run (spec run-admission), on the state store alone. Ids and keys are made up.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { DEFAULT_BUDGET, DEFAULT_LIMITS, type Limits } from '../src/config/machine.ts';
import { exec } from '../src/exec.ts';
import { layoutOf } from '../src/layout.ts';
import { admitRun } from '../src/state/admission.ts';
import { countsOf, pauseOf, resume } from '../src/state/breaker.ts';
import { announceComment, confirmComment } from '../src/state/comments.ts';
import { eventsOf, type NewEvent, newEvents, recordEvent } from '../src/state/events.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { recordPlan } from '../src/state/plan.ts';
import { endRun, latestRun, routeIn, runningRuns, runOf, setWait } from '../src/state/runs.ts';
import { tempDir } from './helpers.ts';

/** What a run admitted here would be. */
const RUN = { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET };

setDefaultTimeout(30_000);

const TICKET = { tracker: 'github.com/acme/webshop', key: '12' };
const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const event = (key: string, more: Partial<NewEvent> = {}): NewEvent => ({
  tracker: TICKET.tracker, key, ticket: TICKET, thread: '12', kind: 'comment', actor: 501, happenedAt: '2026-01-05T08:00:01Z', via: 'comment', ...more,
});

function ready(): { home: string; store: Store } {
  const home = tempDir();
  const store = openStore(layoutOf(home));
  recordTicket(store, TICKET);
  return { home, store };
}

/** The id of the event with this key. */
const idOf = (store: Store, key: string) => eventsOf(store, TICKET).find(event => event.key === key)!.id;

describe('an event starts at most one run', () => {
  test('admitted once, then refused as handled, and the event is done', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    expect(admitRun(store, id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: true, event: { state: 'done' } });
    expect(admitRun(store, id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'handled' });
    expect(newEvents(store)).toEqual([]);
  });

  test('two processes, one run: of two that ask at the same moment, exactly one is admitted', async () => {
    const { home, store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    const src = join(import.meta.dir, '..', 'src');
    const moment = Date.now() + 800;
    const script = `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '${src}/config/machine.ts';
      const store = openStore(layoutOf(${JSON.stringify(home)}));
      while (Date.now() < ${moment}) {}
      const result = admitRun(store, ${id}, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET });
      console.log(result.admitted ? 'admitted' : result.why);`;
    const answers = await Promise.all([0, 1].map(() => exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 })));
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['admitted', 'handled']);
  });

  test('an event that is not recorded is an error', () => {
    const { store } = ready();
    expect(() => admitRun(store, 999, DEFAULT_LIMITS, RUN)).toThrow('no event 999');
  });
});

describe('whose a comment is, checked before the run', () => {
  test('recognised between the poller and the run: refused, and set aside', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    // Recognised by the confirm, which also sets the event aside: the check finds it handled.
    confirmComment(store, announced, 'comment-6001');
    expect(admitRun(store, idOf(store, 'comment-6001'), DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'handled', event: { state: 'set-aside' } });
  });

  test('a comment known as own whose event is still new: the check itself refuses it and sets it aside', () => {
    const { store } = ready();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6001');
    // An event recorded after the confirm, as a poller of another version or a mistake might.
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    expect(admitRun(store, idOf(store, 'comment-6001'), DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'own', event: { state: 'set-aside' } });
    expect(eventsOf(store, TICKET)[0]!.state).toBe('set-aside');
  });

  test('an approval that a comment caused is refused the same way, whatever its key', () => {
    const { store } = ready();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('ok') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6002');
    recordEvent(store, event('approval-comment-6002', { kind: 'approval', comment: 'comment-6002', commit: 'a'.repeat(40) }));
    expect(admitRun(store, idOf(store, 'approval-comment-6002'), DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'own' });
  });

  test('control: a comment of the developer is admitted', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6003', { comment: 'comment-6003' }));
    expect(admitRun(store, idOf(store, 'comment-6003'), DEFAULT_LIMITS, RUN).admitted).toBe(true);
  });
});

describe('a paused ticket admits nothing', () => {
  const limits: Limits = { runs: { hour: 1, day: 20 }, comments: { hour: 10, day: 40 } };

  test('over the limit: not admitted, the ticket paused, and the event still new after resume', () => {
    const { store } = ready();
    recordEvent(store, event('comment-1', { comment: 'comment-1' }));
    recordEvent(store, event('comment-2', { comment: 'comment-2' }));
    expect(admitRun(store, idOf(store, 'comment-1'), limits, RUN).admitted).toBe(true);
    const second = admitRun(store, idOf(store, 'comment-2'), limits, RUN);
    expect(second).toMatchObject({ admitted: false, why: 'paused', event: { state: 'new' } });
    expect(pauseOf(store, TICKET)?.reason).toBe('runs');
    // Paused, nothing is admitted, and the event waits.
    expect(admitRun(store, idOf(store, 'comment-2'), limits, RUN)).toMatchObject({ admitted: false, why: 'paused' });
    expect(resume(store, TICKET)).toEqual({ wasPaused: true, waiting: 1 });
    expect(newEvents(store).map(({ key }) => key)).toEqual(['comment-2']);
    expect(admitRun(store, idOf(store, 'comment-2'), limits, RUN).admitted).toBe(true);
  });

  test('the defaults: five runs an hour', () => {
    const { store } = ready();
    for (let n = 1; n <= 6; n++) recordEvent(store, event(`comment-${n}`, { comment: `comment-${n}` }));
    const results = newEvents(store).map(({ id }) => admitRun(store, id, DEFAULT_LIMITS, RUN).admitted);
    expect(results).toEqual([true, true, true, true, true, false]);
  });
});

const OTHER = { tracker: 'github.com/acme/webshop', key: '14' };

describe('the run is recorded with the admission', () => {
  test('an admitted event has its run, running, with its workflow and event', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    const admission = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'story', parallel: 5, budget: DEFAULT_BUDGET });
    if (!admission.admitted) throw new Error('not admitted');
    expect(runOf(store, admission.run)).toMatchObject({ ticket: TICKET, event: id, workflow: 'story', state: 'running' });
  });

  test('a refused event records no run', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    admitRun(store, id, DEFAULT_LIMITS, RUN);
    expect(admitRun(store, id, DEFAULT_LIMITS, RUN)).toMatchObject({ why: 'handled' });
    expect(runningRuns(store)).toHaveLength(1);
  });

  test('killed right after the admission: the run is in the state', async () => {
    const { home, store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    const src = join(import.meta.dir, '..', 'src');
    const script = `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '${src}/config/machine.ts';
      admitRun(openStore(layoutOf(${JSON.stringify(home)})), ${id}, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET });
      process.kill(process.pid, 'SIGKILL');`;
    const result = await exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 });
    expect(result.code).not.toBe(0);
    expect(latestRun(store, TICKET)).toMatchObject({ event: id, state: 'running' });
  });
});

describe('the parallel limit is part of the admission', () => {
  test('full: not admitted, the event is still new, and nothing is counted', () => {
    const { store } = ready();
    recordTicket(store, OTHER);
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    recordEvent(store, event('comment-6002', { comment: 'comment-6002', ticket: OTHER, thread: '14' }));
    // One hour allows one run: a counted refusal would pause the other ticket.
    const limits: Limits = { runs: { hour: 1, day: 1 }, comments: DEFAULT_LIMITS.comments };
    expect(admitRun(store, idOf(store, 'comment-6001'), limits, { workflow: 'bugfix', parallel: 1, budget: DEFAULT_BUDGET }).admitted).toBe(true);
    const other = eventsOf(store, OTHER)[0]!.id;
    expect(admitRun(store, other, limits, { workflow: 'bugfix', parallel: 1, budget: DEFAULT_BUDGET })).toMatchObject({ admitted: false, why: 'full', parallel: 1, event: { state: 'new' } });
    expect(newEvents(store).map(({ id }) => id)).toEqual([other]);
    expect(pauseOf(store, OTHER)).toBeUndefined();
    expect(latestRun(store, OTHER)).toBeUndefined();
    // Once the first run ended, the place is free, and the event was not counted before.
    endRun(store, runningRuns(store)[0]!.id, 'succeeded');
    expect(admitRun(store, other, limits, { workflow: 'bugfix', parallel: 1, budget: DEFAULT_BUDGET }).admitted).toBe(true);
  });

  test('two processes at the last free place: one run, and one full', async () => {
    const { home, store } = ready();
    recordTicket(store, OTHER);
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    recordEvent(store, event('comment-6002', { comment: 'comment-6002', ticket: OTHER, thread: '14' }));
    const ids = [idOf(store, 'comment-6001'), eventsOf(store, OTHER)[0]!.id];
    const src = join(import.meta.dir, '..', 'src');
    const moment = Date.now() + 800;
    const script = (id: number) => `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '${src}/config/machine.ts';
      const store = openStore(layoutOf(${JSON.stringify(home)}));
      while (Date.now() < ${moment}) {}
      const result = admitRun(store, ${id}, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 1, budget: DEFAULT_BUDGET });
      console.log(result.admitted ? 'admitted' : result.why);`;
    const answers = await Promise.all(ids.map(id => exec(process.execPath, ['--no-env-file', '-e', script(id)], { cwd: '/', env: {}, timeoutMs: 20_000 })));
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['admitted', 'full']);
    expect(runningRuns(store)).toHaveLength(1);
  });
});

describe('a run is continued at most once', () => {
  /** A trigger admitted for triage, whose run ended as `end` says. */
  function triaged(end: (store: Store, run: number) => void) {
    const { home, store } = ready();
    recordEvent(store, event('triggered-7001', { kind: 'triggered', via: 'label' }));
    const id = idOf(store, 'triggered-7001');
    const admission = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET });
    if (!admission.admitted) throw new Error('not admitted');
    end(store, admission.run);
    return { home, store, id, run: admission.run };
  }
  const routed = (workflow: string) => (store: Store, run: number) => endRun(store, run, 'succeeded', undefined, db => routeIn(db, run, workflow, 'triage'));

  test('the routed workflow: admitted again once, and a third ask is refused as handled', () => {
    const { store, id, run } = triaged(routed('bugfix'));
    const second = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET, continues: run });
    expect(second).toMatchObject({ admitted: true, event: { state: 'done' } });
    if (!second.admitted) return;
    expect(runOf(store, second.run)).toMatchObject({ workflow: 'bugfix', continues: run, state: 'running' });
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET, continues: run })).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('another workflow than the routed one is refused as handled', () => {
    const { store, id, run } = triaged(routed('bugfix'));
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'story', parallel: 5, budget: DEFAULT_BUDGET, continues: run })).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('after Ctrl-C, after a kill and after an update: admitted again for the same workflow', () => {
    for (const [outcome, reason] of [['cancelled', 'stopped'], ['interrupted', 'left-behind'], ['refused', 'update']] as const) {
      const { store, id, run } = triaged((store, run) => endRun(store, run, outcome, reason));
      expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'story', parallel: 5, budget: DEFAULT_BUDGET, continues: run })).toMatchObject({ admitted: false, why: 'handled' });
      expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: run }).admitted).toBe(true);
    }
  });

  test('a run that failed, was cancelled by a person, or succeeded without routing is not continued', () => {
    for (const end of [(store: Store, run: number) => endRun(store, run, 'failed'), (store: Store, run: number) => endRun(store, run, 'cancelled'), (store: Store, run: number) => endRun(store, run, 'succeeded'), (store: Store, run: number) => endRun(store, run, 'refused', 'not-approved')]) {
      const { store, id, run } = triaged(end);
      expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: run })).toMatchObject({ admitted: false, why: 'handled' });
    }
  });

  test('a run that is still running, or is not the latest of its event, or of another event, is not continued', () => {
    const { store } = ready();
    recordEvent(store, event('triggered-7001', { kind: 'triggered', via: 'label' }));
    const id = idOf(store, 'triggered-7001');
    const first = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET });
    if (!first.admitted) throw new Error('not admitted');
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: first.run })).toMatchObject({ admitted: false, why: 'handled' });
    endRun(store, first.run, 'cancelled', 'stopped');
    const second = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: first.run });
    if (!second.admitted) throw new Error('not admitted');
    endRun(store, second.run, 'cancelled', 'stopped');
    // The first is no longer the latest; the second can be continued, once.
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: first.run })).toMatchObject({ admitted: false, why: 'handled' });
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: second.run }).admitted).toBe(true);
    recordEvent(store, event('comment-6009', { comment: 'comment-6009' }));
    expect(admitRun(store, idOf(store, 'comment-6009'), DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, continues: second.run })).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('a new event cannot be continued, and an event that a comment of the factory caused is not continued', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6001', { comment: 'comment-6001' }));
    const id = idOf(store, 'comment-6001');
    const first = admitRun(store, id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET });
    if (!first.admitted) throw new Error('not admitted');
    endRun(store, first.run, 'succeeded', undefined, db => routeIn(db, first.run, 'bugfix', 'triage'));
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6001');
    expect(admitRun(store, id, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET, continues: first.run })).toMatchObject({ admitted: false, why: 'own', event: { state: 'done' } });
  });

  test('continuing counts: over the limits it is not admitted, and the ticket is paused', () => {
    const { store, id, run } = triaged(routed('bugfix'));
    const limits: Limits = { runs: { hour: 1, day: 1 }, comments: DEFAULT_LIMITS.comments };
    expect(admitRun(store, id, limits, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET, continues: run })).toMatchObject({ admitted: false, why: 'paused' });
    expect(pauseOf(store, TICKET)).toBeDefined();
  });

  test('two processes continue the same run: one is admitted', async () => {
    const { home, store, id, run } = triaged(routed('bugfix'));
    const src = join(import.meta.dir, '..', 'src');
    const moment = Date.now() + 800;
    const script = `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '${src}/config/machine.ts';
      const store = openStore(layoutOf(${JSON.stringify(home)}));
      while (Date.now() < ${moment}) {}
      const result = admitRun(store, ${id}, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: DEFAULT_BUDGET, continues: ${run} });
      console.log(result.admitted ? 'admitted' : result.why);`;
    const answers = await Promise.all([0, 1].map(() => exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: {}, timeoutMs: 20_000 })));
    expect(answers.map(({ stdout }) => stdout.trim()).sort()).toEqual(['admitted', 'handled']);
    expect(runningRuns(store)).toHaveLength(1);
  });
});

describe('one admission covers earlier waiting comments', () => {
  test('two answers: both are done, and one run is counted', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6041', { comment: 'comment-6041' }));
    recordEvent(store, event('comment-6042', { comment: 'comment-6042' }));
    const [first, second] = [idOf(store, 'comment-6041'), idOf(store, 'comment-6042')];
    expect(admitRun(store, second, DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, covers: [first] }).admitted).toBe(true);
    expect(eventsOf(store, TICKET).map(({ state }) => state)).toEqual(['done', 'done']);
    const limits: Limits = { runs: { hour: 1, day: 1 }, comments: DEFAULT_LIMITS.comments };
    recordEvent(store, event('comment-6043', { comment: 'comment-6043' }));
    expect(admitRun(store, idOf(store, 'comment-6043'), limits, RUN)).toMatchObject({ admitted: false, why: 'paused' });
  });

  test('a covered comment that is the factory\'s own is set aside, not done', () => {
    const { store } = ready();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(store, announced);
    confirmComment(store, announced, 'comment-6041');
    // Recorded after the confirm, as a poller of another version or a mistake might: still new.
    recordEvent(store, event('comment-6041', { comment: 'comment-6041' }));
    recordEvent(store, event('comment-6042', { comment: 'comment-6042' }));
    expect(admitRun(store, idOf(store, 'comment-6042'), DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, covers: [idOf(store, 'comment-6041')] }).admitted).toBe(true);
    expect(eventsOf(store, TICKET).map(({ key, state }) => [key, state])).toEqual([['comment-6041', 'set-aside'], ['comment-6042', 'done']]);
  });

  test('events of another ticket, of another kind, or not new, and nothing when the admission is refused, are left as they are', () => {
    const { store } = ready();
    recordTicket(store, OTHER);
    recordEvent(store, event('comment-6041', { comment: 'comment-6041', ticket: OTHER, thread: '14' }));
    recordEvent(store, event('approval-label-6043', { kind: 'approval', via: 'label' }));
    recordEvent(store, event('comment-6044', { comment: 'comment-6044' }));
    recordEvent(store, event('comment-6042', { comment: 'comment-6042' }));
    const covers = [eventsOf(store, OTHER)[0]!.id, idOf(store, 'approval-label-6043'), idOf(store, 'comment-6044')];
    expect(admitRun(store, idOf(store, 'comment-6042'), DEFAULT_LIMITS, { workflow: 'triage', parallel: 0, budget: DEFAULT_BUDGET, covers })).toMatchObject({ admitted: false, why: 'full' });
    expect(newEvents(store)).toHaveLength(4);
    expect(admitRun(store, idOf(store, 'comment-6042'), DEFAULT_LIMITS, { workflow: 'triage', parallel: 5, budget: DEFAULT_BUDGET, covers })).toMatchObject({ admitted: true });
    expect(eventsOf(store, OTHER)[0]!.state).toBe('new');
    expect(eventsOf(store, TICKET).map(({ key, state }) => [key, state])).toEqual([['approval-label-6043', 'new'], ['comment-6044', 'done'], ['comment-6042', 'done']]);
  });
});

describe('the budget is part of the admission', () => {
  const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

  test('held: not admitted, the limit and its reset are told, the event is still new, and nothing is counted for the ticket', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6101', { comment: 'comment-6101' }));
    const id = idOf(store, 'comment-6101');
    const until = inHours(50);
    recordPlan(store, { weekly: { used: 80, resetsAt: until } });
    expect(admitRun(store, id, DEFAULT_LIMITS, RUN)).toMatchObject({ admitted: false, why: 'held', hold: { for: 'weekly', until }, event: { state: 'new' } });
    expect(latestRun(store, TICKET)).toBeUndefined();
    expect(countsOf(store, TICKET).run).toEqual({ hour: 0, day: 0 });
  });

  test('two processes, one run left under the cap: of two that ask for different tickets, exactly one is admitted', async () => {
    const { home, store } = ready();
    const other = { tracker: TICKET.tracker, key: '13' };
    recordTicket(store, other);
    recordEvent(store, event('comment-6110', { comment: 'comment-6110' }));
    recordEvent(store, event('comment-6111', { comment: 'comment-6111' }));
    recordEvent(store, event('comment-6112', { comment: 'comment-6112', ticket: other, thread: '13' }));
    const first = admitRun(store, idOf(store, 'comment-6110'), DEFAULT_LIMITS, RUN);
    if (!first.admitted) throw new Error('not admitted');
    endRun(store, first.run, 'succeeded');
    const ids = [idOf(store, 'comment-6111'), eventsOf(store, other)[0]!.id];
    const src = join(import.meta.dir, '..', 'src');
    const moment = Date.now() + 800;
    const results = await Promise.all(ids.map(id => exec(process.execPath, ['--no-env-file', '-e', `
      import { layoutOf } from '${src}/layout.ts';
      import { openStore } from '${src}/state/store.ts';
      import { admitRun } from '${src}/state/admission.ts';
      import { DEFAULT_LIMITS } from '${src}/config/machine.ts';
      const store = openStore(layoutOf(${JSON.stringify(home)}));
      while (Date.now() < ${moment}) {}
      const result = admitRun(store, ${id}, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: { fiveHour: 80, weekly: 80, runs: 2 } });
      console.log(result.admitted ? 'admitted' : result.why);`], { cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 20_000 })));
    expect(results.map(({ stdout, stderr }) => stdout.trim() || stderr).sort()).toEqual(['admitted', 'held']);
  });

  test('a run that met a limit is admitted again after its wait, for the same workflow, once', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6120', { comment: 'comment-6120' }));
    const id = idOf(store, 'comment-6120');
    const first = admitRun(store, id, DEFAULT_LIMITS, RUN);
    if (!first.admitted) throw new Error('not admitted');
    const until = inHours(1);
    setWait(store, first.run, until);
    endRun(store, first.run, 'interrupted', 'usage-limit');
    const again = { ...RUN, continues: first.run };
    expect(admitRun(store, id, DEFAULT_LIMITS, again)).toMatchObject({ admitted: false, why: 'held', hold: { for: 'run', until } });
    // Only that run waits.
    recordEvent(store, event('comment-6121', { comment: 'comment-6121' }));
    expect(admitRun(store, idOf(store, 'comment-6121'), DEFAULT_LIMITS, RUN).admitted).toBe(true);
    store.transaction(db => db.run('UPDATE run SET waits_until = ? WHERE id = ?', [inHours(-1), first.run]));
    expect(admitRun(store, id, DEFAULT_LIMITS, { ...again, workflow: 'story' })).toMatchObject({ admitted: false, why: 'handled' });
    expect(admitRun(store, id, DEFAULT_LIMITS, again).admitted).toBe(true);
    expect(admitRun(store, id, DEFAULT_LIMITS, again)).toMatchObject({ admitted: false, why: 'handled' });
  });

  test('a holder that was killed after the limit was met: left behind, and not continued before the reset', () => {
    const { store } = ready();
    recordEvent(store, event('comment-6130', { comment: 'comment-6130' }));
    const id = idOf(store, 'comment-6130');
    const first = admitRun(store, id, DEFAULT_LIMITS, RUN);
    if (!first.admitted) throw new Error('not admitted');
    setWait(store, first.run, inHours(1));
    endRun(store, first.run, 'interrupted', 'left-behind');
    expect(admitRun(store, id, DEFAULT_LIMITS, { ...RUN, continues: first.run })).toMatchObject({ admitted: false, why: 'held', hold: { for: 'run' } });
  });
});
