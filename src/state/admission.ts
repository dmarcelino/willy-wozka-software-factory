import type { Database } from 'bun:sqlite';
import type { Budget, Limits } from '../config/machine.ts';
import { countIn, type Paused } from './breaker.ts';
import { isOwnIn } from './comments.ts';
import { eventIn, finishEventIn, type RecordedEvent, setAsideIn } from './events.ts';
import { type Hold, holdIn } from './plan.ts';
import { isContinuedIn, latestRunOfEventIn, mayContinue, recordRunIn, runIn, runningCountIn } from './runs.ts';
import type { Store } from './store.ts';
import { ticketId } from './tickets.ts';

// The check before a run: docs/state.md. The engine (docs/engine.md) asks here before every run. The check, the count
// for the circuit breaker, marking the event done and recording the run are one transaction, so no event starts two
// runs and no two runs take the last free place or the last run under the cap, also not from two processes.

export type Admission =
  | { admitted: true; event: RecordedEvent; run: number }
  /** Done or set aside already: nothing to do. */
  | { admitted: false; why: 'handled'; event: RecordedEvent }
  /** A comment of the factory's own caused it. It is set aside now. */
  | { admitted: false; why: 'own'; event: RecordedEvent }
  /** The ticket is paused, or this run would go over a limit and paused it. The event stays new. */
  | { admitted: false; why: 'paused'; event: RecordedEvent; paused: Paused }
  /** The budget holds runs, or this one waits for a limit of its own. Nothing was counted, and the event stays as it was. */
  | { admitted: false; why: 'held'; event: RecordedEvent; hold: Hold }
  /** As many runs as the machine allows at a time are running. Nothing was counted, and the event stays new. */
  | { admitted: false; why: 'full'; event: RecordedEvent; parallel: number };

/** What the run would be: its workflow, how many runs may be active at a time on the machine, and what its budget is. */
export interface RunWish {
  workflow: string;
  parallel: number;
  budget: Budget;
  /**
   * The run of the same event that this one continues: a triage that routed the ticket to `workflow`, or a run of it
   * that ended because the factory stopped, was killed, an update began or it met a limit of the Claude plan. Each run is continued at most once.
   */
  continues?: number | undefined;
  /** Earlier comment and review events of the same ticket that this run covers: done with it, or set aside when the factory's own. */
  covers?: readonly number[] | undefined;
}

/**
 * Admits an event for a run and records the run as running, or says why not. The limits, `parallel` and
 * `budget` are those of the machine configuration, read just before.
 */
export function admitRun(store: Store, eventId: number, limits: Limits, { workflow, parallel, budget, continues, covers = [] }: RunWish): Admission {
  return store.transaction(db => {
    const event = eventIn(db, eventId);
    if (event === undefined) throw new Error(`There is no event ${eventId}, so no run was admitted`);
    if (continues === undefined ? event.state !== 'new' : !continuable(db, eventId, event.state, continues, workflow)) return { admitted: false, why: 'handled', event };
    // Which comment caused it is in the event, never read from its key.
    if (event.comment !== undefined && isOwnIn(db, event.tracker, event.comment)) {
      setAsideIn(db, eventId);
      return { admitted: false, why: 'own', event: { ...event, state: event.state === 'new' ? 'set-aside' : event.state } };
    }
    const hold = holdIn(db, budget, continues === undefined ? {} : runIn(db, continues));
    if (hold !== undefined) return { admitted: false, why: 'held', event, hold };
    if (runningCountIn(db) >= parallel) return { admitted: false, why: 'full', event, parallel };
    const paused = countIn(db, event.ticket, 'run', limits);
    if (paused !== undefined) return { admitted: false, why: 'paused', event, paused };
    finishEventIn(db, eventId);
    const run = recordRunIn(db, event.ticket, eventId, workflow, continues);
    coverIn(db, eventId, covers);
    return { admitted: true, event: { ...event, state: 'done' }, run };
  });
}

/** Whether `run` may be continued for `workflow`: the latest run of the event, ended, continuable, and not continued yet. */
function continuable(db: Database, eventId: number, state: RecordedEvent['state'], run: number, workflow: string): boolean {
  if (state !== 'done') return false;
  const prior = runIn(db, run);
  if (prior === undefined || prior.event !== eventId || latestRunOfEventIn(db, eventId)?.id !== run) return false;
  return !isContinuedIn(db, run) && mayContinue(prior, workflow);
}

/** Marks the covered comment and review events done, or sets aside those that are the factory's own. Others are left as they are. */
function coverIn(db: Database, eventId: number, covers: readonly number[]): void {
  const ticket = ticketId(db, eventIn(db, eventId)!.ticket);
  for (const id of covers) {
    const covered = id === eventId ? undefined : eventIn(db, id);
    if (covered === undefined || covered.state !== 'new' || (covered.kind !== 'comment' && covered.kind !== 'review') || ticketId(db, covered.ticket) !== ticket) continue;
    if (covered.comment !== undefined && isOwnIn(db, covered.tracker, covered.comment)) setAsideIn(db, id);
    else finishEventIn(db, id);
  }
}
