import { type HostStepOptions, postOnIssue } from '../host-steps/host-steps.ts';
import { claimTicketNotice, forgetTicketNotice, isTicketNoticeSaid } from '../state/notices.ts';
import type { RunRecord } from '../state/runs.ts';
import { findTicket, type Ref } from '../state/tickets.ts';
import { NOT_APPROVED_COMMENT } from '../triage/notices.ts';
import { postReviewFixFailed, REVIEW_FIX_WORKFLOW } from '../review/notices.ts';
import { postSpecFixFailed } from '../spec/approval.ts';
import { isTerminalTicket } from '../spec/developer.ts';
import { SPEC_FIX_WORKFLOW } from '../spec/input.ts';

// What the ticket is told when its work did not finish, or was refused because files wait for the developer's approval:
// docs/workflows.md. Fixed texts, with nothing of the run's reason, which `wozka watch` shows.

export const WORK_FAILED_COMMENT = 'The work on this ticket did not finish. A comment from someone who can start work on it starts it again.';

/**
 * What `wozka watch` says once when a run of a developer's spec from the terminal did not finish: it has no thread on
 * GitHub, and the handoff starts it again. The handoff names the spec by the ticket's key without `spec-`.
 */
export const terminalFailedLine = ({ tracker, key }: Ref, refused: boolean): string =>
  `Ticket ${key} of ${tracker}: ${refused ? "the build waits for the developer to approve this repo's files" : 'the build did not finish'}. Nothing was posted on GitHub, as a spec from the terminal has no thread there. ` +
  `${refused ? 'Once they are approved, ' : ''}\`wozka spec hand-off ${key.slice('spec-'.length)}\` starts it again.`;

/** A run for work that failed, or that the time limit ended. Not one that was stopped, cancelled or refused. */
export function workFailed(run: Pick<RunRecord, 'state' | 'reason'>): boolean {
  return run.state === 'failed' || (run.state === 'interrupted' && run.reason === 'time-limit');
}

/** A run for work refused because the repo has files that wait for the developer's approval. */
export function workRefused(run: Pick<RunRecord, 'state' | 'reason'>): boolean {
  return run.state === 'refused' && run.reason === 'not-approved';
}

/** A run for work that ended without finishing, in a way that the ticket is told and a comment starts it again. */
export function workStopped(run: Pick<RunRecord, 'state' | 'reason'>): boolean {
  return workFailed(run) || workRefused(run);
}

/** Whether the comment was posted for this run, or is being posted. */
export function isWorkFailedTold({ store }: Pick<HostStepOptions, 'store'>, run: RunRecord): boolean {
  return isTicketNoticeSaid(store, run.ticket, 'work-failed', fingerprintOf(run));
}

/**
 * Posts the comment on the ticket's issue, once per run that failed, reached its time limit or was refused for files that
 * wait for approval, while the ticket is in `spec`, `spec-approval` or `build`. For a developer's spec pull request that is
 * the spec pull request, its own thread, until the code pull request moved it to `review`. For a fix run that failed or
 * reached its time limit while the ticket is in `review`, the comment of the review loop on its open pull request; for a
 * `spec-fix` in `spec-approval`, the comment of the spec approval on the spec pull request. Returns what to say in
 * `wozka watch` when it could not be posted: then a later call tries again. For a developer's spec from the terminal
 * nothing is posted, and the line for `wozka watch` is returned once, with how to start it again.
 */
export async function tellWorkFailed(options: HostStepOptions, run: RunRecord): Promise<string | undefined> {
  const { ticket } = run;
  const stage = findTicket(options.store, ticket)?.stage;
  if (run.workflow === REVIEW_FIX_WORKFLOW && stage === 'review') {
    return await tellOnce(options, run, workFailed(run), 'the notice that the changes for the review did not finish', () => postReviewFixFailed(options, run));
  }
  if (run.workflow === SPEC_FIX_WORKFLOW && stage === 'spec-approval') {
    return await tellOnce(options, run, workFailed(run), 'the notice that the changes to the spec did not finish', () => postSpecFixFailed(options, run));
  }
  if (!workStopped(run) || !stillAtWork(options, ticket)) return undefined;
  const refused = workRefused(run);
  // A developer's spec from the terminal: said in `wozka watch` once, as there is nowhere on GitHub to post it.
  if (isTerminalTicket(ticket)) return claimTicketNotice(options.store, ticket, 'work-failed', fingerprintOf(run)) ? terminalFailedLine(ticket, refused) : undefined;
  const what = refused ? 'the notice that files wait for approval' : 'the notice that the work did not finish';
  return await tellOnce(options, run, true, what, () => postOnIssue(options, ticket, refused ? NOT_APPROVED_COMMENT : WORK_FAILED_COMMENT, what));
}

/** Posts a notice of the run once: claimed first, and taken back when it could not be posted. */
async function tellOnce(options: HostStepOptions, run: RunRecord, due: boolean, what: string, post: () => Promise<unknown>): Promise<string | undefined> {
  const { ticket } = run;
  const fingerprint = fingerprintOf(run);
  if (!due || !claimTicketNotice(options.store, ticket, 'work-failed', fingerprint)) return undefined;
  try {
    await post();
    return undefined;
  } catch (error) {
    forgetTicketNotice(options.store, ticket, 'work-failed', fingerprint);
    return `Ticket ${ticket.key} of ${ticket.tracker}: ${what} could not be posted. ${(error as Error).message}`;
  }
}

/** The notice store takes a SHA-256: of the run's id. */
const fingerprintOf = (run: RunRecord): string => new Bun.CryptoHasher('sha256').update(`run ${run.id}`).digest('hex');

function stillAtWork({ store }: HostStepOptions, ticket: Ref): boolean {
  const stage = findTicket(store, ticket)?.stage;
  return stage === 'spec' || stage === 'spec-approval' || stage === 'build';
}
