import type { Database } from 'bun:sqlite';
import { DEFAULT_LIMITS, type Limits } from '../config/machine.ts';
import { countIn, type Paused } from './breaker.ts';
import { OWN_ID, setAsideCausedBy } from './events.ts';
import { assertSha256, now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/** A comment that is about to be posted. */
export interface Announcement {
  ticket: Ref;
  /** Where it is posted: the ticket itself, or one of its pull requests. */
  thread: Ref;
  fingerprint: string;
  /** GitHub's id of the app's account it is posted with. Undefined for the developer's, and always in Jira. */
  account?: number | undefined;
}

/**
 * An announcement that is not counted, and is recorded while the ticket is paused: the notice of a pause, the comments
 * of the close stage, and each reply or comment that was counted once (`countOnce`).
 */
export const UNCOUNTED = 'uncounted';

/**
 * Records the fingerprint of a comment. Call it before posting. It counts for the circuit breaker, and throws `Paused`
 * and records nothing when the ticket is paused or the comment would go over a limit, unless it is `UNCOUNTED`.
 */
export function announceComment(store: Store, { ticket, thread, fingerprint, account }: Announcement, limits: Limits | typeof UNCOUNTED = DEFAULT_LIMITS): void {
  assertSha256(fingerprint);
  if (account !== undefined && (!Number.isSafeInteger(account) || account < 1)) throw new Error('This is not the id of an account, so the comment was not recorded');
  const paused = store.transaction(db => {
    const refused = limits === UNCOUNTED ? undefined : countIn(db, ticket, 'comment', limits);
    // Refused, the transaction still ends normally: a pause that the count caused is kept.
    if (refused !== undefined) return refused;
    db.run('INSERT INTO announced_comment (ticket_id, tracker, key, fingerprint, announced_at, account) VALUES (?, ?, ?, ?, ?, ?)', [
      ticketId(db, ticket), thread.tracker, thread.key, fingerprint, now(), account ?? null,
    ]);
    return undefined;
  });
  if (paused !== undefined) throw paused;
}

/**
 * Records the id of a comment that was posted. The id has to be unique within the thread's tracker. An event that the
 * poller made of the comment meanwhile, taking it for the developer's, is set aside in the same transaction. With
 * `review`, the id of the review GitHub made for a reply in a review comment's thread is recorded with it, and the
 * events it caused are set aside too: one announcement, two ids.
 */
export function confirmComment(store: Store, { ticket, thread, fingerprint, account }: Announcement, commentId: string, review?: string): void {
  assertSha256(fingerprint);
  assertOwnId(commentId);
  if (review !== undefined && !/^review-[1-9]\d{0,18}$/.test(review)) throw new Error('This is not the id of a review, so it was not recorded');
  store.transaction(db => {
    setAsideCausedBy(db, thread.tracker, commentId);
    if (review !== undefined) {
      setAsideCausedBy(db, thread.tracker, review);
      if (!isKnown(db, thread, review)) addOwn(db, thread, review, ticketId(db, ticket));
    }
    // When it is known, it was seen before and has used up an announcement. One that is left is for another comment.
    if (isKnown(db, thread, commentId)) {
      db.run('UPDATE own_comment SET unconfirmed_key = NULL, unconfirmed_fingerprint = NULL WHERE tracker = ? AND comment_id = ?', [thread.tracker, commentId]);
      return;
    }
    takeAnnouncement(db, thread, fingerprint, account);
    addOwn(db, thread, commentId, ticketId(db, ticket));
  });
}

/**
 * Counts the replies of one `reply` step as one comment, once per content of its file: claims the notice `replies`
 * with that fingerprint in the transaction that counts. Returns false when the step was counted already, as for a step
 * repeated after a kill, and the refusal when the ticket is paused or would go over a limit: then nothing is claimed.
 */
export const countRepliesStep = (store: Store, ticket: Ref, fingerprint: string, limits: Limits = DEFAULT_LIMITS): boolean | Paused => countOnce(store, ticket, 'replies', fingerprint, limits);

/** The same for any comment that can take several tries, by the notice `kind` that says it was counted. */
export function countOnce(store: Store, ticket: Ref, kind: 'replies' | 'text-changed-counted', fingerprint: string, limits: Limits): boolean | Paused {
  assertSha256(fingerprint);
  return store.transaction(db => {
    const id = ticketId(db, ticket);
    if (db.query("SELECT 1 FROM notice WHERE ticket_id = ? AND kind = ? AND fingerprint = ?").get(id, kind, fingerprint) !== null) return false;
    const refused = countIn(db, ticket, 'comment', limits);
    // Refused, the transaction still ends normally: a pause that the count caused is kept.
    if (refused !== undefined) return refused;
    db.run("INSERT INTO notice (ticket_id, kind, fingerprint, said_at) VALUES (?, ?, ?, ?)", [id, kind, fingerprint, now()]);
    return true;
  });
}

/**
 * When the comments announced in a thread to be posted with the developer's account were announced, of those neither
 * confirmed, withdrawn nor seen: the factory may be posting them, or was killed while it did. Oldest first, by this
 * machine's clock. One of an app is left out: it cannot be a comment from the developer's account.
 */
export function openAnnouncements(store: Store, { tracker, key }: Ref): string[] {
  return store.transaction(db =>
    db.query<{ at: string }, [string, string]>('SELECT announced_at AS at FROM announced_comment WHERE tracker = ? AND key = ? AND account IS NULL ORDER BY id').all(tracker, key).map(({ at }) => at)
  );
}

/** An announcement that is neither confirmed, withdrawn nor seen: when it was made, and the app's account it was made for. */
export interface PendingAnnouncement {
  at: string;
  /** Undefined for the developer's account. */
  account: number | undefined;
}

/** The open announcements of this text in this thread, oldest first. Some: the step is repeated. */
export function pendingAnnouncements(store: Store, { tracker, key }: Ref, fingerprint: string): PendingAnnouncement[] {
  assertSha256(fingerprint);
  return store.transaction(db =>
    db
      .query<{ at: string; account: number | null }, [string, string, string]>('SELECT announced_at AS at, account FROM announced_comment WHERE tracker = ? AND key = ? AND fingerprint = ? ORDER BY id')
      .all(tracker, key, fingerprint)
      .map(({ at, account }) => ({ at, account: account ?? undefined }))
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
export function withdrawComment(store: Store, { thread, fingerprint, account }: Announcement): void {
  assertSha256(fingerprint);
  store.transaction(db => takeAnnouncement(db, thread, fingerprint, account));
}

/**
 * Whether the factory posted this comment. Each announcement recognises one comment by its
 * fingerprint, and that comment is known by its id from then on. One made for an app recognises only a comment by the
 * `author` it was made for: the same text by somebody else is theirs.
 */
export function isOwnComment(store: Store, thread: Ref, comment: { id: string; fingerprint: string; author?: number | undefined }): boolean {
  assertSha256(comment.fingerprint);
  return store.transaction(db => {
    if (isKnown(db, thread, comment.id)) return true;
    const ticket = (comment.author === undefined ? undefined : takeAnnouncement(db, thread, comment.fingerprint, comment.author)) ?? takeAnnouncement(db, thread, comment.fingerprint, undefined);
    if (ticket === undefined) return false;
    addOwn(db, thread, comment.id, ticket, comment.fingerprint);
    return true;
  });
}

function isKnown(db: Database, { tracker }: Ref, commentId: string): boolean {
  return isOwnIn(db, tracker, commentId);
}

/** Removes one announcement for this account and returns its ticket. Those with the same text in one thread and the same account are interchangeable. */
function takeAnnouncement(db: Database, { tracker, key }: Ref, fingerprint: string, account: number | undefined): number | undefined {
  return db
    .query<{ ticket_id: number }, [string, string, string, number | null]>(
      `DELETE FROM announced_comment
       WHERE id = (SELECT min(id) FROM announced_comment WHERE tracker = ? AND key = ? AND fingerprint = ? AND account IS ?)
       RETURNING ticket_id`
    )
    .get(tracker, key, fingerprint, account ?? null)?.ticket_id;
}

/** With `seen`, the fingerprint it was recognised by, until a step confirms it. */
function addOwn(db: Database, { tracker, key }: Ref, commentId: string, ticket: number, seen?: string): void {
  assertOwnId(commentId);
  db.run('INSERT INTO own_comment (tracker, comment_id, ticket_id, unconfirmed_key, unconfirmed_fingerprint) VALUES (?, ?, ?, ?, ?)', [
    tracker, commentId, ticket, seen === undefined ? null : key, seen ?? null,
  ]);
}

/** Refuses anything but the id of a comment, a review comment or a review. Does not repeat what it got. */
function assertOwnId(id: string): void {
  if (!OWN_ID.test(id)) throw new Error('This is not the id of a comment, so it was not recorded');
}
