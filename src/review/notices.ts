import { type HostStepOptions, postOnThread } from '../host-steps/host-steps.ts';
import { findSpec, isOfSpec } from '../spec/records.ts';
import { eventIn } from '../state/events.ts';
import type { RunRecord } from '../state/runs.ts';
import { threadsOf } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';

// What the pull request is told when a fix run did not finish: docs/workflows.md. A fixed text, with nothing of the
// run's reason, which `wozka watch` shows.

/** The workflow of a fix run, as the dispatcher names it. */
export const REVIEW_FIX_WORKFLOW = 'review-fix';

export const REVIEW_FIX_FAILED_COMMENT = 'The changes asked for in the review did not finish. A review or a comment from someone who can start work starts them again.';

/**
 * Where the notice of a fix run goes: the ticket's pull request that is recorded as open. Of several, the one whose event
 * started the run (`event`), or else the oldest that is not the spec's.
 */
export function openPullRequestOf({ store }: Pick<HostStepOptions, 'store'>, ticket: Ref, event: number | null = null): Ref | undefined {
  const open = threadsOf(store, ticket).filter(thread => thread.kind === 'pull-request' && thread.open);
  const spec = findSpec(store, ticket);
  const code = open.filter(({ tracker, key }) => !isOfSpec(spec, { tracker, thread: key }));
  const by = event === null ? undefined : store.transaction(db => eventIn(db, event));
  const pull = code.find(({ tracker, key }) => by !== undefined && key === by.thread && tracker.toLowerCase() === by.tracker.toLowerCase()) ?? code[0] ?? open.at(-1);
  return pull === undefined ? undefined : { tracker: pull.tracker, key: pull.key };
}

/** Posts the notice of a failed fix run on the ticket's open pull request, of several by `openPullRequestOf`. Throws when there is none, or GitHub refused it. */
export async function postReviewFixFailed(options: HostStepOptions, run: RunRecord): Promise<void> {
  const pull = openPullRequestOf(options, run.ticket, run.event);
  if (pull === undefined) throw new Error('The ticket has no open pull request to post it on.');
  await postOnThread(options, run.ticket, pull, REVIEW_FIX_FAILED_COMMENT, 'the notice that the changes for the review did not finish');
}
