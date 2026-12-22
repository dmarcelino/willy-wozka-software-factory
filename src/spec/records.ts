import type { Database } from 'bun:sqlite';
import { isBranchName } from '../pull/records.ts';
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
  /**
   * A developer's own spec: written by the developer, built as it stands, with no approval. Its `branch` is the
   * developer's, never the factory's, and `thread` is the spec pull request, or none for a spec from the terminal.
   */
  byDeveloper: boolean;
  /**
   * For a developer's spec pull request: the ref its commit was fetched from, `refs/heads/<branch>` or for a fork
   * `refs/pull/<n>/head`. None from the terminal.
   */
  sourceRef?: string | undefined;
  /**
   * GitHub's time when the factory first read `pushedCommit`, when that is a person's commit that it took on its own spec
   * branch: an approval from before it is for an earlier version. None when the factory pushed the commit itself.
   */
  takenAt?: string | undefined;
}

/** The spec branch of a ticket's branch. */
export const specBranchOf = (branch: string): string => `${branch}-spec`;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const NUMBER = /^[1-9]\d{0,9}$/;

/**
 * Whether an event is of the ticket's spec pull request: by its repo and its number, as an issue in another repo can have
 * the same number.
 */
export function isOfSpec(record: SpecRecord | undefined, { tracker, thread }: { tracker: string; thread: string | undefined }): boolean {
  return record?.thread !== undefined && thread === record.thread && tracker === record.repo;
}

/** One plain part of a path: a folder name that names no other folder. */
export function isChangeName(name: string): boolean {
  return /^[A-Za-z0-9][\w.-]{0,99}$/.test(name) && !name.includes('..');
}

export function findSpec(store: Store, ticket: Ref): SpecRecord | undefined {
  return store.transaction(db => findSpecIn(db, ticket));
}

export function findSpecIn(db: Database, ticket: Ref): SpecRecord | undefined {
  const row = db
    .query<
      {
        repo: string; branch: string; own_branch: number; pushed_commit: string | null; pushed_at: string | null; change: string | null; thread: string | null;
        then_workflow: string | null; closed: number; by_developer: number; source_ref: string | null; taken_at: string | null;
      },
      [number]
    >('SELECT repo, branch, own_branch, pushed_commit, pushed_at, change, thread, then_workflow, closed, by_developer, source_ref, taken_at FROM spec WHERE ticket_id = ?')
    .get(ticketId(db, ticket));
  if (row === null) return undefined;
  return {
    repo: row.repo, branch: row.branch, ownBranch: row.own_branch === 1, closed: row.closed === 1, byDeveloper: row.by_developer === 1,
    ...(row.pushed_commit !== null && { pushedCommit: row.pushed_commit }),
    ...(row.pushed_at !== null && { pushedAt: row.pushed_at }),
    ...(row.change !== null && { change: row.change }),
    ...(row.thread !== null && { thread: row.thread }),
    ...(row.then_workflow !== null && { thenWorkflow: row.then_workflow }),
    ...(row.source_ref !== null && { sourceRef: row.source_ref }),
    ...(row.taken_at !== null && { takenAt: row.taken_at }),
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
  // A push of the factory's own forgets that the commit before it was taken from a person.
  const { changes } = db.run(
    'UPDATE spec SET pushed_commit = ?, change = ?, pushed_at = CASE WHEN pushed_commit IS ? THEN pushed_at ELSE NULL END, taken_at = CASE WHEN pushed_commit IS ? THEN taken_at ELSE NULL END WHERE ticket_id = ? AND closed = 0',
    [commit, change, commit, commit, ticketId(db, ticket)]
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

/**
 * Records a person's commit that the factory took on its own spec branch, with GitHub's time when it first read it. Only
 * while `from` is the commit recorded, so that a second pass that read the same head changes nothing.
 */
export function recordSpecTakenIn(db: Database, ticket: Ref, { from, commit, at }: { from: string; commit: string; at: string }): boolean {
  if (!COMMIT.test(commit) || !COMMIT.test(from)) throw new Error('This is not a commit, so it was not recorded');
  if (!Number.isFinite(Date.parse(at))) throw new Error('This is not a time, so it was not recorded');
  return db.run('UPDATE spec SET pushed_commit = ?, taken_at = ?, pushed_at = NULL WHERE ticket_id = ? AND closed = 0 AND pushed_commit = ?', [commit, at, ticketId(db, ticket), from]).changes === 1;
}

/** A developer's spec as it is recorded at the start of its build: docs/stories.md. */
export interface DeveloperSpec {
  repo: string;
  /** The developer's spec branch, or for a terminal spec the ticket's own branch. Never deleted by the factory. */
  branch: string;
  /** The commit that is built. */
  commit: string;
  change: string;
  /** The spec pull request's number, or none from the terminal. */
  thread?: string | undefined;
  /** Where the commit was fetched from, for a spec pull request. */
  sourceRef?: string | undefined;
  then: string;
}

/** A branch of the repo, by any name a pull request can have, or the head GitHub keeps for a pull request. */
const isSourceRef = (ref: string): boolean =>
  /^refs\/pull\/[1-9]\d{0,9}\/head$/.test(ref) || (ref.startsWith('refs/heads/') && isBranchName(ref.slice('refs/heads/'.length)));

/**
 * Records a developer's spec, replacing a closed record of the ticket. An open one is refused, except a developer's spec
 * whose commit a handoff from the terminal moves on (`again`), which keeps everything else.
 */
export function recordDeveloperSpecIn(db: Database, ticket: Ref, spec: DeveloperSpec, { again = false }: { again?: boolean } = {}): SpecRecord {
  const { repo, branch, commit, change, thread, sourceRef, then } = spec;
  if (!COMMIT.test(commit)) throw new Error('This is not a commit, so it was not recorded');
  if (!isChangeName(change)) throw new Error('This is not the name of an OpenSpec change, so it was not recorded');
  if (thread !== undefined && !NUMBER.test(thread)) throw new Error('This is not the number of a pull request, so it was not recorded');
  if (!isWorkflowName(then)) throw new Error('This is no workflow, so it was not recorded');
  if (sourceRef !== undefined && !isSourceRef(sourceRef)) throw new Error('This is not a ref of GitHub, so it was not recorded');
  const known = findSpecIn(db, ticket);
  if (known !== undefined && !known.closed) {
    if (!again || !known.byDeveloper || known.change !== change || known.branch.toLowerCase() !== branch.toLowerCase()) {
      throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has an open spec recorded already. Nothing was recorded.`);
    }
    db.run('UPDATE spec SET pushed_commit = ? WHERE ticket_id = ?', [commit, ticketId(db, ticket)]);
    return findSpecIn(db, ticket)!;
  }
  db.run(
    `INSERT OR REPLACE INTO spec (ticket_id, repo, branch, own_branch, pushed_commit, change, thread, then_workflow, closed, by_developer, source_ref)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, 0, 1, ?)`,
    [ticketId(db, ticket), repo, branch, commit, change, thread ?? null, then, sourceRef ?? null]
  );
  return findSpecIn(db, ticket)!;
}
