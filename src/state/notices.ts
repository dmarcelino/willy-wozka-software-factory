import type { Database } from 'bun:sqlite';
import { chooseRepoIn } from './jira.ts';
import { now, type Store } from './store.ts';
import { moveTicketIn, type Ref, type Stage, ticketId } from './tickets.ts';
import { type RoutedBy, routeIn } from './runs.ts';

// What the factory told a ticket once, and the route a triage chose: docs/state.md. A notice holds no text, only its
// kind and a fingerprint of what it was about.

/**
 * `replies`: a `reply` step was counted for the circuit breaker (`countRepliesStep`). `pull-request-closed`: the issue
 * was told that a pull request was closed without a merge. `closing-pull-request`: a pull request was told that it is
 * closed because its issue was. `spec-closed`: a spec pull request was told that the build is in the code pull request.
 * `stale-approval`: a spec pull request was told that an approval was for another commit. `not-taken`: a spec pull
 * request was told that the commits a person pushed to its spec branch were not taken. `no-transition`: the issue in Jira
 * was told that its workflow offers no transition for a stage, once per stage. `text-changed`: the ticket was told that its
 * title or text waits for a confirmation, once per record that waits. `text-changed-counted`: that comment was counted for the
 * circuit breaker (`countOnce`), however often posting it is tried. `fix-pull-request`: a pull request that was handed over was
 * told of the pull request with its fix, and `fix-commit`: of this commit in it.
 */
export const NOTICE_KINDS = ['held-back', 'not-approved', 'work-failed', 'replies', 'pull-request-closed', 'closing-pull-request', 'spec-closed', 'stale-approval', 'ci-unreadable', 'fork', 'spec-check', 'spec-start', 'not-taken', 'no-transition', 'text-changed', 'text-changed-counted', 'fix-pull-request', 'fix-commit'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const FINGERPRINT = /^(?:-|[0-9a-f]{64})$/;

/**
 * Records that a notice is to be said, before it is posted. Returns false, and changes nothing, when it was said
 * already. `forgetTicketNotice` takes it back when posting failed.
 */
export function claimTicketNotice(store: Store, ticket: Ref, kind: NoticeKind, fingerprint = '-'): boolean {
  assertNotice(kind, fingerprint);
  return store.transaction(
    db => db.run('INSERT INTO notice (ticket_id, kind, fingerprint, said_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [ticketId(db, ticket), kind, fingerprint, now()]).changes === 1
  );
}

export function forgetTicketNotice(store: Store, ticket: Ref, kind: NoticeKind, fingerprint = '-'): void {
  assertNotice(kind, fingerprint);
  store.transaction(db => db.run('DELETE FROM notice WHERE ticket_id = ? AND kind = ? AND fingerprint = ?', [ticketId(db, ticket), kind, fingerprint]));
}

export function isTicketNoticeSaid(store: Store, ticket: Ref, kind: NoticeKind, fingerprint = '-'): boolean {
  assertNotice(kind, fingerprint);
  return store.transaction(db => db.query('SELECT 1 FROM notice WHERE ticket_id = ? AND kind = ? AND fingerprint = ?').get(ticketId(db, ticket), kind, fingerprint) !== null);
}

/**
 * Within the transaction that ends a triage run: records the workflow it chose, and moves its ticket from `from` to
 * `spec`. With `repo`, it records the repo that the triage of a Jira ticket chose too. Throws, and so undoes the end of the run, when the ticket is no longer in `from`.
 */
export function routeTicketIn(db: Database, ticket: Ref, run: number, route: { workflow: string; by: RoutedBy; repo?: string | undefined }, from: Stage): void {
  routeIn(db, run, route.workflow, route.by);
  if (route.repo !== undefined) chooseRepoIn(db, ticket, route.repo);
  if (!moveTicketIn(db, ticket, from, 'spec')) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no longer in ${from}, so it was not routed`);
}

function assertNotice(kind: NoticeKind, fingerprint: string): void {
  if (!NOTICE_KINDS.includes(kind) || !FINGERPRINT.test(fingerprint)) throw new Error('This is no notice the factory knows, so nothing was recorded');
}
