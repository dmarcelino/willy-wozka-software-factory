import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/**
 * What the factory is doing with a worktree. In any state but `ready`, that has to be finished or undone first, except
 * `merging`: a merge with a conflict that waits for an agent to resolve it, and for its commit, within one run. In `broken`,
 * the folder of a submodule was no folder any more: it is made again from the branch's last commit.
 */
const STATES = ['creating', 'ready', 'updating', 'merging', 'removing', 'broken'] as const;
export type WorktreeState = (typeof STATES)[number];

export interface WorktreeRecord {
  repo: string;
  branch: string;
  /** The branch it starts from and is kept up to date with. */
  base: string;
  /** Relative to the folder with all worktrees. */
  folder: string;
  state: WorktreeState;
  /** A number for the ticket that stays the same, for names inside the clone. */
  ticket: number;
  /** Whether the factory created the branch, and not a branch of the repo that the ticket started from. */
  ownBranch: boolean;
}

/** One of the worktrees of a ticket. */
export interface PartRecord extends WorktreeRecord {
  /** Where it is within the ticket's folder: '' for the first, and a submodule's own path for the others. */
  path: string;
  /** Nothing of it is ever committed or pushed. */
  readOnly: boolean;
}

/** Throws when the worktree of a ticket is on this branch. */
export function assertBranchFree(store: Store, repo: string, branch: string): void {
  store.transaction(db => assertFree(db, repo, branch));
}

function assertFree(db: Database, repo: string, branch: string): void {
  const other = db
    .query<Ref, [string, string]>('SELECT tracker, key FROM worktree JOIN ticket ON ticket.id = ticket_id WHERE repo = ? AND branch = ?')
    .get(repo, branch);
  if (other !== null) throw new Error(`The branch ${branch} of ${repo} is in use by ticket ${other.key} of ${other.tracker}`);
}

export type NewWorktree = Omit<WorktreeRecord, 'state' | 'ticket'> & Partial<Pick<PartRecord, 'path' | 'readOnly'>>;

/**
 * Records a worktree of a ticket in the state `creating`: the first one, or that of a submodule at `path`. Throws when the
 * ticket has one there, or another has the branch.
 */
export function recordWorktree(store: Store, ticket: Ref, worktree: NewWorktree): void {
  recordWorktrees(store, ticket, [worktree]);
}

/** The same for several at once: all of them, or none. */
export function recordWorktrees(store: Store, ticket: Ref, worktrees: readonly NewWorktree[]): void {
  store.transaction(db => {
    const id = ticketId(db, ticket);
    for (const { repo, branch, base, folder, ownBranch, path = '', readOnly = false } of worktrees) {
      assertFree(db, repo, branch);
      db.run("INSERT INTO worktree (ticket_id, path, repo, branch, base, folder, state, created_at, own_branch, read_only) VALUES (?, ?, ?, ?, ?, ?, 'creating', ?, ?, ?)", [
        id, path, repo, branch, base, folder, now(), ownBranch ? 1 : 0, readOnly ? 1 : 0,
      ]);
    }
  });
}

/** The ticket's first worktree, the only one unless it is a superproject's. Throws when the ticket is not recorded. */
export function findWorktree(store: Store, ticket: Ref): WorktreeRecord | undefined {
  const first = worktreesOf(store, ticket).find(({ path }) => path === '');
  if (first === undefined) return undefined;
  const { path: _, readOnly: __, ...record } = first;
  return record;
}

/** Every worktree of a ticket: the first, and then those of its submodules in the order in which they were recorded. */
export function worktreesOf(store: Store, ticket: Ref): PartRecord[] {
  return store.transaction(db => {
    const rows = db
      .query<Omit<PartRecord, 'ownBranch' | 'readOnly'> & { ownBranch: number; readOnly: number }, [number]>(
        "SELECT repo, branch, base, folder, state, ticket_id AS ticket, own_branch AS ownBranch, path, read_only AS readOnly FROM worktree WHERE ticket_id = ? ORDER BY path <> '', rowid"
      )
      .all(ticketId(db, ticket));
    return rows.map(row => {
      if (!STATES.includes(row.state)) {
        throw new Error(`The worktree of ticket ${ticket.key} of ${ticket.tracker} is in a state this version does not know: ${row.state}`);
      }
      return { ...row, ownBranch: row.ownBranch === 1, readOnly: row.readOnly === 1 };
    });
  });
}

/** Which ticket works in the folder, named relative to the folder with all worktrees. */
export function ticketIn(store: Store, folder: string): Ref | undefined {
  return store.transaction(
    db => db.query<Ref, [string]>('SELECT tracker, key FROM worktree JOIN ticket ON ticket.id = ticket_id WHERE folder = ?').get(folder) ?? undefined
  );
}

/** Of the worktree at `path`, by default the first. */
export function setWorktreeState(store: Store, ticket: Ref, state: WorktreeState, path = ''): void {
  store.transaction(db => db.run('UPDATE worktree SET state = ? WHERE ticket_id = ? AND path = ?', [state, ticketId(db, ticket), path]));
}

export function forgetWorktree(store: Store, ticket: Ref, path = ''): void {
  store.transaction(db => db.run('DELETE FROM worktree WHERE ticket_id = ? AND path = ?', [ticketId(db, ticket), path]));
}
