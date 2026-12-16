import type { Database } from 'bun:sqlite';
import { assertSha256, now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/** A comment that is about to be posted. */
export interface Announcement {
  ticket: Ref;
  /** Where it is posted: the ticket itself, or one of its pull requests. */
  thread: Ref;
  fingerprint: string;
}

/** Records the fingerprint of a comment. Call it before posting. */
export function announceComment(store: Store, { ticket, thread, fingerprint }: Announcement): void {
  assertSha256(fingerprint);
  store.transaction(db =>
    db.run('INSERT INTO announced_comment (ticket_id, tracker, key, fingerprint, announced_at) VALUES (?, ?, ?, ?, ?)', [
      ticketId(db, ticket), thread.tracker, thread.key, fingerprint, now(),
    ])
  );
}

/** Records the id of a comment that was posted. The id has to be unique within the thread's tracker. */
export function confirmComment(store: Store, { ticket, thread, fingerprint }: Announcement, commentId: string): void {
  assertSha256(fingerprint);
  store.transaction(db => {
    // When it is known, it was seen before and has used up an announcement. One that is left is for another comment.
    if (isKnown(db, thread, commentId)) return;
    takeAnnouncement(db, thread, fingerprint);
    addOwn(db, thread, commentId, ticketId(db, ticket));
  });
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
    addOwn(db, thread, comment.id, ticket);
    return true;
  });
}

function isKnown(db: Database, { tracker }: Ref, commentId: string): boolean {
  return db.query('SELECT 1 FROM own_comment WHERE tracker = ? AND comment_id = ?').get(tracker, commentId) !== null;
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

function addOwn(db: Database, { tracker }: Ref, commentId: string, ticket: number): void {
  db.run('INSERT INTO own_comment (tracker, comment_id, ticket_id) VALUES (?, ?, ?)', [tracker, commentId, ticket]);
}
