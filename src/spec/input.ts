import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { writeInputFile } from '../work/input.ts';
import { findSpec, isChangeName, type SpecRecord } from './records.ts';

// What the agents of a story read about its spec: docs/stories.md. `.wozka/in/spec.json` beside `ticket.json`, from
// the factory's spec record, never from a file of the agent's or of the worktree.

export const SPEC_FILE = 'spec.json';
/** The run that revises a spec: the dispatcher names it, never triage. */
export const SPEC_FIX_WORKFLOW = 'spec-fix';
/** The run that builds an approved spec, as the factory's `story` names it. */
export const STORY_BUILD_WORKFLOW = 'story-build';

export interface SpecInput {
  /** The number of the spec pull request. None for a developer's spec from the terminal. */
  pullRequest?: number;
  /** `developer` when the developer wrote the spec and the factory approved nothing. Left out for the factory's own spec. */
  by?: 'developer';
  /** The name of the ticket's OpenSpec change, as the host computed it at the last `push --spec`. */
  change: string;
  /** The commit the factory last pushed to the spec branch. */
  commit: string;
  /** Where the change is, from the root of the worktree. */
  folder: string;
}

/**
 * Whether a run of `workflow` reads `spec.json`: a revision, the factory's build, and the workflow that the ticket's
 * spec pull request names for its approval. A build that is continued reads it after `close-spec` closed the record.
 */
export function readsSpec(store: Store, ticket: Ref, workflow: string, { continuing = false } = {}): boolean {
  if (workflow === SPEC_FIX_WORKFLOW || workflow === STORY_BUILD_WORKFLOW) return true;
  const record = findSpec(store, ticket);
  return record !== undefined && (continuing || !record.closed) && record.thenWorkflow === workflow;
}

/**
 * The input from an open spec record whose spec was pushed and whose pull request was opened, or for a developer's spec
 * whose commit was taken. Throws otherwise. A developer's spec from the terminal has no pull request. A run that is
 * continued may read a closed record: its own `close-spec` closed it before the run stopped.
 */
export function specInput(record: SpecRecord | undefined, ticket: Ref, { continuing = false } = {}): SpecInput {
  const at = `Ticket ${ticket.key} of ${ticket.tracker}`;
  if (record === undefined || (record.closed && !continuing)) throw new Error(`${at} has no open spec, so the agent would not know which change to work on. Nothing was started.`);
  const { pushedCommit, change, thread, byDeveloper } = record;
  if (pushedCommit === undefined || change === undefined || (thread === undefined && !byDeveloper)) {
    throw new Error(`${at} has no spec pull request recorded, so the agent would not know which change to work on. Nothing was started.`);
  }
  // Checked when it was recorded; again here, as the name goes into a path the agent reads.
  if (!isChangeName(change)) throw new Error(`${at}: "${change}" is not the name of an OpenSpec change. Nothing was started.`);
  const folder = `openspec/changes/${change}`;
  if (byDeveloper) return { ...(thread !== undefined && { pullRequest: Number(thread) }), by: 'developer', change, commit: pushedCommit, folder };
  return { pullRequest: Number(thread), change, commit: pushedCommit, folder };
}

/**
 * Writes `spec.json` into `.wozka/in/` of the worktree, without following a link, after `prepareWork` emptied it.
 * Throws when the ticket has no spec to read, which fails the run before Archon starts. Nothing may run in the
 * ticket's sandbox meanwhile.
 */
export function prepareSpec(store: Store, ticket: Ref, folder: string, { continuing = false } = {}): void {
  writeInputFile(folder, SPEC_FILE, `${JSON.stringify(specInput(findSpec(store, ticket), ticket, { continuing }), null, 2)}\n`);
}
