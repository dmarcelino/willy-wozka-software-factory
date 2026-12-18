import type { Database } from 'bun:sqlite';
import { DEFAULT_LIMITS, type Limits } from '../config/machine.ts';
import { countIn } from './breaker.ts';
import { setAsideCausedBy } from './events.ts';
import { assertSha256, now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/** A comment that is about to be posted. */
export interface Announcement {
  ticket: Ref;
  /** Where it is posted: the ticket itself, or one of its pull requests. */
  thread: Ref;
  fingerprint: string;
}

/**
 * Records the fingerprint of a comment. Call it before posting. It counts for the circuit breaker, and throws `Paused`
 * and records nothing when the ticket is paused or the comment would go over a limit. Only the notice of a pause is
 * not counted, and is recorded while the ticket is paused.
 */
export function announceComment(store: Store, { ticket, thread, fingerprint }: Announcement, limits: Limits | 'notice' = DEFAULT_LIMITS): void {
  assertSha256(fingerprint);
  const paused = store.transaction(db => {
    const refused = limits === 'notice' ? undefined : countIn(db, ticket, 'comment', limits);
    // Refused, the transaction still ends normally: a pause that the count caused is kept.
    if (refused !== undefined) return refused;
    db.run('INSERT INTO announced_comment (ticket_id, tracker, key, fingerprint, announced_at) VALUES (?, ?, ?, ?, ?)', [
      ticketId(db, ticket), thread.tracker, thread.key, fingerprint, now(),
    ]);
    return undefined;
  });
  if (paused !== undefined) throw paused;
}

/**
 * Records the id of a comment that was posted. The id has to be unique within the thread's tracker. An event that the
 * poller made of the comment meanwhile, taking it for the developer's, is set aside in the same transaction.
 */
export function confirmComment(store: Store, { ticket, thread, fingerprint }: Announcement, commentId: string): void {
  assertSha256(fingerprint);
  store.transaction(db => {
    setAsideCausedBy(db, thread.tracker, commentId);
    // When it is known, it was seen before and has used up an announcement. One that is left is for another comment.
    if (isKnown(db, thread, commentId)) {
      db.run('UPDATE own_comment SET unconfirmed_key = NULL, unconfirmed_fingerprint = NULL WHERE tracker = ? AND comment_id = ?', [thread.tracker, commentId]);
      return;
    }
    takeAnnouncement(db, thread, fingerprint);
    addOwn(db, thread, commentId, ticketId(db, ticket));
  });
}

/**
 * When the comments announced in a thread were announced, of those neither confirmed, withdrawn nor seen: the factory
 * may be posting them, or was killed while it did. Oldest first, by this machine's clock.
 */
export function openAnnouncements(store: Store, { tracker, key }: Ref): string[] {
  return store.transaction(db =>
    db.query<{ at: string }, [string, string]>('SELECT announced_at AS at FROM announced_comment WHERE tracker = ? AND key = ? ORDER BY id').all(tracker, key).map(({ at }) => at)
  );
}

/** When the open announcements of this text in this thread were made, oldest first. Some: the step is repeated. */
export function pendingAnnouncements(store: Store, { tracker, key }: Ref, fingerprint: string): string[] {
  assertSha256(fingerprint);
  return store.transaction(db =>
    db
      .query<{ at: string }, [string, string, string]>('SELECT announced_at AS at FROM announced_comment WHERE tracker = ? AND key = ? AND fingerprint = ? ORDER BY id')
      .all(tracker, key, fingerprint)
      .map(({ at }) => at)
  );
}

/**
 * A comment with this text in this thread that the poller recognised by its fingerprint before a step confirmed it:
 * the step was killed after posting it, and is repeated. Its id, oldest first.
 */
export function seenUnconfirmed(store: Store, { tracker, key }: Ref, fingerprint: string): string | undefined {
  assertSha256(fingerprint);
  return store.transaction(
    db =>
      db
        .query<{ id: string }, [string, string, string]>(
          'SELECT comment_id AS id FROM own_comment WHERE tracker = ? AND unconfirmed_key = ? AND unconfirmed_fingerprint = ? ORDER BY rowid LIMIT 1'
        )
        .get(tracker, key, fingerprint)?.id
  );
}

/** Whether a comment, by the id the factory knows its own by, is the factory's, within a transaction. */
export function isOwnIn(db: Database, tracker: string, commentId: string): boolean {
  return db.query('SELECT 1 FROM own_comment WHERE tracker = ? AND comment_id = ?').get(tracker, commentId) !== null;
}

/** Forgets a comment that was certainly not posted. Call it once. */
export function withdrawComment(store: Store, { thread, fingerprint }: Announcement): void {
  assertSha256(fingerprint);
  store.transaction(db => takeAnnouncement(db, thread, fingerprint));
}

/**
 * Whether the factory posted this comment. Each announcement recognises one comment by its
 * fingerprint, and that comment is known by its id from then on.
 */
export function isOwnComment(store: Store, thread: Ref, comment: { id: string; fingerprint: string }): boolean {
  assertSha256(comment.fingerprint);
  return store.transaction(db => {
    if (isKnown(db, thread, comment.id)) return true;
    const ticket = takeAnnouncement(db, thread, comment.fingerprint);
    if (ticket === undefined) return false;
    addOwn(db, thread, comment.id, ticket, comment.fingerprint);
    return true;
  });
}

function isKnown(db: Database, { tracker }: Ref, commentId: string): boolean {
  return isOwnIn(db, tracker, commentId);
}

/** Removes one announcement and returns its ticket. Those with the same text in one thread are interchangeable. */
function takeAnnouncement(db: Database, { tracker, key }: Ref, fingerprint: string): number | undefined {
  return db
    .query<{ ticket_id: number }, [string, string, string]>(
      `DELETE FROM announced_comment
       WHERE id = (SELECT min(id) FROM announced_comment WHERE tracker = ? AND key = ? AND fingerprint = ?)
       RETURNING ticket_id`
    )
    .get(tracker, key, fingerprint)?.ticket_id;
}

/** With `seen`, the fingerprint it was recognised by, until a step confirms it. */
function addOwn(db: Database, { tracker, key }: Ref, commentId: string, ticket: number, seen?: string): void {
  db.run('INSERT INTO own_comment (tracker, comment_id, ticket_id, unconfirmed_key, unconfirmed_fingerprint) VALUES (?, ?, ?, ?, ?)', [
    tracker, commentId, ticket, seen === undefined ? null : key, seen ?? null,
  ]);
}
