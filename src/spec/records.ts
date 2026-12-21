import type { Database } from 'bun:sqlite';
import { isWorkflowName } from '../state/runs.ts';
import type { Store } from '../state/store.ts';
import { type Ref, ticketId } from '../state/tickets.ts';

/**
 * A story's spec pull request and its branch: docs/stories.md. One per ticket. A closed one stays until the next attempt
 * of the ticket pushes a spec again, which replaces it.
 */
export interface SpecRecord {
  /** The repo of the spec branch and its pull request. */
  repo: string;
  /** `<ticket branch>-spec`. */
  branch: string;
  /** Whether GitHub had no branch of that name before the factory's first push to it: only then may the factory delete it. */
  ownBranch: boolean;
  /** The last commit the factory pushed to the branch, or found there. */
  pushedCommit?: string | undefined;
  /**
   * GitHub's time of an answer after that commit was pushed, with no fractions of a second. An approval from before it is
   * for an earlier version, even when the poller read it after the push. Unknown until the step `push` asked GitHub.
   */
  pushedAt?: string | undefined;
  /** The folder name of the ticket's OpenSpec change, under `openspec/changes/`. */
  change?: string | undefined;
  /** The number of the spec pull request in `repo`. */
  thread?: string | undefined;
  /** The workflow that a valid approval starts. */
  thenWorkflow?: string | undefined;
  /** Closed by the factory, or the ticket started over. */
  closed: boolean;
}

/** The spec branch of a ticket's branch. */
export const specBranchOf = (branch: string): string => `${branch}-spec`;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const NUMBER = /^[1-9]\d{0,9}$/;

/** One plain part of a path: a folder name that names no other folder. */
/**
 * Whether an event is of the ticket's spec pull request: by its repo and its number, as an issue in another repo can have
 * the same number.
 */
export function isOfSpec(record: SpecRecord | undefined, { tracker, thread }: { tracker: string; thread: string | undefined }): boolean {
  return record?.thread !== undefined && thread === record.thread && tracker === record.repo;
}

export function isChangeName(name: string): boolean {
  return /^[A-Za-z0-9][\w.-]{0,99}$/.test(name) && !name.includes('..');
}

export function findSpec(store: Store, ticket: Ref): SpecRecord | undefined {
  return store.transaction(db => findSpecIn(db, ticket));
}

export function findSpecIn(db: Database, ticket: Ref): SpecRecord | undefined {
  const row = db
    .query<{ repo: string; branch: string; own_branch: number; pushed_commit: string | null; pushed_at: string | null; change: string | null; thread: string | null; then_workflow: string | null; closed: number }, [number]>(
      'SELECT repo, branch, own_branch, pushed_commit, pushed_at, change, thread, then_workflow, closed FROM spec WHERE ticket_id = ?'
    )
    .get(ticketId(db, ticket));
  if (row === null) return undefined;
  return {
    repo: row.repo, branch: row.branch, ownBranch: row.own_branch === 1, closed: row.closed === 1,
    ...(row.pushed_commit !== null && { pushedCommit: row.pushed_commit }),
    ...(row.pushed_at !== null && { pushedAt: row.pushed_at }),
    ...(row.change !== null && { change: row.change }),
    ...(row.thread !== null && { thread: row.thread }),
    ...(row.then_workflow !== null && { thenWorkflow: row.then_workflow }),
  };
}

/**
 * Records the spec branch of this attempt before the factory's first push to it, with whether GitHub had a branch of
 * that name: only one that did not is the factory's. A record that is open stays as it is, so a repeated or later push
 * changes nothing of it; a closed one, of an earlier attempt, is replaced. Returns the record as it is then.
 */
export function beginSpecIn(db: Database, ticket: Ref, { repo, branch, exists }: { repo: string; branch: string; exists: boolean }): SpecRecord {
  const known = findSpecIn(db, ticket);
  if (known !== undefined && !known.closed) {
    if (known.repo.toLowerCase() !== repo.toLowerCase() || known.branch.toLowerCase() !== branch.toLowerCase()) {
      throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has the spec branch ${known.branch} of ${known.repo} recorded, not ${branch}. Nothing was pushed.`);
    }
    return known;
  }
  db.run('INSERT OR REPLACE INTO spec (ticket_id, repo, branch, own_branch) VALUES (?, ?, ?, ?)', [ticketId(db, ticket), repo, branch, exists ? 0 : 1]);
  return findSpecIn(db, ticket)!;
}

/**
 * Records the commit that GitHub has on the spec branch after a push, and the change it holds. A new commit forgets the
 * time of the push before it, until `recordSpecPushedAtIn`; the same commit again keeps it.
 */
export function recordSpecPushIn(db: Database, ticket: Ref, { commit, change }: { commit: string; change: string }): void {
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so it was not recorded');
  if (!isChangeName(change)) throw new Error('This is not the name of an OpenSpec change, so it was not recorded');
  const { changes } = db.run(
    'UPDATE spec SET pushed_commit = ?, change = ?, pushed_at = CASE WHEN pushed_commit IS ? THEN pushed_at ELSE NULL END WHERE ticket_id = ? AND closed = 0',
    [commit, change, commit, ticketId(db, ticket)]
  );
  if (changes !== 1) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no open spec record. Nothing was recorded.`);
}

/** Records GitHub's time after the push of `commit`, once: only while that commit is the one recorded, and has no time. */
export function recordSpecPushedAtIn(db: Database, ticket: Ref, { commit, at }: { commit: string; at: string }): void {
  if (!Number.isFinite(Date.parse(at))) throw new Error('This is not a time, so it was not recorded');
  db.run('UPDATE spec SET pushed_at = ? WHERE ticket_id = ? AND closed = 0 AND pushed_commit = ? AND pushed_at IS NULL', [at, ticketId(db, ticket), commit]);
}

/** Records the spec pull request and the workflow its approval starts. */
export function recordSpecPullIn(db: Database, ticket: Ref, { thread, then }: { thread: string; then: string }): void {
  if (!NUMBER.test(thread)) throw new Error('This is not the number of a pull request, so it was not recorded');
  if (!isWorkflowName(then)) throw new Error('This is no workflow, so it was not recorded');
  const { changes } = db.run('UPDATE spec SET thread = ?, then_workflow = ? WHERE ticket_id = ? AND closed = 0', [thread, then, ticketId(db, ticket)]);
  if (changes !== 1) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no open spec record. Nothing was recorded.`);
}

/** Marks the spec closed: closed by the factory, or the ticket started over. */
export function closeSpecIn(db: Database, ticket: Ref): void {
  db.run('UPDATE spec SET closed = 1 WHERE ticket_id = ?', [ticketId(db, ticket)]);
}
