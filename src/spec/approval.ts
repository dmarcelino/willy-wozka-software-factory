import { type HostStepOptions, postOnThread } from '../host-steps/host-steps.ts';
import type { RecordedEvent } from '../state/events.ts';
import { claimTicketNotice, forgetTicketNotice } from '../state/notices.ts';
import type { RunRecord } from '../state/runs.ts';
import type { Ref } from '../state/tickets.ts';
import { findSpec, isOfSpec, type SpecRecord } from './records.ts';

// The approval of a story's spec: docs/stories.md. Which approval starts the build, and what the spec pull request is
// told when one does not. Fixed texts, with nothing of a run's reason, which `wozka watch` shows.

export const STALE_APPROVAL_COMMENT = 'This approval was for an earlier version of the spec. Approve the current version to start the build.';
export const SPEC_FIX_FAILED_COMMENT = 'The changes to the spec did not finish. A review or a comment from someone who can start work starts them again.';

/**
 * What an approval event of a ticket in `spec-approval` does. `valid`: it starts `workflow`, once the worktree's branch
 * is found at `commit`. `elsewhere`: not of the spec pull request. `stale`: for another commit than the one the factory
 * last pushed or took, or made before GitHub's time after that push or when it first read the commit it took, or that
 * time is not known. `nothing`: there is no open spec pull request to approve, or no workflow for it.
 */
export type Verdict = { result: 'valid'; workflow: string; commit: string } | { result: 'elsewhere' | 'stale' | 'nothing' };

export function judgeApproval(record: SpecRecord | undefined, event: Pick<RecordedEvent, 'kind' | 'tracker' | 'thread' | 'commit' | 'happenedAt'>): Verdict {
  if (event.kind !== 'approval' || record === undefined || record.closed || record.thread === undefined || record.pushedCommit === undefined) return { result: 'nothing' };
  if (!isOfSpec(record, event)) return { result: 'elsewhere' };
  // The head that GitHub said when the poller read the approval, against the factory's own record of its push.
  if (event.commit === undefined || event.commit !== record.pushedCommit) return { result: 'stale' };
  // The poller reads the head when it reads the approval, which can be after a push that came later than the approval.
  // Both times are GitHub's, in whole seconds: one in the same second as the push counts as before it. For a person's
  // commit that the factory took, the time it first read that commit: src/spec/take.ts.
  const since = record.takenAt ?? record.pushedAt;
  if (since === undefined || !(Date.parse(event.happenedAt) > Date.parse(since))) return { result: 'stale' };
  if (record.thenWorkflow === undefined) return { result: 'nothing' };
  return { result: 'valid', workflow: record.thenWorkflow, commit: record.pushedCommit };
}

/** The ticket's open spec pull request, or undefined. */
export function specPullOf(record: SpecRecord | undefined): Ref | undefined {
  return record === undefined || record.closed || record.thread === undefined ? undefined : { tracker: record.repo, key: record.thread };
}

/** Posts the notice of a failed `spec-fix` on the ticket's open spec pull request. Throws when there is none, or GitHub refused it. */
export async function postSpecFixFailed(options: HostStepOptions, run: RunRecord): Promise<void> {
  const pull = specPullOf(findSpec(options.store, run.ticket));
  if (pull === undefined) throw new Error('The ticket has no open spec pull request to post it on.');
  await postOnThread(options, run.ticket, pull, SPEC_FIX_FAILED_COMMENT, 'the notice that the changes to the spec did not finish');
}

/**
 * Posts on the spec pull request, once per `fingerprint` of `kind`: claimed first, and taken back when it could not be
 * posted. Returns what to say in `wozka watch` when it could not: then a later call tries again.
 */
export async function postOnSpecOnce(
  options: HostStepOptions,
  ticket: Ref,
  record: SpecRecord | undefined,
  { kind, fingerprint, text, what }: { kind: 'stale-approval' | 'not-taken'; fingerprint: string; text: string; what: string }
): Promise<string | undefined> {
  const pull = specPullOf(record);
  if (pull === undefined || !claimTicketNotice(options.store, ticket, kind, fingerprint)) return undefined;
  try {
    await postOnThread(options, ticket, pull, text, what);
    return undefined;
  } catch (error) {
    forgetTicketNotice(options.store, ticket, kind, fingerprint);
    return `Ticket ${ticket.key} of ${ticket.tracker}: ${what} could not be posted. ${(error as Error).message}`;
  }
}

/** Tells the spec pull request, once per event, that an approval was for an earlier version of the spec. */
export async function tellStaleApproval(options: HostStepOptions, ticket: Ref, record: SpecRecord | undefined, event: Pick<RecordedEvent, 'id'>): Promise<string | undefined> {
  const fingerprint = new Bun.CryptoHasher('sha256').update(`event ${event.id}`).digest('hex');
  return await postOnSpecOnce(options, ticket, record, { kind: 'stale-approval', fingerprint, text: STALE_APPROVAL_COMMENT, what: 'the notice that the approval was for an earlier version of the spec' });
}
