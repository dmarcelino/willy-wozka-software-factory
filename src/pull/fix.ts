import type { Database } from 'bun:sqlite';
import type { Store } from '../state/store.ts';
import { type Ref, ticketId } from '../state/tickets.ts';
import { forkBranchOf } from './records.ts';

/**
 * Where the factory puts its commits for a pull request that was handed to it when CI would give something away on that
 * pull request's own branch: docs/pull-requests.md, "A fix beside the branch". One per ticket, in the ticket's repo. A
 * plain name, a commit and a number, never text.
 */
export interface FixRecord {
  /** `wozka/pr-<n>-fix`. */
  branch: string;
  /** Whether GitHub had no branch of that name before the factory's first push to it: only then is it the factory's. */
  made: boolean;
  /** The last commit the factory pushed to it. */
  pushedCommit?: string | undefined;
  /** The commit that the factory began to send after it, until it knows that GitHub has it. */
  sendingCommit?: string | undefined;
  /** The number of the pull request that was opened from it last. */
  number?: number | undefined;
}

/** The fix branch of a pull request. A fork's has none: its local branch, without `-fix`, is never pushed. */
export const fixBranchOf = (number: number): string => `${forkBranchOf(number)}-fix`;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function findFix(store: Store, ticket: Ref): FixRecord | undefined {
  return store.transaction(db => findFixIn(db, ticket));
}

export function findFixIn(db: Database, ticket: Ref): FixRecord | undefined {
  const row = db
    .query<{ branch: string; made: number; pushed_commit: string | null; sending_commit: string | null; number: number | null }, [string, string]>(
      'SELECT branch, made, pushed_commit, sending_commit, number FROM pull_request_fix WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?)'
    )
    .get(ticket.tracker, ticket.key);
  if (row === null) return undefined;
  return { branch: row.branch, made: row.made === 1, ...(row.pushed_commit !== null && { pushedCommit: row.pushed_commit }), ...(row.sending_commit !== null && { sendingCommit: row.sending_commit }), ...(row.number !== null && { number: row.number }) };
}

/**
 * Whether the factory pushed this commit to the fix branch: the last one, or the one it was sending when it was killed. A
 * commit that somebody else put there is not, also when a run started from it. Only at one of the factory's is the branch
 * deleted.
 */
export const isFixCommit = ({ made, pushedCommit, sendingCommit }: FixRecord, commit: string): boolean => made && (commit === pushedCommit || commit === sendingCommit);

/** The ticket for whose pull request the factory opened this one, with its fix. */
export function ticketOfFix(store: Store, { tracker, key }: Ref): Ref | undefined {
  return (
    store.transaction(db =>
      db.query<Ref, [string, number]>('SELECT tracker, key FROM pull_request_fix JOIN ticket ON ticket.id = ticket_id WHERE made = 1 AND tracker = ? AND number = ?').get(tracker, Number(key))
    ) ?? undefined
  );
}

/**
 * Records the fix branch of a pull request ticket before the factory's first push to it, with whether GitHub had a branch
 * of that name. One that is recorded stays as it is: a branch that was somebody else's never becomes the factory's.
 */
export function beginFixIn(db: Database, ticket: Ref, { exists }: { exists: boolean }): FixRecord {
  if (!/^[1-9]\d{0,9}$/.test(ticket.key)) throw new Error('This ticket is no pull request, so it has no fix branch and nothing was recorded');
  db.run('INSERT INTO pull_request_fix (ticket_id, branch, made) VALUES (?, ?, ?) ON CONFLICT (ticket_id) DO NOTHING', [ticketId(db, ticket), fixBranchOf(Number(ticket.key)), exists ? 0 : 1]);
  return findFixIn(db, ticket)!;
}

/** Records the commit that the factory is about to push to the fix branch. */
export function recordFixSendIn(db: Database, ticket: Ref, commit: string): void {
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so it was not recorded');
  changed(db.run('UPDATE pull_request_fix SET sending_commit = ? WHERE ticket_id = ? AND made = 1', [commit, ticketId(db, ticket)]).changes, ticket);
}

/** Records the commit that GitHub has on the fix branch after a push of the factory's. */
export function recordFixPushIn(db: Database, ticket: Ref, commit: string): void {
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so it was not recorded');
  changed(db.run('UPDATE pull_request_fix SET pushed_commit = ?, sending_commit = NULL WHERE ticket_id = ? AND made = 1', [commit, ticketId(db, ticket)]).changes, ticket);
}

/** Records the pull request from the fix branch into the branch of the pull request that was handed over. */
export function recordFixPullIn(db: Database, ticket: Ref, number: number): void {
  if (!Number.isSafeInteger(number) || number < 1 || String(number) === ticket.key) throw new Error('This is not the number of another pull request, so it was not recorded');
  changed(db.run('UPDATE pull_request_fix SET number = ? WHERE ticket_id = ? AND made = 1', [number, ticketId(db, ticket)]).changes, ticket);
}

function changed(changes: number, { tracker, key }: Ref): void {
  if (changes !== 1) throw new Error(`Ticket ${key} of ${tracker} has no fix branch of the factory's recorded. Nothing was recorded.`);
}
