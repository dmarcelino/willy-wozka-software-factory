import type { GitHub } from '../github/api.ts';
import { type CiRead, readCi } from '../github/ci.ts';
import { gitHubFor, type HostStepOptions } from '../host-steps/host-steps.ts';
import { repoIn, repoOf } from '../state/repo.ts';
import { findThread } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { checkSpec, isSpecCommit } from '../spec/developer.ts';
import { Clone, CommitGone } from '../worktree/clone.ts';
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
  /**
   * A developer's spec: every change of the commit to build is under `openspec/changes/`, or under `openspec/` when the
   * base branch has none. `commit` is the one to build, fetched from `ref`, and `problems` what its light check found.
   */
  | { result: 'spec'; read: PullRead; commit: string; ref: string; change?: string | undefined; problems: string[] }
  /** GitHub refused to show its CI, for a missing right. */
  | { result: 'unreadable'; reason: string }
  /** CI of its head commit has not finished, or GitHub may not list all of it yet. */
  | { result: 'waiting'; commit: string; forPerson: boolean }
  /** The workflow to run, with what was read for it. */
  | { result: 'run'; workflow: string; read: PullRead; ci: CiRead };

export interface DecideOptions extends HostStepOptions {}

/**
 * By ticket: for which head commit, commit to build and base branch it was found whether the pull request is a
 * developer's spec, and what its check found.
 */
export type SpecMemory = Map<string, { at: string; spec: SpecFound }>;

/** Whether the commit to build makes a developer's spec, and when it does, what its light check found. */
type SpecFound = false | { change?: string | undefined; problems: string[] };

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
 * Decides what a triggered pull request ticket gets, in this order: closed; the factory's own; a developer's spec, with
 * its light check on `build`, the commit vouched for, or else the head; CI that cannot be read; CI that waits; otherwise
 * `pr-fix` for red CI of a pull request of the repo's own branch, and `pr-check` for green CI, no CI, a workflow run that
 * failed without a failed job, or a fork. Reads
 * GitHub and fetches the pull request's head into the factory's clone.
 */
export async function decidePull(options: DecideOptions, ticket: Ref, memory?: SpecMemory, { build }: { build?: string | undefined } = {}): Promise<PullDecision> {
  const gitHub = gitHubFor(options, repoOf(options.store, ticket));
  const read = await readPull(gitHub, ticket);
  if (read.state !== 'open') return { result: 'closed' };
  const of = ownedBy(options, ticket, read.record);
  if (of !== undefined) return { result: 'own', of };
  // The fetch into the clone once for each head commit, also while CI waits or for a spec whose check failed. A trigger
  // vouches for the commit recorded with it; a comment, or a trigger from before, for the head read now.
  const commit = build ?? read.commit;
  const key = `${ticket.tracker}#${ticket.key}`;
  const at = `${read.commit} ${commit} ${read.record.base}`;
  const known = memory?.get(key);
  const spec = known !== undefined && known.at === at ? known.spec : await specOf(options, ticket, read, commit);
  memory?.set(key, { at, spec });
  if (spec !== false) return { result: 'spec', read, commit, ref: headRefOf(read.record), ...spec };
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
 * ticket's worktree branch, spec branch or fix branch. Only for a branch of the repo itself: a fork's branch is never the factory's.
 */
export function ownedBy({ store }: Pick<DecideOptions, 'store'>, ticket: Ref, pull: PullRecord): Ref | undefined {
  const thread = findThread(store, ticket);
  if (thread !== undefined && (thread.ticket.tracker !== ticket.tracker || thread.ticket.key !== ticket.key)) return thread.ticket;
  if (pull.fork) return undefined;
  return store.transaction(db => {
    const query = (table: string) =>
      db
        .query<Ref, [string, string, string, string]>(`SELECT tracker, key FROM ${table} JOIN ticket ON ticket.id = ticket_id WHERE repo = ? AND branch = ? AND NOT (tracker = ? AND key = ?)`)
        .get(repoIn(db, ticket), pull.headBranch, ticket.tracker, ticket.key);
    // The fix branch of a pull request that was handed over, in the repo of that pull request.
    const ofFix = () =>
      db
        .query<Ref, [string, string, string]>('SELECT tracker, key FROM pull_request_fix JOIN ticket ON ticket.id = ticket_id WHERE made = 1 AND tracker = ? AND branch = ? AND NOT key = ?')
        .get(repoIn(db, ticket), pull.headBranch, ticket.key);
    return query('worktree') ?? query('spec') ?? ofFix() ?? undefined;
  });
}

/**
 * Whether the commit to build makes a developer's spec, from the factory's clone, and when it does, its light check:
 * developer-spec, design decisions 2 and 4. A commit that GitHub no longer has is decided by the head, and fails its
 * check with that reason, so that a comment checks the head.
 */
async function specOf(options: DecideOptions, ticket: Ref, { record, commit: head }: PullRead, commit: string): Promise<SpecFound> {
  // The ref the worktree would start from: the branch of the repo, or for a fork the head GitHub keeps for the pull request.
  const ref = headRefOf(record);
  return await Clone.use(options.layout, repoOf(options.store, ticket), options, async clone => {
    await clone.fetch(record.base);
    await clone.fetchRef(ref);
    const [base, fetched] = [await clone.fetched(record.base), await clone.fetchedRef(ref)];
    // GitHub moved the head since the pull request was read: the next pass decides again.
    if (fetched !== head) throw new Error(`Pull request #${record.number} of ${ticket.tracker} got a new commit while the factory read it. It is decided again at the next pass.`);
    if (commit !== head) {
      try {
        await clone.fetchCommit(ref, commit);
      } catch (error) {
        // A lost connection or a stop: the trigger waits, and the next pass decides again.
        if (!(error instanceof CommitGone)) throw error;
        if (!(await isSpecCommit(clone, base, head))) return false;
        return { problems: [`The commit \`${commit.slice(0, 12)}\` that the trigger was for is no longer on GitHub. A comment checks the pull request as it is now.`] };
      }
    }
    if (!(await isSpecCommit(clone, base, commit))) return false;
    return await checkSpec(clone, base, commit);
  });
}
