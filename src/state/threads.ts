import type { Database } from 'bun:sqlite';
import { ISSUE_KEY, SITE } from '../jira/types.ts';
import { isJiraTicket } from './jira.ts';
import type { Store } from './store.ts';
import { findTicketIn, type Ref, type Ticket, ticketId } from './tickets.ts';

/**
 * The issues and pull requests of a ticket, in which the poller looks for comments, reviews, merges and closes. On
 * GitHub the tracker is the repo and the key the number, which issues and pull requests share. The issue of a Jira ticket
 * is its thread too, by the site and the ticket's key; its pull requests are on GitHub.
 */
export const THREAD_KINDS = ['issue', 'pull-request'] as const;
export type ThreadKind = (typeof THREAD_KINDS)[number];

/** How a pull request ended: merged, or closed without a merge. */
export type ThreadOutcome = 'merged' | 'closed';

export interface Thread extends Ref {
  ticket: Ticket;
  kind: ThreadKind;
  /** Until the poller sees it merged or closed. */
  open: boolean;
  /** How it ended. Unknown while it is open, for an issue, and for what ended before this was kept. Nothing may take it for merged then. */
  outcome?: ThreadOutcome | undefined;
  /**
   * From when the factory knows it, by GitHub's clock where GitHub said its time. What happened there before starts
   * nothing. Unknown for a thread recorded before this was kept: it counts from its ticket's trigger.
   */
  recordedAt?: string | undefined;
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;

/**
 * Records a thread of a ticket, known from `recordedAt`. Once is enough, and recording it again changes nothing, also
 * not when it was recorded; a thread of another ticket is refused and nothing changes.
 */
export function recordThread(store: Store, thread: Ref, ticket: Ref, kind: ThreadKind, recordedAt: string): void {
  store.transaction(db => recordThreadIn(db, thread, ticket, kind, recordedAt));
}

export function recordThreadIn(db: Database, { tracker, key }: Ref, ticket: Ref, kind: ThreadKind, recordedAt: string): void {
  assertThread({ tracker, key }, kind);
  if (!THREAD_KINDS.includes(kind)) throw new Error(`"${kind}" is not a kind of thread`);
  if (!TIME.test(recordedAt)) throw new Error('This is not a time, so the thread was not recorded');
  const id = ticketId(db, ticket);
  db.run('INSERT INTO thread (tracker, key, ticket_id, kind, open, recorded_at) VALUES (?, ?, ?, ?, 1, ?) ON CONFLICT DO NOTHING', [tracker, key, id, kind, recordedAt]);
  const owner = db.query<{ ticket_id: number }, [string, string]>('SELECT ticket_id FROM thread WHERE tracker = ? AND key = ?').get(tracker, key)!;
  if (owner.ticket_id !== id) throw new Error(`#${key} of ${tracker} belongs to another ticket, so it was not recorded for ticket ${ticket.key}`);
}

/** The thread and its ticket, or undefined when it belongs to none. */
export function findThread(store: Store, thread: Ref): Thread | undefined {
  return store.transaction(db => findThreadIn(db, thread));
}

export function findThreadIn(db: Database, { tracker, key }: Ref): Thread | undefined {
  const row = db
    .query<{ tracker: string; key: string; kind: ThreadKind; open: number; outcome: string | null; recorded_at: string | null; ticket_tracker: string; ticket_key: string }, [string, string]>(
      `SELECT thread.tracker, thread.key, thread.kind, thread.open, thread.outcome, thread.recorded_at, ticket.tracker AS ticket_tracker, ticket.key AS ticket_key
       FROM thread JOIN ticket ON ticket.id = thread.ticket_id WHERE thread.tracker = ? AND thread.key = ?`
    )
    .get(tracker, key);
  if (row === null) return undefined;
  return {
    tracker: row.tracker, key: row.key, kind: row.kind, open: row.open === 1, ticket: findTicketIn(db, { tracker: row.ticket_tracker, key: row.ticket_key })!,
    ...(row.open === 0 && (row.outcome === 'merged' || row.outcome === 'closed') && { outcome: row.outcome }),
    ...(row.recorded_at !== null && { recordedAt: row.recorded_at }),
  };
}

/** The threads of a ticket, the oldest first. */
export function threadsOf(store: Store, ticket: Ref): Thread[] {
  return store.transaction(db => {
    const rows = db.query<{ tracker: string; key: string }, [number]>('SELECT tracker, key FROM thread WHERE ticket_id = ? ORDER BY rowid').all(ticketId(db, ticket));
    return rows.map(row => findThreadIn(db, row)!);
  });
}

/** The open pull requests in a tracker whose ticket has not ended. */
export function openPullRequestsIn(store: Store, tracker: string): Thread[] {
  return store.transaction(db => {
    const rows = db
      .query<{ tracker: string; key: string }, [string]>(
        `SELECT thread.tracker, thread.key FROM thread JOIN ticket ON ticket.id = thread.ticket_id
         WHERE thread.tracker = ? AND thread.kind = 'pull-request' AND thread.open = 1 AND ticket.stage <> 'ended' ORDER BY thread.rowid`
      )
      .all(tracker);
    return rows.map(row => findThreadIn(db, row)!);
  });
}

/** Marks a thread as ended, with how when that is known, or as open again. */
export function setThreadOpen(db: Database, { tracker, key }: Ref, open: boolean, outcome?: ThreadOutcome | undefined): void {
  db.run('UPDATE thread SET open = ?, outcome = ? WHERE tracker = ? AND key = ?', [open ? 1 : 0, open ? null : (outcome ?? null), tracker, key]);
}

function assertThread({ tracker, key }: Ref, kind: ThreadKind): void {
  if (isJiraTicket({ tracker }) && kind === 'issue' && SITE.test(tracker.toLowerCase()) && ISSUE_KEY.test(key)) return;
  if (!/^[1-9]\d{0,9}$/.test(key) || !tracker.includes('/')) throw new Error('This is not an issue or a pull request of a repo, so it was not recorded');
}
