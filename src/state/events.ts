import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

// What the poller found: docs/poller.md. An event is recorded once, by a key made of GitHub's own ids, and stays new
// until whoever acts on it marks it done. The store holds no text: keys, ids, numbers, times, commits and tags.

export const EVENT_KINDS = ['triggered', 'comment', 'approval', 'review', 'merged', 'closed', 'ticket-closed'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface NewEvent {
  /** Such as `github.com/acme/webshop`. */
  tracker: string;
  /** Unique in the tracker, such as `comment-1234` or `approval-label-987`. */
  key: string;
  ticket: Ref;
  /** The issue or pull request it happened in, such as `12`. */
  thread: string;
  kind: EventKind;
  /** GitHub's id of whoever did it, when GitHub says. */
  actor: number | null;
  /** GitHub's time of it. */
  happenedAt: string;
  /** For an approval or a review: the commit it is for. */
  commit?: string | undefined;
}

export interface RecordedEvent extends NewEvent {
  id: number;
  state: 'new' | 'done';
  recordedAt: string;
}

const KEY = /^[a-z]+(?:-[a-z]+)*-[1-9]\d{0,18}$/;
const THREAD = /^[1-9]\d{0,9}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const LIST = /^(?:events|comments|reviews-[1-9]\d{0,9})$/;
const POSITION = /^(?:0|[1-9]\d{0,18}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)$/;
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{0,200}"$/;

/** Records an event within a transaction. Returns false, and changes nothing, when its key is known. */
export function recordEventIn(db: Database, event: NewEvent): boolean {
  assertEvent(event);
  const { tracker, key, ticket, thread, kind, actor, happenedAt, commit } = event;
  const { changes } = db.run(
    `INSERT INTO event (tracker, key, ticket_id, thread, kind, actor, happened_at, commit_id, state, recorded_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?) ON CONFLICT DO NOTHING`,
    [tracker, key, ticketId(db, ticket), thread, kind, actor, happenedAt, commit ?? null, now()]
  );
  return changes === 1;
}

export function recordEvent(store: Store, event: NewEvent): boolean {
  return store.transaction(db => recordEventIn(db, event));
}

/** Whether an event with this key is recorded. */
export function isKnownEvent(store: Store, tracker: string, key: string): boolean {
  return store.transaction(db => db.query('SELECT 1 FROM event WHERE tracker = ? AND key = ?').get(tracker, key) !== null);
}

/** The events that are not done, oldest first. */
export function newEvents(store: Store, limit = 100): RecordedEvent[] {
  return store.transaction(db => select(db, "WHERE event.state = 'new' ORDER BY event.id LIMIT ?", [limit]));
}

/** All events of a ticket, oldest first. */
export function eventsOf(store: Store, ticket: Ref): RecordedEvent[] {
  return store.transaction(db => select(db, 'WHERE event.ticket_id = ? ORDER BY event.id', [ticketId(db, ticket)]));
}

/** Marks an event done, within the transaction of what was done for it. Returns false when it was done already. */
export function finishEventIn(db: Database, id: number): boolean {
  return db.run("UPDATE event SET state = 'done' WHERE id = ? AND state = 'new'", [id]).changes === 1;
}

export function finishEvent(store: Store, id: number): boolean {
  return store.transaction(db => finishEventIn(db, id));
}

/** Where reading a list of GitHub stopped, and GitHub's tag of its last answer. */
export interface Feed {
  position: string;
  etag?: string | undefined;
  readAt: string;
}

export function feedOf(store: Store, tracker: string, list: string): Feed | undefined {
  return store.transaction(db => feedIn(db, tracker, list));
}

export function feedIn(db: Database, tracker: string, list: string): Feed | undefined {
  const row = db.query<{ position: string; etag: string | null; read_at: string }, [string, string]>('SELECT position, etag, read_at FROM feed WHERE tracker = ? AND list = ?').get(tracker, list);
  return row === null ? undefined : { position: row.position, etag: row.etag ?? undefined, readAt: row.read_at };
}

/** Keeps where reading stopped, within the transaction that records the events read up to there. */
export function keepFeedIn(db: Database, tracker: string, list: string, { position, etag }: { position: string; etag?: string | undefined }): void {
  if (!LIST.test(list) || !POSITION.test(position) || (etag !== undefined && !ETAG.test(etag))) throw new Error('This is not where a list of GitHub was read up to, so it was not recorded');
  db.run(
    `INSERT INTO feed (tracker, list, position, etag, read_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tracker, list) DO UPDATE SET position = excluded.position, etag = excluded.etag, read_at = excluded.read_at`,
    [tracker, list, position, etag ?? null, now()]
  );
}

/** Refuses anything that could be text of a ticket. Does not repeat what it got. */
function assertEvent({ key, thread, kind, actor, happenedAt, commit }: NewEvent): void {
  if (!KEY.test(key)) throw new Error('This is not the key of an event, so nothing was recorded');
  if (!THREAD.test(thread)) throw new Error('This is not the number of an issue or a pull request, so nothing was recorded');
  if (!EVENT_KINDS.includes(kind)) throw new Error('This is not a kind of event, so nothing was recorded');
  if (actor !== null && (!Number.isSafeInteger(actor) || actor < 1)) throw new Error('This is not the id of a person, so nothing was recorded');
  if (!TIME.test(happenedAt)) throw new Error('This is not a time of GitHub, so nothing was recorded');
  if (commit !== undefined && !COMMIT.test(commit)) throw new Error('This is not a commit, so nothing was recorded');
}

function select(db: Database, where: string, values: (string | number)[]): RecordedEvent[] {
  const rows = db
    .query<Record<string, any>, (string | number)[]>(
      `SELECT event.id, event.tracker, event.key, ticket.tracker AS ticket_tracker, ticket.key AS ticket_key, event.thread, event.kind, event.actor,
              event.happened_at, event.commit_id, event.state, event.recorded_at
       FROM event JOIN ticket ON ticket.id = event.ticket_id ${where}`
    )
    .all(...values);
  return rows.map(row => {
    if (!EVENT_KINDS.includes(row.kind)) throw new Error(`Event ${row.key} of ${row.tracker} is of a kind this version does not know: ${row.kind}`);
    return {
      id: row.id, tracker: row.tracker, key: row.key, ticket: { tracker: row.ticket_tracker, key: row.ticket_key }, thread: row.thread, kind: row.kind,
      actor: row.actor, happenedAt: row.happened_at, ...(row.commit_id !== null && { commit: row.commit_id }), state: row.state, recordedAt: row.recorded_at,
    };
  });
}
