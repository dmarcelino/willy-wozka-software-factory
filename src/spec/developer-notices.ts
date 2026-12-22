import { type HostStepOptions, postOnIssue } from '../host-steps/host-steps.ts';
import type { RecordedEvent } from '../state/events.ts';
import { claimTicketNotice, forgetTicketNotice, type NoticeKind } from '../state/notices.ts';
import type { Ref } from '../state/tickets.ts';
import { isChangeName } from './records.ts';

// The comments of a developer's spec pull request: developer-spec, design decision 11. Fixed texts, with only names
// and commits from the factory's own git, each claimed before it is posted.

/** On a spec pull request whose light check failed: each problem, and how to go on. */
export function specCheckComment(problems: readonly string[]): string {
  return [
    'This spec cannot be built yet:',
    '',
    ...problems.map(problem => `- ${problem}`),
    '',
    'Push the missing parts to this branch, then comment on this pull request: the factory checks it again as it is then.',
  ].join('\n');
}

/** On a spec pull request whose build starts: what is built, and what is not taken. */
export function specStartComment(change: string, commit: string): string {
  if (!isChangeName(change)) throw new Error('This is not the name of an OpenSpec change, so nothing was posted');
  return [
    `The factory builds the change \`${change}\` at commit \`${commit.slice(0, 12)}\`.`,
    '',
    '- Later pushes to this branch are not taken.',
    '- Changes go through the code pull request that the factory opens.',
    '- This pull request will be closed once the code pull request exists. Its branch stays.',
  ].join('\n');
}

/** Posts that the check failed, once per event and commit. Returns what to say in `wozka watch` when it could not be posted. */
export async function tellSpecCheck(options: HostStepOptions, ticket: Ref, event: RecordedEvent, commit: string, problems: readonly string[]): Promise<string | undefined> {
  return await tellOnce(options, ticket, 'spec-check', `event ${event.id} ${commit}`, specCheckComment(problems), 'the notice that the spec cannot be built yet');
}

/** Posts that the build starts, once per event, also when its run is continued. */
export async function tellSpecStart(options: HostStepOptions, ticket: Ref, event: number, change: string, commit: string): Promise<string | undefined> {
  return await tellOnce(options, ticket, 'spec-start', `event ${event}`, specStartComment(change, commit), 'the notice that the build of the spec starts');
}

/** On the spec pull request, which is the ticket's own thread: claimed first, and taken back when it could not be posted. */
async function tellOnce(options: HostStepOptions, ticket: Ref, kind: NoticeKind, of: string, text: string, what: string): Promise<string | undefined> {
  const fingerprint = new Bun.CryptoHasher('sha256').update(of).digest('hex');
  if (!claimTicketNotice(options.store, ticket, kind, fingerprint)) return undefined;
  try {
    await postOnIssue(options, ticket, text, what);
    return undefined;
  } catch (error) {
    forgetTicketNotice(options.store, ticket, kind, fingerprint);
    return `${ticket.tracker} #${ticket.key}: ${what} could not be posted. ${(error as Error).message}`;
  }
}
