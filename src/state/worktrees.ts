import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/**
 * What the factory is doing with a worktree. In any state but `ready`, that has to be finished or undone first, except
 * `merging`: a merge with a conflict that waits for an agent to resolve it, and for its commit, within one run.
 */
const STATES = ['creating', 'ready', 'updating', 'merging', 'removing'] as const;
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

/** Records the worktree of a ticket in the state `creating`. Throws when the ticket has one, or another has the branch. */
export function recordWorktree(store: Store, ticket: Ref, { repo, branch, base, folder, ownBranch }: Omit<WorktreeRecord, 'state' | 'ticket'>): void {
  store.transaction(db => {
    const id = ticketId(db, ticket);
    assertFree(db, repo, branch);
    db.run("INSERT INTO worktree (ticket_id, repo, branch, base, folder, state, created_at, own_branch) VALUES (?, ?, ?, ?, ?, 'creating', ?, ?)", [
      id, repo, branch, base, folder, now(), ownBranch ? 1 : 0,
    ]);
  });
}

/** Throws when the ticket is not recorded. */
export function findWorktree(store: Store, ticket: Ref): WorktreeRecord | undefined {
  return store.transaction(db => {
    const row = db
      .query<Omit<WorktreeRecord, 'ownBranch'> & { ownBranch: number }, [number]>(
        'SELECT repo, branch, base, folder, state, ticket_id AS ticket, own_branch AS ownBranch FROM worktree WHERE ticket_id = ?'
      )
      .get(ticketId(db, ticket));
    if (row === null) return undefined;
    if (!STATES.includes(row.state)) {
      throw new Error(`The worktree of ticket ${ticket.key} of ${ticket.tracker} is in a state this version does not know: ${row.state}`);
    }
    return { ...row, ownBranch: row.ownBranch === 1 };
  });
}

/** Which ticket works in the folder, named relative to the folder with all worktrees. */
export function ticketIn(store: Store, folder: string): Ref | undefined {
  return store.transaction(
    db => db.query<Ref, [string]>('SELECT tracker, key FROM worktree JOIN ticket ON ticket.id = ticket_id WHERE folder = ?').get(folder) ?? undefined
  );
}

export function setWorktreeState(store: Store, ticket: Ref, state: WorktreeState): void {
  store.transaction(db => db.run('UPDATE worktree SET state = ? WHERE ticket_id = ?', [state, ticketId(db, ticket)]));
}

export function forgetWorktree(store: Store, ticket: Ref): void {
  store.transaction(db => db.run('DELETE FROM worktree WHERE ticket_id = ?', [ticketId(db, ticket)]));
}
