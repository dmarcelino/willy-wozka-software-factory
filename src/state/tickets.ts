import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';

/** What a ticket is doing or waiting for. A new stage needs no new step in the store. */
export const STAGES = ['triage', 'questions', 'spec', 'spec-approval', 'build', 'review', 'ended'] as const;
export type Stage = (typeof STAGES)[number];

/** A ticket or a pull request: `github.com/acme/webshop` and `12`, or `acme.atlassian.net` and `PLAT-7`. */
export interface Ref {
  tracker: string;
  key: string;
}

/** A ticket in a line for the developer: `github.com/acme/webshop #12`, or `acme.atlassian.net PLAT-7`. */
export const lineName = ({ tracker, key }: Ref): string => (tracker.includes('/') ? `${tracker} #${key}` : `${tracker} ${key}`);

export interface Ticket extends Ref {
  stage: Stage;
  createdAt: string;
  /** When its stage last changed. */
  changedAt: string;
}

/** Records a ticket in the stage `triage`. One that is already there stays as it is. */
export function recordTicket(store: Store, ticket: Ref): Ticket {
  return store.transaction(db => recordTicketIn(db, ticket).ticket);
}

/** The same within a transaction. Says whether the ticket is new. */
export function recordTicketIn(db: Database, { tracker, key }: Ref): { ticket: Ticket; created: boolean } {
  const at = now();
  const { changes } = db.run("INSERT INTO ticket (tracker, key, stage, created_at, changed_at) VALUES (?, ?, 'triage', ?, ?) ON CONFLICT DO NOTHING", [tracker, key, at, at]);
  return { ticket: select(db, 'WHERE tracker = ? AND key = ?', [tracker, key])[0]!, created: changes === 1 };
}

/** The same as `findTicket`, within a transaction. */
export function findTicketIn(db: Database, { tracker, key }: Ref): Ticket | undefined {
  return select(db, 'WHERE tracker = ? AND key = ?', [tracker, key])[0];
}

export function findTicket(store: Store, { tracker, key }: Ref): Ticket | undefined {
  return store.transaction(db => select(db, 'WHERE tracker = ? AND key = ?', [tracker, key])[0]);
}

/** The tickets that have not ended, oldest first. */
export function openTickets(store: Store): Ticket[] {
  return store.transaction(db => select(db, "WHERE stage <> 'ended' ORDER BY id", []));
}

/** Every ticket, also those that have ended, oldest first. */
export function allTickets(store: Store): Ticket[] {
  return store.transaction(db => select(db, 'ORDER BY id', []));
}

/** Moves a ticket when it is still in the stage `from`. Returns whether it was. */
export function moveTicket(store: Store, ticket: Ref, from: Stage, to: Stage): boolean {
  return store.transaction(db => moveTicketIn(db, ticket, from, to));
}

/** The same within a transaction. */
export function moveTicketIn(db: Database, ticket: Ref, from: Stage, to: Stage): boolean {
  return db.run('UPDATE ticket SET stage = ?, changed_at = ? WHERE id = ? AND stage = ?', [to, now(), ticketId(db, ticket), from]).changes === 1;
}

/**
 * Forgets a ticket that has nothing yet, as if it had never been recorded, within a transaction. One that anything
 * refers to, such as a worktree or an event, is an error of the store, and stays.
 */
export function forgetTicketIn(db: Database, ticket: Ref): void {
  db.run('DELETE FROM ticket WHERE id = ?', [ticketId(db, ticket)]);
}

/** For records that belong to a ticket. Throws when the ticket is not recorded. */
export function ticketId(db: Database, { tracker, key }: Ref): number {
  const row = db.query<{ id: number }, [string, string]>('SELECT id FROM ticket WHERE tracker = ? AND key = ?').get(tracker, key);
  if (row === null) throw new Error(`Ticket ${key} of ${tracker} is not recorded`);
  return row.id;
}

function select(db: Database, where: string, values: string[]): Ticket[] {
  const rows = db.query<Ticket, string[]>(`SELECT tracker, key, stage, created_at AS createdAt, changed_at AS changedAt FROM ticket ${where}`).all(...values);
  for (const { tracker, key, stage } of rows) {
    if (!STAGES.includes(stage)) throw new Error(`Ticket ${key} of ${tracker} is in a stage this version does not know: ${stage}`);
  }
  return rows;
}
