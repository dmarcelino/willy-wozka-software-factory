import { TRIAGE_WORKFLOW } from '../engine/engine.ts';
import type { SpecRecord } from '../spec/records.ts';
import { eventIn, type RecordedEvent } from '../state/events.ts';
import { repoIfChosen } from '../state/repo.ts';
import { runsOf } from '../state/runs.ts';
import type { Store } from '../state/store.ts';
import { type Thread, threadsOf } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { worktreesOf } from '../state/worktrees.ts';

// The code pull requests of a ticket, and what a merge or a close of one means when there are several: docs/superprojects.md.

/** A pull request as the table reads it. */
export type Pull = Pick<Thread, 'tracker' | 'key' | 'open' | 'outcome'>;

/**
 * What an event of a pull request of a ticket with several repos leads to. `settle`: it was merged, and another is open or
 * still to be opened.
 * `drop`: it was closed without a merge, and another is open. `end` and `over`: it was the last one, and the ticket ends or
 * starts over. `ready`: a draft was marked ready. `nothing`: it is not one of these, or was opened again since.
 */
export type PullOutcome = 'settle' | 'drop' | 'end' | 'over' | 'ready' | 'nothing';

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** Whether an event is of this thread: by its repo too, as pull requests in two repos can have the same number. */
export const isOn = ({ tracker, key }: Pick<Thread, 'tracker' | 'key'>, event: Pick<RecordedEvent, 'tracker' | 'thread'>): boolean => event.thread === key && same(event.tracker, tracker);

/**
 * The table of design decision 10 of superprojects, on the ticket's code pull requests as they are recorded now. `unopened`:
 * the repos with a change that has yet to get its pull request. A merge does not end the ticket then.
 */
export function outcomeOf(pulls: readonly Pull[], event: Pick<RecordedEvent, 'tracker' | 'thread' | 'kind'>, unopened: readonly string[] = []): PullOutcome {
  const pull = pulls.find(one => isOn(one, event));
  if (pull === undefined) return 'nothing';
  const others = pulls.filter(one => one !== pull);
  if (event.kind === 'ready') return pull.open ? 'ready' : 'nothing';
  if (event.kind === 'merged') return unopened.length > 0 || others.some(({ open }) => open) ? 'settle' : 'end';
  // Closed and opened again before anybody looked: it is as open as before.
  if (event.kind !== 'closed' || pull.open) return 'nothing';
  if (others.some(({ open }) => open)) return 'drop';
  // How one of an earlier version ended may not be known. It does not count as merged.
  return others.some(({ outcome }) => outcome === 'merged') ? 'end' : 'over';
}

/** The ticket's pull requests that are not its spec's, the oldest first. */
export function codePulls(store: Store, ticket: Ref, spec: SpecRecord | undefined): Thread[] {
  const isSpec = ({ tracker, key }: Thread) => key === spec?.thread && same(tracker, spec.repo);
  return threadsOf(store, ticket).filter(thread => thread.kind === 'pull-request' && !isSpec(thread));
}

/**
 * Those of the ticket's work since it last started over. The triage after a start over is for a comment that came after
 * the earlier pull requests were opened, by the same clock of GitHub's; those of this work are opened after the triage.
 */
export function currentPulls(store: Store, ticket: Ref, spec: SpecRecord | undefined): Thread[] {
  const triaged = runsOf(store, ticket).filter(({ workflow }) => workflow === TRIAGE_WORKFLOW).at(-1)?.event ?? undefined;
  const since = triaged === undefined ? undefined : store.transaction(db => eventIn(db, triaged)?.happenedAt);
  return codePulls(store, ticket, spec).filter(({ recordedAt }) => since === undefined || (recordedAt !== undefined && Date.parse(recordedAt) >= Date.parse(since)));
}

/** Those that are open, as the poller last saw them. */
export const openCodePulls = (store: Store, ticket: Ref, spec: SpecRecord | undefined): Thread[] => currentPulls(store, ticket, spec).filter(({ open }) => open);

/**
 * Whether the ticket works on several repos: by its worktrees, and once an interrupted end removed them, by a pull request
 * in another repo than the ticket's own.
 */
export function hasSeveralRepos(store: Store, ticket: Ref, spec: SpecRecord | undefined): boolean {
  if (worktreesOf(store, ticket).length > 1) return true;
  const own = repoIfChosen(store, ticket);
  return own !== undefined && currentPulls(store, ticket, spec).some(({ tracker }) => !same(tracker, own));
}
