import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { type CiRead, readCi } from '../github/ci.ts';
import { gitHubFor, type HostStepOptions, postOnIssue, writeChange } from '../host-steps/host-steps.ts';
import type { TicketWish } from '../sandbox/ticket-sandbox.ts';
import type { RecordedEvent } from '../state/events.ts';
import { claimTicketNotice, forgetTicketNotice, type NoticeKind } from '../state/notices.ts';
import { findSpec } from '../spec/records.ts';
import { repoOf } from '../state/repo.ts';
import { findThread } from '../state/threads.ts';
import { findWorktree } from '../state/worktrees.ts';
import { lineName, type Ref } from '../state/tickets.ts';
import { IN, writeInputFile } from '../work/input.ts';
import { CI_FILE, writeCiInput } from './ci-state.ts';
import { readPull } from './decide.ts';
import { CI_UNREADABLE_COMMENT, FORK_COMMENT, PR_CHECK_WORKFLOW } from './notices.ts';
import type { FixRecord } from './fix.ts';
import { findPull, headRefOf, type PullRecord, recordPullIn, worktreeBranchOf } from './records.ts';

// What the dispatcher does for a pull request ticket besides its table: docs/pull-requests.md.

/**
 * Whether the ticket is a pull request: recorded so at the factory's decision, or by the poller, which records a
 * triggered pull request as a ticket whose own thread is that pull request. A developer's spec is not, once its build
 * started: from then on it has the rows of a story (developer-spec, design decision 2).
 */
export function isPullTicket({ store }: Pick<HostStepOptions, 'store'>, ticket: Ref): boolean {
  if (findPull(store, ticket) !== undefined) return true;
  return findThread(store, ticket)?.kind === 'pull-request' && findSpec(store, ticket)?.byDeveloper !== true;
}

/** Whether a change asked for on this pull request ticket can only be answered with the fork's notice. */
export function askedForFork({ store }: Pick<HostStepOptions, 'store'>, ticket: Ref): boolean {
  return findPull(store, ticket)?.fork === true;
}

/**
 * Where a run of a pull request ticket works: on the pull request's branch, or for a fork the factory's local one. With a
 * `fix` branch of the factory's, from the fix that waits there.
 */
export function pullWish(repo: string, title: string, pull: PullRecord, { continuing = false, fix }: { continuing?: boolean; fix?: FixRecord | undefined } = {}): TicketWish {
  return {
    repo, title, base: pull.base, branch: worktreeBranchOf(pull), follow: headRefOf(pull), continuing,
    ...(fix?.made === true && { fix: fix.branch }),
  };
}

/** What a run of a pull request ticket is started with: its record, and its CI when GitHub showed it. */
export interface ForRun {
  pull: PullRecord;
  ci: CiRead | undefined;
  /** Why the CI is not there. */
  note?: string | undefined;
}

/**
 * Before a run of a pull request ticket that its decision did not start, such as a fix run: the pull request and its
 * CI read again, and the record brought up to date (its head and base; `fork` stays). Throws when the pull request is not
 * open: its close event ends the ticket, and nothing starts. Throws, and records nothing, when its base branch is not the
 * one its worktree was made from.
 */
export async function readForRun(options: HostStepOptions, ticket: Ref): Promise<ForRun> {
  const gitHub = gitHubFor(options, repoOf(options.store, ticket));
  const read = await readPull(gitHub, ticket);
  if (read.state !== 'open') throw new Error(`Pull request #${ticket.key} of ${ticket.tracker} is closed on GitHub, so nothing was started. Its close ends the ticket.`);
  // Its worktree keeps the base branch it was made from: a run on another base is refused here, said once, not failed.
  const made = findWorktree(options.store, ticket);
  if (made !== undefined && made.base.toLowerCase() !== read.record.base.toLowerCase()) {
    throw new Error(`Pull request #${ticket.key} of ${ticket.tracker} now merges into ${read.record.base}, but the factory works on it from ${made.base}. Change its base back to ${made.base} on GitHub to go on.`);
  }
  const pull = options.store.transaction(db => recordPullIn(db, ticket, read.record));
  const found = await readCi(gitHub, read.commit, { logs: true });
  return found.readable ? { pull, ci: found.ci } : { pull, ci: undefined, note: found.reason };
}

/**
 * Writes what the agents of a pull request ticket's run read besides the ticket: `ci.json` for every run, and for a check
 * the pull request's change against its base branch, from the factory's git. Nothing runs in the sandbox meanwhile.
 */
export async function preparePull(options: HostStepOptions, ticket: Ref, folder: string, workflow: string, { pull, ci, note }: ForRun): Promise<void> {
  if (ci !== undefined) writeCiInput(folder, ci);
  else writeUnknownCi(folder, note ?? 'The CI of this pull request could not be read.');
  // A check has no `update` step, which writes the change for the other workflows.
  if (workflow === PR_CHECK_WORKFLOW) await writeChange(options, { repo: repoOf(options.store, ticket), branch: worktreeBranchOf(pull), base: pull.base, folder });
}

/** `ci.json` when GitHub would not show the CI: no checks, and why. As `writeCiInput`, a link in its place is refused. */
function writeUnknownCi(folder: string, why: string): void {
  const found = lstatSync(join(folder, IN, CI_FILE), { throwIfNoEntry: false });
  if (found !== undefined && !found.isFile()) throw new Error(`${IN}/${CI_FILE} in the worktree is ${found.isSymbolicLink() ? 'a link' : 'no plain file'}, so the CI was not written there, and nothing it leads to was changed.`);
  writeInputFile(folder, CI_FILE, `${JSON.stringify({ state: 'unknown', checks: [], notes: [why] }, null, 2)}\n`);
}

/** Posts that the CI cannot be read, once per event. Returns what to say in `wozka watch` when it could not be posted. */
export async function tellCiUnreadable(options: HostStepOptions, ticket: Ref, event: RecordedEvent): Promise<string | undefined> {
  return await tellOnce(options, ticket, 'ci-unreadable', event, CI_UNREADABLE_COMMENT, 'the notice that its CI cannot be read');
}

/** Posts that the factory cannot push to a fork, once per event that asked for a change. */
export async function tellFork(options: HostStepOptions, ticket: Ref, event: RecordedEvent): Promise<string | undefined> {
  return await tellOnce(options, ticket, 'fork', event, FORK_COMMENT, 'the notice that the factory cannot push to a fork');
}

/** On the pull request itself, which is the ticket's issue: claimed first, and taken back when it could not be posted. */
async function tellOnce(options: HostStepOptions, ticket: Ref, kind: NoticeKind, event: RecordedEvent, text: string, what: string): Promise<string | undefined> {
  const fingerprint = new Bun.CryptoHasher('sha256').update(`event ${event.id}`).digest('hex');
  if (!claimTicketNotice(options.store, ticket, kind, fingerprint)) return undefined;
  try {
    await postOnIssue(options, ticket, text, what);
    return undefined;
  } catch (error) {
    forgetTicketNotice(options.store, ticket, kind, fingerprint);
    return `${lineName(ticket)}: ${what} could not be posted. ${(error as Error).message}`;
  }
}
