import type { Database } from 'bun:sqlite';
import type { Store } from '../state/store.ts';
import { type Ref, ticketId } from '../state/tickets.ts';
import { checkedRepo } from '../worktree/names.ts';

/**
 * A pull request handed to the factory, whose ticket is the pull request itself: docs/pull-requests.md. Recorded when the
 * factory decides on it, before the run of its workflow is admitted. Plain names and a number, never text.
 */
export interface PullRecord {
  /** The pull request, in the ticket's repo. */
  number: number;
  /** The repo its branch is in, as GitHub said it at the decision. Undefined when GitHub named none, as for a deleted fork. */
  headRepo?: string | undefined;
  /** Its branch, in `headRepo`. */
  headBranch: string;
  /** Whether its branch is in another repo than the ticket's. Never cleared: a pull request cannot move its head to another repo. */
  fork: boolean;
  /** Its base branch, in the ticket's repo, as the latest read found it. */
  base: string;
}

/** The local branch of a fork's pull request: its head is fetched from `refs/pull/<n>/head` onto it, and it is never pushed. */
export const forkBranchOf = (number: number): string => `wozka/pr-${number}`;

/** Where the head of the pull request is fetched from: its branch in the repo, or for a fork the ref GitHub keeps for it. */
export const headRefOf = ({ number, headBranch, fork }: Pick<PullRecord, 'number' | 'headBranch' | 'fork'>): string =>
  fork ? `refs/pull/${number}/head` : `refs/heads/${headBranch}`;

/** The branch of the ticket's worktree: the pull request's own branch, or for a fork the factory's local one. */
export const worktreeBranchOf = ({ number, headBranch, fork }: Pick<PullRecord, 'number' | 'headBranch' | 'fork'>): string => (fork ? forkBranchOf(number) : headBranch);

const NUMBER = /^[1-9]\d{0,9}$/;

/** A branch name as git allows it, and nothing that could be read as an option, a path out of a folder, or text. */
export function isBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 255 || name.startsWith('-') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return false;
  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{') || name === '@') return false;
  return name.split('/').every(part => part !== '' && !part.startsWith('.'));
}

function isRepo(repo: string): boolean {
  try {
    checkedRepo(repo);
    return true;
  } catch {
    return false;
  }
}

export function findPull(store: Store, ticket: Ref): PullRecord | undefined {
  return store.transaction(db => findPullIn(db, ticket));
}

export function findPullIn(db: Database, ticket: Ref): PullRecord | undefined {
  const row = db
    .query<{ number: number; head_repo: string | null; head_branch: string; fork: number; base: string }, [string, string]>(
      'SELECT number, head_repo, head_branch, fork, base FROM pull_request_ticket WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?)'
    )
    .get(ticket.tracker, ticket.key);
  if (row === null) return undefined;
  return { number: row.number, ...(row.head_repo !== null && { headRepo: row.head_repo }), headBranch: row.head_branch, fork: row.fork === 1, base: row.base };
}

/**
 * Records the pull request of a ticket at the factory's decision, or updates what a later read found: its head and its
 * base branch. `fork` stays set once it was. The pull request has to be the ticket itself. Refuses anything that is not a
 * plain name, without repeating it.
 */
export function recordPullIn(db: Database, ticket: Ref, pull: PullRecord): PullRecord {
  if (!NUMBER.test(String(pull.number)) || String(pull.number) !== ticket.key) throw new Error('This is not the number of the ticket\'s own pull request, so it was not recorded');
  if (pull.headRepo !== undefined && !isRepo(pull.headRepo)) throw new Error('This is not a repo on GitHub, so it was not recorded');
  if (!isBranchName(pull.headBranch) || !isBranchName(pull.base)) throw new Error('This is not the name of a branch, so it was not recorded');
  if (pull.headRepo === undefined && !pull.fork) throw new Error('A pull request without a head repo is a fork\'s, so it was not recorded');
  db.run(
    `INSERT INTO pull_request_ticket (ticket_id, number, head_repo, head_branch, fork, base) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (ticket_id) DO UPDATE SET head_repo = excluded.head_repo, head_branch = excluded.head_branch, fork = max(fork, excluded.fork), base = excluded.base`,
    [ticketId(db, ticket), pull.number, pull.headRepo ?? null, pull.headBranch, pull.fork ? 1 : 0, pull.base]
  );
  return findPullIn(db, ticket)!;
}
