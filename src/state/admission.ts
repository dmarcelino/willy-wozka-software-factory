import type { Limits } from '../config/machine.ts';
import { countIn, type Paused } from './breaker.ts';
import { isOwnIn } from './comments.ts';
import { eventIn, finishEventIn, type RecordedEvent, setAsideIn } from './events.ts';
import type { Store } from './store.ts';

// The check before a run: docs/state.md. Whatever starts a run for an event (piece 12) asks here first. The check, the
// count for the circuit breaker and marking the event done are one transaction, so no event starts two runs, also
// not from two processes.

export type Admission =
  | { admitted: true; event: RecordedEvent }
  /** Done or set aside already: nothing to do. */
  | { admitted: false; why: 'handled'; event: RecordedEvent }
  /** A comment of the factory's own caused it. It is set aside now. */
  | { admitted: false; why: 'own'; event: RecordedEvent }
  /** The ticket is paused, or this run would go over a limit and paused it. The event stays new. */
  | { admitted: false; why: 'paused'; event: RecordedEvent; paused: Paused };

/** Admits an event for a run, or says why not. The limits are those of the machine configuration, read just before. */
export function admitRun(store: Store, eventId: number, limits: Limits): Admission {
  return store.transaction(db => {
    const event = eventIn(db, eventId);
    if (event === undefined) throw new Error(`There is no event ${eventId}, so no run was admitted`);
    if (event.state !== 'new') return { admitted: false, why: 'handled', event };
    // Which comment caused it is in the event, never read from its key.
    if (event.comment !== undefined && isOwnIn(db, event.tracker, event.comment)) {
      setAsideIn(db, eventId);
      return { admitted: false, why: 'own', event: { ...event, state: 'set-aside' } };
    }
    const paused = countIn(db, event.ticket, 'run', limits);
    if (paused !== undefined) return { admitted: false, why: 'paused', event, paused };
    finishEventIn(db, eventId);
    return { admitted: true, event: { ...event, state: 'done' } };
  });
}
