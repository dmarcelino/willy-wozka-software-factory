import type { Limits } from '../config/machine.ts';
import { countIn, type Paused } from './breaker.ts';
import { isOwnIn } from './comments.ts';
import { eventIn, finishEventIn, type RecordedEvent, setAsideIn } from './events.ts';
import { recordRunIn, runningCountIn } from './runs.ts';
import type { Store } from './store.ts';

// The check before a run: docs/state.md. The engine (docs/engine.md) asks here before every run. The check, the count
// for the circuit breaker, marking the event done and recording the run are one transaction, so no event starts two
// runs and no two runs take the last free place, also not from two processes.

export type Admission =
  | { admitted: true; event: RecordedEvent; run: number }
  /** Done or set aside already: nothing to do. */
  | { admitted: false; why: 'handled'; event: RecordedEvent }
  /** A comment of the factory's own caused it. It is set aside now. */
  | { admitted: false; why: 'own'; event: RecordedEvent }
  /** The ticket is paused, or this run would go over a limit and paused it. The event stays new. */
  | { admitted: false; why: 'paused'; event: RecordedEvent; paused: Paused }
  /** As many runs as the machine allows at a time are running. Nothing was counted, and the event stays new. */
  | { admitted: false; why: 'full'; event: RecordedEvent; parallel: number };

/** What the run would be: its workflow, and how many runs may be active at a time on the machine. */
export interface RunWish {
  workflow: string;
  parallel: number;
}

/**
 * Admits an event for a run and records the run as running, or says why not. The limits and `parallel` are those of
 * the machine configuration, read just before.
 */
export function admitRun(store: Store, eventId: number, limits: Limits, { workflow, parallel }: RunWish): Admission {
  return store.transaction(db => {
    const event = eventIn(db, eventId);
    if (event === undefined) throw new Error(`There is no event ${eventId}, so no run was admitted`);
    if (event.state !== 'new') return { admitted: false, why: 'handled', event };
    // Which comment caused it is in the event, never read from its key.
    if (event.comment !== undefined && isOwnIn(db, event.tracker, event.comment)) {
      setAsideIn(db, eventId);
      return { admitted: false, why: 'own', event: { ...event, state: 'set-aside' } };
    }
    if (runningCountIn(db) >= parallel) return { admitted: false, why: 'full', event, parallel };
    const paused = countIn(db, event.ticket, 'run', limits);
    if (paused !== undefined) return { admitted: false, why: 'paused', event, paused };
    finishEventIn(db, eventId);
    const run = recordRunIn(db, event.ticket, eventId, workflow);
    return { admitted: true, event: { ...event, state: 'done' }, run };
  });
}
