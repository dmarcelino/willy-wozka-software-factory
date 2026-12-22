import type { Database } from 'bun:sqlite';
import type { Limits } from '../config/machine.ts';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

// The circuit breaker: docs/state.md. Per ticket, the runs the factory starts and the comments it is about to post are
// counted. One more than a limit allows pauses the ticket, and only `wozka resume` ends a pause. The limits come from
// the caller, who reads them from the machine configuration; the store reads no files.

/** What is counted. */
export type Counted = 'run' | 'comment';
/** What a ticket was paused for. */
export type PauseReason = 'runs' | 'comments';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const REASON: Record<Counted, PauseReason> = { run: 'runs', comment: 'comments' };

/** A run or comment was refused, because the ticket is paused or would go over a limit. */
export class Paused extends Error {
  constructor(
    readonly ticket: Ref,
    readonly reason: PauseReason,
    /** Whether this very call paused it. */
    readonly justNow: boolean,
    /** Said after the rest: why the notice of the pause was not posted. */
    readonly notice?: string | undefined
  ) {
    super(
      `Ticket ${ticket.key} of ${ticket.tracker} is paused: the factory ${reason === 'runs' ? 'started more runs' : 'posted more comments'} on it than the limits allow. ` +
        `Nothing more happens on it until the developer runs \`wozka resume ${ticket.tracker}/${ticket.key}\`.` +
        (notice === undefined ? '' : ` ${notice}`)
    );
  }
}

export interface Pause {
  reason: PauseReason;
  pausedAt: string;
  /** Whether the notice of this pause was claimed. */
  noticed: boolean;
}

/**
 * Counts one run or comment of a ticket within a transaction, or returns why not and counts nothing. One that would go
 * over a limit pauses the ticket. The caller lets its transaction end, so that the pause is kept, and does not do
 * what was refused.
 */
export function countIn(db: Database, ticket: Ref, what: Counted, limits: Limits, at = Date.now()): Paused | undefined {
  const id = ticketId(db, ticket);
  const row = rowOf(db, id);
  if (row?.reason) return new Paused(ticket, row.reason as PauseReason, false);
  const { hour, day } = what === 'run' ? limits.runs : limits.comments;
  const count = (window: number) => numberIn(db, id, what, window, at, row?.resumed_at);
  if (count(HOUR_MS) + 1 > hour || count(DAY_MS) + 1 > day) {
    const reason = REASON[what];
    db.run(
      `INSERT INTO pause (ticket_id, reason, paused_at, noticed_at) VALUES (?, ?, ?, NULL)
       ON CONFLICT (ticket_id) DO UPDATE SET reason = excluded.reason, paused_at = excluded.paused_at, noticed_at = NULL`,
      [id, reason, new Date(at).toISOString()]
    );
    return new Paused(ticket, reason, true);
  }
  db.run('INSERT INTO activity (ticket_id, kind, at) VALUES (?, ?, ?)', [id, what, new Date(at).toISOString()]);
  return undefined;
}

/** How many runs and comments of a ticket count now, in the last hour and the last day, as the limits count them. */
export function countsOf(store: Store, ticket: Ref, at = Date.now()): Record<Counted, { hour: number; day: number }> {
  return store.transaction(db => {
    const id = ticketId(db, ticket);
    const since = rowOf(db, id)?.resumed_at;
    const both = (what: Counted) => ({ hour: numberIn(db, id, what, HOUR_MS, at, since), day: numberIn(db, id, what, DAY_MS, at, since) });
    return { run: both('run'), comment: both('comment') };
  });
}

/** Within the window, and from the end of the last pause on, that moment itself included: the safe side. */
const numberIn = (db: Database, id: number, what: Counted, window: number, at: number, resumedAt: string | null | undefined): number =>
  db
    .query<{ n: number }, [number, string, string, string]>('SELECT count(*) AS n FROM activity WHERE ticket_id = ? AND kind = ? AND at > ? AND at >= ?')
    .get(id, what, new Date(at - window).toISOString(), resumedAt ?? '')!.n;

/** Counts one run or comment in a transaction of its own, or throws `Paused`. A pause it causes is kept. */
export function count(store: Store, ticket: Ref, what: Counted, limits: Limits, at = Date.now()): void {
  const paused = store.transaction(db => countIn(db, ticket, what, limits, at));
  if (paused !== undefined) throw paused;
}

/** The pause of a ticket, or undefined when it is not paused. */
export function pauseOf(store: Store, ticket: Ref): Pause | undefined {
  return store.transaction(db => pauseIn(db, ticketId(db, ticket)));
}

export function pauseIn(db: Database, id: number): Pause | undefined {
  const row = rowOf(db, id);
  if (!row?.reason) return undefined;
  return { reason: row.reason as PauseReason, pausedAt: row.paused_at!, noticed: row.noticed_at !== null };
}

/** The tickets that are paused, oldest pause first. */
export function pausedTickets(store: Store): (Pause & { ticket: Ref; id: number })[] {
  return store.transaction(db =>
    db
      .query<{ id: number; tracker: string; key: string }, []>(
        'SELECT ticket.id, ticket.tracker, ticket.key FROM pause JOIN ticket ON ticket.id = pause.ticket_id WHERE pause.reason IS NOT NULL ORDER BY pause.paused_at, ticket.id'
      )
      .all()
      .map(({ id, tracker, key }) => ({ ...pauseIn(db, id)!, ticket: { tracker, key }, id }))
  );
}

/**
 * Takes the claim on the notice of a ticket's pause. True once per pause; false when it is not paused or the claim was
 * taken already.
 */
export function claimNotice(store: Store, ticket: Ref): boolean {
  return store.transaction(
    db => db.run(`UPDATE pause SET noticed_at = ? WHERE ticket_id = ? AND reason IS NOT NULL AND noticed_at IS NULL`, [now(), ticketId(db, ticket)]).changes === 1
  );
}

/**
 * Ends the pause of a ticket. What was counted before no longer counts. Says whether it was paused, and how many of its
 * events wait.
 */
export function resume(store: Store, ticket: Ref): { wasPaused: boolean; waiting: number } {
  return store.transaction(db => {
    const id = ticketId(db, ticket);
    const wasPaused = pauseIn(db, id) !== undefined;
    if (wasPaused) db.run('UPDATE pause SET reason = NULL, paused_at = NULL, noticed_at = NULL, resumed_at = ? WHERE ticket_id = ?', [now(), id]);
    const { n } = db.query<{ n: number }, [number]>("SELECT count(*) AS n FROM event WHERE ticket_id = ? AND state = 'new'").get(id)!;
    return { wasPaused, waiting: n };
  });
}

function rowOf(db: Database, id: number) {
  return db
    .query<{ reason: string | null; paused_at: string | null; noticed_at: string | null; resumed_at: string | null }, [number]>(
      'SELECT reason, paused_at, noticed_at, resumed_at FROM pause WHERE ticket_id = ?'
    )
    .get(id);
}
