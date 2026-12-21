import type { GitHub } from '../github/api.ts';
import { type CiRead, readCi } from '../github/ci.ts';
import { gitHubFor, type HostStepOptions } from '../host-steps/host-steps.ts';
import { findThread } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { Clone } from '../worktree/clone.ts';
import { ciStateOf } from './ci-state.ts';
import { PR_CHECK_WORKFLOW, PR_FIX_WORKFLOW } from './notices.ts';
import { headRefOf, isBranchName, type PullRecord } from './records.ts';

// Which pull requests the factory works on, and which workflow CI chooses: docs/pull-requests.md, design decision 2 of
// existing-pull-requests. Everything comes from GitHub's answers and the factory's own git, never from the pull request's
// text or a file of a worktree.

/** A pull request as GitHub gave it, in the factory's terms. */
export interface PullRead {
  state: 'open' | 'closed';
  merged: boolean;
  /** Its head commit. */
  commit: string;
  record: PullRecord;
}

export type PullDecision =
  /** Closed or merged on GitHub: its close event ends the ticket. */
  | { result: 'closed' }
  /** A pull request the factory opened for a ticket. */
  | { result: 'own'; of: Ref }
  /** Every change is under `openspec/changes/`: a developer's spec, which waits for piece 19. */
  | { result: 'spec' }
  /** GitHub refused to show its CI, for a missing right. */
  | { result: 'unreadable'; reason: string }
  /** CI of its head commit has not finished. */
  | { result: 'waiting'; commit: string; forPerson: boolean }
  /** The workflow to run, with what was read for it. */
  | { result: 'run'; workflow: string; read: PullRead; ci: CiRead };

export interface DecideOptions extends HostStepOptions {}

/** By ticket: for which head commit and base branch it was found whether the pull request changes only a spec. */
export type SpecMemory = Map<string, { at: string; spec: boolean }>;

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Reads the pull request of a pull request ticket. Throws when GitHub's answer cannot be read as one. */
export async function readPull(gitHub: GitHub, ticket: Ref): Promise<PullRead> {
  const number = Number(ticket.key);
  const answer = await gitHub.pullRequest(number);
  const { state, merged, head, base } = answer as { state?: unknown; merged?: unknown; head?: Record<string, any>; base?: Record<string, any> };
  const commit = head?.sha;
  const headBranch = head?.ref;
  const baseBranch = base?.ref;
  const headRepo = head?.repo?.full_name;
  const unreadable = new Error(`GitHub's answer for pull request #${number} of ${ticket.tracker} cannot be read as a pull request, so nothing was decided`);
  if ((state !== 'open' && state !== 'closed') || typeof commit !== 'string' || !COMMIT.test(commit)) throw unreadable;
  if (typeof headBranch !== 'string' || !isBranchName(headBranch) || typeof baseBranch !== 'string' || !isBranchName(baseBranch)) throw unreadable;
  if (headRepo !== null && headRepo !== undefined && typeof headRepo !== 'string') throw unreadable;
  const own = ticket.tracker.slice('github.com/'.length).toLowerCase();
  const repo = typeof headRepo === 'string' ? `github.com/${headRepo}` : undefined;
  const fork = repo === undefined || headRepo!.toLowerCase() !== own;
  return {
    state, merged: merged === true, commit,
    record: { number, ...(repo !== undefined && { headRepo: repo }), headBranch, fork, base: baseBranch },
  };
}

/**
 * Decides what a triggered pull request ticket gets, in this order: closed; the factory's own; a developer's spec; CI that
 * cannot be read; CI that waits; otherwise `pr-fix` for red CI of a pull request of the repo's own branch, and `pr-check`
 * for green CI, no CI, or a fork. Reads GitHub and fetches the pull request's head into the factory's clone.
 */
export async function decidePull(options: DecideOptions, ticket: Ref, memory?: SpecMemory): Promise<PullDecision> {
  const gitHub = gitHubFor(options, ticket.tracker);
  const read = await readPull(gitHub, ticket);
  if (read.state !== 'open') return { result: 'closed' };
  const of = ownedBy(options, ticket, read.record);
  if (of !== undefined) return { result: 'own', of };
  // The fetch into the clone once for each head commit, also while CI waits or for a spec whose events stay new.
  const key = `${ticket.tracker}#${ticket.key}`;
  const at = `${read.commit} ${read.record.base}`;
  const known = memory?.get(key);
  const spec = known !== undefined && known.at === at ? known.spec : await onlySpec(options, ticket, read);
  memory?.set(key, { at, spec });
  if (spec) return { result: 'spec' };
  const found = await readCi(gitHub, read.commit, { logs: false });
  if (!found.readable) return { result: 'unreadable', reason: found.reason };
  const ci = ciStateOf(found.ci);
  if (ci.state === 'waiting') return { result: 'waiting', commit: read.commit, forPerson: ci.forPerson };
  const workflow = ci.state === 'red' && !read.record.fork ? PR_FIX_WORKFLOW : PR_CHECK_WORKFLOW;
  // The logs only for a run that reads them: red checks.
  const withLogs = ci.state === 'red' ? await readCi(gitHub, read.commit, { logs: true }) : found;
  return { result: 'run', workflow, read, ci: withLogs.readable ? withLogs.ci : found.ci };
}

/**
 * The ticket another of the factory's tickets has for this pull request: it is that ticket's thread, or its branch is that
 * ticket's worktree branch or spec branch. Only for a branch of the repo itself: a fork's branch is never the factory's.
 */
function ownedBy({ store }: DecideOptions, ticket: Ref, pull: PullRecord): Ref | undefined {
  const thread = findThread(store, ticket);
  if (thread !== undefined && (thread.ticket.tracker !== ticket.tracker || thread.ticket.key !== ticket.key)) return thread.ticket;
  if (pull.fork) return undefined;
  return store.transaction(db => {
    const query = (table: string) =>
      db
        .query<Ref, [string, string, string, string]>(`SELECT tracker, key FROM ${table} JOIN ticket ON ticket.id = ticket_id WHERE repo = ? AND branch = ? AND NOT (tracker = ? AND key = ?)`)
        .get(ticket.tracker, pull.headBranch, ticket.tracker, ticket.key);
    return query('worktree') ?? query('spec') ?? undefined;
  });
}

/** Whether every file the pull request changes against its merge base with the base branch is under `openspec/changes/`. */
async function onlySpec(options: DecideOptions, ticket: Ref, { record, commit }: PullRead): Promise<boolean> {
  // The ref the worktree follows: the branch of the repo, or for a fork the head GitHub keeps for the pull request.
  const head = headRefOf(record);
  const names = await Clone.use(options.layout, ticket.tracker, options, async clone => {
    await clone.fetch(record.base);
    await clone.fetchRef(head);
    const [base, fetched] = [await clone.fetched(record.base), await clone.fetchedRef(head)];
    // GitHub moved the head since the pull request was read: the next pass decides again.
    if (fetched !== commit) throw new Error(`Pull request #${record.number} of ${ticket.tracker} got a new commit while the factory read it. It is decided again at the next pass.`);
    const changed = await clone.git.text(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', `${base}...${fetched}`]);
    return changed.split('\0').filter(name => name !== '');
  });
  return names.length > 0 && names.every(name => name.startsWith('openspec/changes/'));
}
