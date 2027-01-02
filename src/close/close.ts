import { join } from 'node:path';
import type { Engine } from '../engine/engine.ts';
import { placeOf, readProject } from '../config/machine.ts';
import { GitHubError } from '../github/api.ts';
import { isAppUnusable } from '../github/app.ts';
import { gitHubFor, type HostStepOptions, postOnIssue, postOnThread } from '../host-steps/host-steps.ts';
import { headOf } from '../poller/items.ts';
import { endTicket, endTriage, resetTicketPart, triageCopyOf } from '../sandbox/ticket-sandbox.ts';
import { JiraError } from '../jira/api.ts';
import { findFix, isFixCommit } from '../pull/fix.ts';
import { closeSpecIn, findSpec, isOfSpec, specBranchOf, type SpecRecord } from '../spec/records.ts';
import { eventsOf, finishEventIn, type RecordedEvent } from '../state/events.ts';
import { forgetRepoIn, isJiraTicket } from '../state/jira.ts';
import { claimTicketNotice, isTicketNoticeSaid } from '../state/notices.ts';
import { repoIfChosen, repoOf } from '../state/repo.ts';
import { type Thread, threadsOf } from '../state/threads.ts';
import { findTicket, moveTicketIn, type Ref, type Stage } from '../state/tickets.ts';
import { type PartRecord, type WorktreeRecord, worktreesOf } from '../state/worktrees.ts';
import { Clone, CommitGone } from '../worktree/clone.ts';
import { isWithin } from '../worktree/push.ts';
import { currentPulls, type Pull } from './pulls.ts';

// The close stage: docs/review.md. A merge or a close of the issue ends a ticket; a pull request closed without a merge
// starts it over. Each part can be repeated after a kill: GitHub first, because deleting the branch needs the worktree
// record that the removal forgets, then the machine, then the stage in one transaction.

export interface CloseOptions extends HostStepOptions {
  engine: Pick<Engine, 'forget'>;
  /** A line for the developer in `wozka watch`. Never a text of GitHub's besides its reason for a refusal. */
  say: (line: string) => void;
}

/** The comment on a pull request that the factory closes because its issue was closed. */
export const CLOSING_COMMENT = 'This pull request is closed because its issue was closed. The factory stopped its work on the ticket.';

/** The comment on a spec pull request that is still open when its ticket ends. */
export const SPEC_ENDED_COMMENT = 'This spec pull request is closed because the ticket ended.';

/** The comment on the issue when its pull request was closed without a merge. */
/** With `branchStays` when GitHub kept the branch, or the factory did not make it. */
export const pullRequestClosedComment = (link: string, branchStays = false): string =>
  branchStays
    ? `Pull request ${link} was closed without a merge, so its worktree and sandbox were removed. Its branch stays on GitHub. Comment here to ask the factory for a change: it triages the ticket again.`
    : `Pull request ${link} was closed without a merge, so its branch, worktree and sandbox were removed. Comment here to ask the factory for a change: it triages the ticket again.`;

/** The same for a ticket with several repos, once all its pull requests are closed. `stay` are the repos whose branch GitHub kept. */
export const pullRequestsClosedComment = (links: readonly string[], stay: readonly string[] = []): string =>
  links.length === 1
    ? pullRequestClosedComment(links[0]!, stay.length > 0)
    : `The pull requests ${links.slice(0, -1).join(', ')} and ${links.at(-1)} were closed without a merge, so their branches, worktrees and sandbox were removed.` +
      `${stay.length === 0 ? '' : ` The branch stays on GitHub in ${stay.join(', ')}.`} Comment here to ask the factory for a change: it triages the ticket again.`;

/** The comment on the issue of a ticket with several repos that ended with some of its pull requests closed without a merge. */
export const partlyMergedComment = (pulls: readonly Pull[]): string =>
  `The factory's work on this ticket ended, and not all of its pull requests were merged:\n\n${pulls.map(pull => `- ${linkTo(pull)}: ${howEnded(pull)}`).join('\n')}\n\nThis issue was left as it is.`;

const linkTo = ({ tracker, key }: Pick<Pull, 'tracker' | 'key'>): string => `https://${tracker}/pull/${key}`;
const howEnded = ({ outcome }: Pull): string => (outcome === 'merged' ? 'merged' : outcome === 'closed' ? 'closed without a merge' : 'closed, and how is not known');

/** The stages a merge or a close of the issue ends. */
export const ENDING: readonly Stage[] = ['spec', 'spec-approval', 'build', 'review'];
/** The stages a merge or a close of its own pull request ends a pull request ticket in: also while its CI is waited for. */
export const PULL_ENDING: readonly Stage[] = ['triage', ...ENDING];
/** The stages a pull request closed without a merge starts over from. */
export const STARTING_OVER: readonly Stage[] = ['spec-approval', 'build', 'review'];

/** What the close did, for `wozka watch`. */
export interface Closed {
  result: 'ended' | 'over' | 'nothing';
  /** What became of the ticket's branch on GitHub. */
  branch: 'deleted' | 'gone' | 'stays' | 'kept' | 'none';
  /** The pull requests closed because the issue was. */
  closedPullRequests: number[];
  /** A developer's spec whose code pull request was closed without a merge: its spec stays in the closed pull requests. */
  codeClosed?: boolean | undefined;
  /** For a ticket with several repos: how many of its pull requests were merged, and how many were not. */
  pulls?: { merged: number; others: number } | undefined;
}

/** Whether these events of the ticket end it: a merge, or a close of its issue. */
export const endsTicket = (events: readonly RecordedEvent[]): boolean => events.some(({ kind }) => kind === 'merged' || kind === 'ticket-closed');

/** The close of a pull request without a merge among the events, the first, or undefined. */
export const closedWithoutMerge = (events: readonly RecordedEvent[]): RecordedEvent | undefined => events.find(({ kind }) => kind === 'closed');

/** What the close parts need, read before anything is removed. */
interface Known {
  stage: Stage | undefined;
  worktree: WorktreeRecord | undefined;
  /** That worktree, and those of the submodules. */
  parts: PartRecord[];
  folders: string[];
  /** The ticket's spec record: kept at the end and at a start over, so that a repeat finds it. */
  spec: SpecRecord | undefined;
}

function known(options: CloseOptions, ticket: Ref): Known {
  const parts = worktreesOf(options.store, ticket);
  const worktree = parts.find(({ path }) => path === '');
  const copy = triageCopyOf(options, ticket);
  const folders = [...(worktree === undefined ? [] : [join(options.layout.worktrees, worktree.folder)]), ...(copy === undefined ? [] : [copy])];
  return { stage: findTicket(options.store, ticket)?.stage, worktree, parts, folders, spec: findSpec(options.store, ticket) };
}

/**
 * Ends a ticket on a merge or a close of its issue (`events`, its new events). When its issue was closed, a pull request
 * of it that is open on GitHub gets the closing comment and is closed. A spec pull request still open then gets the
 * comment that the ticket ended, and is closed. Then the branches the factory made are deleted on GitHub, what the
 * factory made on the machine is removed, and the ticket moves to `ended` with all its new events done. Throws when a
 * call to GitHub got no answer: the ticket stays where it is, and the next pass repeats the end.
 */
export async function closeTicket(options: CloseOptions, ticket: Ref, events: readonly RecordedEvent[], { pull = false, developer = false }: { pull?: boolean; developer?: boolean } = {}): Promise<Closed> {
  if (developer) return await endDeveloperSpec(options, ticket, events);
  const ending = pull ? PULL_ENDING : ENDING;
  const first = known(options, ticket);
  if (first.stage === undefined || !ending.includes(first.stage)) return { result: 'nothing', branch: 'none', closedPullRequests: [] };
  // A pull request ticket: its pull request was closed by a person, and its branch is the author's. Nothing is posted or
  // closed on GitHub, and only the factory's own fix branch is deleted: docs/pull-requests.md.
  const closedPullRequests = !pull && events.some(({ kind }) => kind === 'ticket-closed') ? await closePullRequests(options, ticket) : [];
  if (!pull) await closeOpenSpec(options, ticket, first.spec);
  // A story that ends before its build never pushed the ticket's branch: that it is gone is no news.
  const { branch } = pull ? { branch: first.worktree === undefined ? ('none' as const) : ('kept' as const) } : await deleteBranches(options, ticket, first, { events, quietGone: first.stage === 'spec-approval' });
  if (pull) await deleteFixBranch(options, ticket);
  else await deleteSpecBranch(options, ticket, first.spec, first.worktree);
  // Before anything is removed: what tells a ticket with several repos is its worktrees. Repeated without them, it was done.
  const pulls = !pull && first.parts.length > 1 ? await finishIssue(options, ticket, first, events) : undefined;
  await removeAll(options, ticket, first);
  options.store.transaction(db => {
    const stage = findTicket(options.store, ticket)?.stage;
    if (stage !== undefined && ending.includes(stage)) moveTicketIn(db, ticket, stage, 'ended');
    for (const event of eventsOf(options.store, ticket)) if (event.state === 'new') finishEventIn(db, event.id);
  });
  return { result: 'ended', branch, closedPullRequests, ...(pulls !== undefined && { pulls }) };
}

/**
 * Ends a developer's spec, in any stage from `triage` on: design decision 10 of developer-spec. Its run was cancelled
 * first. The factory's own branch is deleted on GitHub, never the developer's spec branch, and nothing is posted or
 * closed: the spec pull request and the code pull request were closed by a person, or merged. Then what the factory made
 * on the machine is removed, and the ticket moves to `ended` with all its new events done. There is no start over: there
 * is no issue to start over on.
 */
async function endDeveloperSpec(options: CloseOptions, ticket: Ref, events: readonly RecordedEvent[]): Promise<Closed> {
  const first = known(options, ticket);
  if (first.stage === undefined || !PULL_ENDING.includes(first.stage)) return { result: 'nothing', branch: 'none', closedPullRequests: [] };
  // Before the build pushed, the factory's branch is not on GitHub: that it is gone is no news.
  const { branch } = await deleteBranches(options, ticket, first, { events, quietGone: first.stage !== 'build' && first.stage !== 'review' });
  const pulls = first.parts.length > 1 ? countOf(currentPulls(options.store, ticket, first.spec)) : undefined;
  await removeAll(options, ticket, first);
  options.store.transaction(db => {
    const stage = findTicket(options.store, ticket)?.stage;
    if (stage !== undefined && PULL_ENDING.includes(stage)) moveTicketIn(db, ticket, stage, 'ended');
    if (first.spec !== undefined && !first.spec.closed) closeSpecIn(db, ticket);
    for (const event of eventsOf(options.store, ticket)) if (event.state === 'new') finishEventIn(db, event.id);
  });
  const codeClosed = !events.some(({ kind }) => kind === 'merged') && events.some(event => event.kind === 'closed' && !isOfSpec(first.spec, event));
  return { result: 'ended', branch, closedPullRequests: [], codeClosed, ...(pulls !== undefined && pulls.merged + pulls.others > 0 && { pulls }) };
}

/**
 * Starts a ticket over whose code pull request, or in `spec-approval` whose spec pull request, was closed without a
 * merge (`closed`, that event). The issue is told once, with the link to that pull request; the branches the factory made
 * are deleted on GitHub, and what the factory made on the machine is removed. The ticket moves to `questions`, with the
 * close and the events recorded before it done: a comment after it stays new, and is triaged. The spec record is kept,
 * marked closed: the next spec push replaces it. A Jira ticket of a project with several repos forgets its repo with the
 * move, so that the next triage can choose another. With several repos, `closed` is the last of the closes, and the one
 * comment links every pull request.
 */
export async function startOver(options: CloseOptions, ticket: Ref, closed: RecordedEvent): Promise<Closed> {
  const first = known(options, ticket);
  if (first.stage === undefined || !STARTING_OVER.includes(first.stage)) return { result: 'nothing', branch: 'none', closedPullRequests: [] };
  // The branches first, so that the comment says what became of the closed pull request's.
  const { branch, stay } = await deleteBranches(options, ticket, first, { events: [closed], quietGone: first.stage === 'spec-approval' });
  const spec = await deleteSpecBranch(options, ticket, first.spec, first.worktree);
  const ofSpec = isOfSpec(first.spec, closed);
  const stays = ofSpec ? spec : branch;
  const pulls = ofSpec || first.parts.length < 2 ? [] : currentPulls(options.store, ticket, first.spec);
  const links = pulls.map(linkTo);
  const text = links.length > 0 ? pullRequestsClosedComment(links, stay) : pullRequestClosedComment(linkTo({ tracker: closed.tracker, key: closed.thread }), stays === 'stays' || stays === 'kept');
  await tellClosed(options, ticket, closed, text);
  await removeAll(options, ticket, first);
  // Read before the transaction, so that a mistake in the file leaves the ticket for the next pass.
  const choosesAgain = isJiraTicket(ticket) && (readProject(options.layout.config, placeOf(ticket))?.repos.length ?? 0) > 1;
  options.store.transaction(db => {
    const stage = findTicket(options.store, ticket)?.stage;
    if (stage !== undefined && STARTING_OVER.includes(stage) && moveTicketIn(db, ticket, stage, 'questions') && choosesAgain) forgetRepoIn(db, ticket);
    if (first.spec !== undefined && !first.spec.closed) closeSpecIn(db, ticket);
    for (const event of eventsOf(options.store, ticket)) if (event.state === 'new' && event.id <= closed.id) finishEventIn(db, event.id);
  });
  return { result: 'over', branch, closedPullRequests: [], ...(pulls.length > 0 && { pulls: countOf(pulls) }) };
}

/**
 * Ends a spec from the terminal that the developer drops before its code pull request exists: `wozka spec drop`, design
 * decision 7 of developer-spec. The caller refused an active run and a recorded pull request. The ticket's own branch is
 * deleted on GitHub only when `pushed`, that is when a failed run pushed it; then Archon's folders, the sandbox, the worktree
 * with its local branch, and the ticket moves to `ended` from whichever stage it is in, its spec record closed and its new
 * events done. Posts nothing. Repeating it finishes what was interrupted.
 */
export async function dropTicket(options: CloseOptions, ticket: Ref, { pushed }: { pushed: boolean }): Promise<Closed> {
  const first = known(options, ticket);
  if (first.stage === undefined || first.stage === 'ended') return { result: 'nothing', branch: 'none', closedPullRequests: [] };
  const { branch } = pushed ? await deleteBranches(options, ticket, first) : { branch: 'none' as const };
  await removeAll(options, ticket, first);
  options.store.transaction(db => {
    const stage = findTicket(options.store, ticket)?.stage;
    if (stage !== undefined && stage !== 'ended') moveTicketIn(db, ticket, stage, 'ended');
    if (first.spec !== undefined && !first.spec.closed) closeSpecIn(db, ticket);
    for (const event of eventsOf(options.store, ticket)) if (event.state === 'new') finishEventIn(db, event.id);
  });
  return { result: 'ended', branch, closedPullRequests: [] };
}

/** The issue told once per close event. Posted also on a paused ticket, and not counted. */
async function tellClosed(options: CloseOptions, ticket: Ref, closed: RecordedEvent, text: string): Promise<void> {
  const fingerprint = fingerprintOf(`${closed.tracker} ${closed.key}`);
  if (isTicketNoticeSaid(options.store, ticket, 'pull-request-closed', fingerprint)) return;
  // On GitHub or in Jira, where the ticket is. A repeated try finds the comment that an earlier one posted without recording it.
  await refusedIsSaid(options, ticket, () => postOnIssue(options, ticket, text, 'the notice that the pull request was closed', { uncounted: true }));
  claimTicketNotice(options.store, ticket, 'pull-request-closed', fingerprint);
}

/** Each recorded pull request of the ticket that is open on GitHub: the closing comment once, then closed. */
async function closePullRequests(options: CloseOptions, ticket: Ref): Promise<number[]> {
  const closed: number[] = [];
  for (const thread of threadsOf(options.store, ticket).filter(({ kind }) => kind === 'pull-request')) {
    const gitHub = gitHubFor(options, thread.tracker);
    const number = Number(thread.key);
    if ((await gitHub.pullRequest(number)).state !== 'open') continue;
    const fingerprint = fingerprintOf(`${thread.tracker} ${thread.key}`);
    if (!isTicketNoticeSaid(options.store, ticket, 'closing-pull-request', fingerprint)) {
      await refusedIsSaid(options, ticket, () => postOnThread(options, ticket, thread, CLOSING_COMMENT, 'the comment that closes the pull request', { uncounted: true }));
      claimTicketNotice(options.store, ticket, 'closing-pull-request', fingerprint);
    }
    await gitHub.closePullRequest(number);
    closed.push(number);
  }
  return closed;
}

/**
 * The ticket's branch in each of its repos, by `deleteBranch`. Each is tried, also when another got no answer: then it
 * throws at the end. `branch` is what became of the first repo's, `stay` are the repos that still have theirs. In a ticket
 * with several repos, one that is gone is news only where a pull request of `events` was: it was deleted before, or never pushed.
 */
async function deleteBranches(options: CloseOptions, ticket: Ref, { parts }: Known, { events = [], quietGone = false }: { events?: readonly RecordedEvent[]; quietGone?: boolean } = {}): Promise<{ branch: Closed['branch']; stay: string[] }> {
  let branch: Closed['branch'] = 'none';
  let failure: Error | undefined;
  const stay: string[] = [];
  for (const part of parts.filter(({ readOnly }) => !readOnly)) {
    const quiet = quietGone || (parts.length > 1 && !events.some(({ kind, tracker }) => kind !== 'ticket-closed' && sameRepo(tracker, part.repo)));
    try {
      const result = await deleteBranch(options, ticket, part, { quietGone: quiet });
      if (part.path === '') branch = result;
      if (result === 'stays' || result === 'kept') stay.push(part.repo);
    } catch (error) {
      failure ??= error as Error;
    }
  }
  if (failure !== undefined) throw failure;
  return { branch, stay };
}

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const countOf = (pulls: readonly Pull[]) => ({ merged: pulls.filter(({ outcome }) => outcome === 'merged').length, others: pulls.filter(({ outcome }) => outcome !== 'merged').length });

/**
 * The issue of a ticket with several repos, whose pull requests do not close it by a word in their text: closed as completed
 * when each of them was merged. When some were not, it stays open and gets one comment that links each with how it ended. A
 * person who closed it knows. No issue in Jira is moved. A refusal is said, and the end goes on; no answer throws.
 */
async function finishIssue(options: CloseOptions, ticket: Ref, { spec }: Known, events: readonly RecordedEvent[]): Promise<Closed['pulls']> {
  const pulls = currentPulls(options.store, ticket, spec);
  const count = countOf(pulls);
  if (pulls.length === 0) return undefined;
  if (events.some(({ kind }) => kind === 'ticket-closed')) return count;
  const at = `Ticket ${ticket.key} of ${ticket.tracker}`;
  if (count.others > 0) {
    // One notice per end: a repeat of it has the same pull requests.
    const fingerprint = fingerprintOf(`partly merged ${pulls.map(({ tracker, key }) => `${tracker} ${key}`).join(' ')}`);
    if (isTicketNoticeSaid(options.store, ticket, 'pull-request-closed', fingerprint)) return count;
    await refusedIsSaid(options, ticket, () => postOnIssue(options, ticket, partlyMergedComment(pulls), 'the comment on how the pull requests ended', { uncounted: true }));
    claimTicketNotice(options.store, ticket, 'pull-request-closed', fingerprint);
    return count;
  }
  if (isJiraTicket(ticket)) return count;
  try {
    const result = await gitHubFor(options, repoOf(options.store, ticket)).closeIssue(Number(ticket.key));
    options.say(`${at}: each of its pull requests was merged, so its issue ${result === 'closed' ? 'was closed' : 'is closed'} on GitHub.`);
  } catch (error) {
    if (!isRefusal(error, REFUSED_COMMENT)) throw error;
    options.say(`${at}: its issue is still open. ${(error as Error).message}`);
  }
  return count;
}

/** What became of a merged pull request's branch and worktree. `reason`: why they were kept. */
export type Settled = { result: 'settled' } | { result: 'kept'; reason: 'commits' | 'pull-request' | 'branch' } | { result: 'nothing' };

/**
 * After the merge of one pull request (`merged`) of a ticket with several repos, while another is open, and with no run
 * active: its branch is deleted on GitHub, and that repo's worktree goes back to the latest base commit. Both are kept
 * when the branch has commits that were not merged, here or on GitHub, or when another pull request comes from it. GitHub
 * first: repeated after a kill, the branch is gone, and the worktree's branch is still the merged commit, or one of the base
 * branch. Throws when GitHub gave no answer.
 */
export async function settleMerged(options: CloseOptions, ticket: Ref, merged: Pick<Thread, 'tracker' | 'key'>): Promise<Settled> {
  const part = partOfPull(options, ticket, merged);
  if (part === undefined) return { result: 'nothing' };
  const others = currentPulls(options.store, ticket, findSpec(options.store, ticket)).filter(({ open, tracker }) => open && sameRepo(tracker, part.repo));
  if (others.length > 0) return { result: 'kept', reason: 'pull-request' };
  // The commit GitHub merged: a pull request keeps it, also when its branch goes on or is gone.
  const commit = headOf(await gitHubFor(options, part.repo).pullRequest(Number(merged.key)));
  const ours = await Clone.use(options.layout, part.repo, options, clone => onlyMerged(clone, part, Number(merged.key), commit));
  if (ours === undefined) return { result: 'kept', reason: 'commits' };
  // With the branch still there, a worktree without its commits could not be pushed to it again.
  const deleted = await deleteBranch(options, ticket, part, { quietGone: true });
  if (deleted === 'stays' || deleted === 'kept') return { result: 'kept', reason: 'branch' };
  return (await resetTicketPart(options, ticket, part.path, { merged: ours })) === 'reset' ? { result: 'settled' } : { result: 'kept', reason: 'commits' };
}

/** The commit of the ticket's branch, when everything on it, here and on GitHub, was merged. Undefined when there is more. */
async function onlyMerged(clone: Clone, { branch, base }: PartRecord, pull: number, merged: string): Promise<string | undefined> {
  const ours = await clone.commitOf(`refs/heads/${branch}`);
  const theirs = (await clone.remoteBranches(branch)).commits.get(branch);
  if (theirs !== undefined && theirs !== merged) return undefined;
  if (ours === merged) return ours;
  await clone.fetch(base);
  if (await isWithin(clone, ours, await clone.fetched(base))) return ours;
  // Behind what was merged, as after "Update branch" on GitHub's page.
  try {
    await clone.fetchCommit(`refs/pull/${pull}/head`, merged);
  } catch (error) {
    if (error instanceof CommitGone) return undefined;
    throw error;
  }
  return (await isWithin(clone, ours, merged)) ? ours : undefined;
}

/**
 * After the close without a merge of one pull request (`closed`) of a ticket with several repos, while another is open, and
 * once its cancelled run has ended: its branch is deleted on GitHub, and what the ticket changed in that repo is gone from
 * the worktree. Repeating it gives the same. Throws when GitHub gave no answer.
 */
export async function dropClosed(options: CloseOptions, ticket: Ref, closed: Pick<Thread, 'tracker' | 'key'>): Promise<void> {
  const part = partOfPull(options, ticket, closed);
  if (part === undefined) return;
  await deleteBranch(options, ticket, part, { quietGone: true });
  await resetTicketPart(options, ticket, part.path);
}

const partOfPull = ({ store }: CloseOptions, ticket: Ref, { tracker }: Pick<Thread, 'tracker'>): PartRecord | undefined => worktreesOf(store, ticket).find(({ repo }) => sameRepo(repo, tracker));

/**
 * Deletes on GitHub the branch the factory made for the ticket, by its record. A branch the ticket started from, and
 * the base branch, are never sent. Gone already or refused: said, and the close goes on; gone, not said with
 * `quietGone`. No answer: throws.
 */
async function deleteBranch(options: CloseOptions, ticket: Ref, worktree: WorktreeRecord | undefined, { quietGone = false } = {}): Promise<Closed['branch']> {
  if (worktree === undefined) return 'none';
  // With several repos, the branch has the same name in each.
  const at = `Ticket ${ticket.key} of ${ticket.tracker}${sameRepo(worktree.repo, repoIfChosen(options.store, ticket) ?? worktree.repo) ? '' : `, in ${worktree.repo}`}`;
  if (!worktree.ownBranch || worktree.branch === worktree.base) {
    options.say(`${at}: the branch ${worktree.branch} was not made by the factory, so it stays on GitHub.`);
    return 'kept';
  }
  const deleted = await gitHubFor(options, worktree.repo).deleteBranch(worktree.branch);
  if (deleted.result === 'stays') options.say(`${at}: the branch ${worktree.branch} stays on GitHub. ${deleted.reason}`);
  else if (deleted.result === 'deleted') options.say(`${at}: the branch ${worktree.branch} was deleted on GitHub.`);
  else if (!quietGone) options.say(`${at}: the branch ${worktree.branch} was gone from GitHub already.`);
  return deleted.result;
}

/**
 * Deletes on GitHub the spec branch of the ticket's spec record, only when the factory's first push made it, only
 * when it is the spec branch of the ticket's worktree, or the worktree is gone already, and only while its head is the
 * commit the factory pushed or took. Gone already, refused or kept: said, and the close goes on. No answer: throws.
 */
async function deleteSpecBranch(options: CloseOptions, ticket: Ref, spec: SpecRecord | undefined, worktree: WorktreeRecord | undefined): Promise<Closed['branch']> {
  if (spec === undefined) return 'none';
  // The record of an earlier attempt, whose spec branch went at its start over.
  if (worktree !== undefined && spec.branch.toLowerCase() !== specBranchOf(worktree.branch).toLowerCase()) return 'none';
  const at = `Ticket ${ticket.key} of ${ticket.tracker}`;
  if (!spec.ownBranch || (worktree !== undefined && spec.branch.toLowerCase() === worktree.base.toLowerCase())) {
    options.say(`${at}: the spec branch ${spec.branch} was not made by the factory, so it stays on GitHub.`);
    return 'kept';
  }
  return await deleteOwn(options, { at, repo: spec.repo, branch: spec.branch, isOurs: commit => commit === spec.pushedCommit, what: 'spec', did: 'take' });
}

/**
 * Deletes on GitHub the fix branch of a pull request ticket, only when the factory's first push made it, and only while its
 * head is the commit the factory pushed last. GitHub then closes a pull request that is still open from it.
 */
async function deleteFixBranch(options: CloseOptions, ticket: Ref): Promise<void> {
  const fix = findFix(options.store, ticket);
  if (fix?.made !== true) return;
  await deleteOwn(options, { at: `Ticket ${ticket.key} of ${ticket.tracker}`, repo: repoOf(options.store, ticket), branch: fix.branch, isOurs: commit => isFixCommit(fix, commit), what: 'fix', did: 'push' });
}

/** Only while the branch is at a commit of the factory's: a person's commits on it are theirs to keep. */
async function deleteOwn(options: CloseOptions, { at, repo, branch, isOurs, what, did }: { at: string; repo: string; branch: string; isOurs: (commit: string) => boolean; what: 'spec' | 'fix'; did: 'take' | 'push' }): Promise<Closed['branch']> {
  const head = await Clone.use(options.layout, repo, options, async clone => (await clone.remoteBranches(branch)).commits.get(branch));
  if (head !== undefined && !isOurs(head)) {
    options.say(`${at}: the ${what} branch ${branch} holds commits the factory did not ${did}, so it stays on GitHub.`);
    return 'kept';
  }
  const deleted = await gitHubFor(options, repo).deleteBranch(branch);
  if (deleted.result === 'stays') options.say(`${at}: the ${what} branch ${branch} stays on GitHub. ${deleted.reason}`);
  else if (deleted.result === 'deleted') options.say(`${at}: the ${what} branch ${branch} was deleted on GitHub.`);
  else options.say(`${at}: the ${what} branch ${branch} was gone from GitHub already.`);
  return deleted.result;
}

/**
 * A spec pull request that is still open at the end: its comment once, posted also on a paused ticket and not counted,
 * then closed without a merge. Its record is marked closed after it, also when it was closed already.
 */
async function closeOpenSpec(options: CloseOptions, ticket: Ref, spec: SpecRecord | undefined): Promise<void> {
  if (spec === undefined || spec.closed || spec.thread === undefined) return;
  const thread = { tracker: spec.repo, key: spec.thread };
  const gitHub = gitHubFor(options, thread.tracker);
  const number = Number(thread.key);
  if ((await gitHub.pullRequest(number)).state === 'open') {
    const fingerprint = fingerprintOf(`ended ${thread.tracker} ${thread.key}`);
    if (!isTicketNoticeSaid(options.store, ticket, 'closing-pull-request', fingerprint)) {
      await refusedIsSaid(options, ticket, () => postOnThread(options, ticket, thread, SPEC_ENDED_COMMENT, 'the comment that closes the spec pull request', { uncounted: true }));
      claimTicketNotice(options.store, ticket, 'closing-pull-request', fingerprint);
    }
    await gitHub.closePullRequest(number);
  }
  options.store.transaction(db => closeSpecIn(db, ticket));
}

/**
 * Archon's project folders first, while the records still name the folders they belong to; then the work sandbox, the
 * worktree with its local branch, and the triage sandbox with its copy. Each is gone already when repeated.
 */
async function removeAll(options: CloseOptions, ticket: Ref, { folders }: Known): Promise<void> {
  await options.engine.forget(folders);
  await endTicket(options, ticket);
  await endTriage(options, ticket);
}

/** What GitHub or Jira answers when it will not take this comment, such as on a locked or deleted issue, and not the token. */
const REFUSED_COMMENT = [403, 404, 410, 422];
/** Jira answers 400 to a comment that it does not take, where GitHub answers 422. */
const REFUSED_IN_JIRA = [400, ...REFUSED_COMMENT];

/**
 * A comment of the close that GitHub or Jira refuses, such as on a locked issue, is said and not tried again: the close goes
 * on. No answer, an answer to wait, a token GitHub does not take (401), or one that could not be read, throws, and the
 * next pass repeats the close, with the notice not yet claimed.
 */
async function refusedIsSaid(options: CloseOptions, ticket: Ref, post: () => Promise<unknown>): Promise<void> {
  try {
    await post();
  } catch (error) {
    if (!isAppUnusable(error) && !isRefusal(error, error instanceof JiraError ? REFUSED_IN_JIRA : REFUSED_COMMENT)) throw error;
    options.say(`Ticket ${ticket.key} of ${ticket.tracker}: ${(error as Error).message}`);
  }
}

/** Whether GitHub or Jira answered with one of these, and not that it is asked too often. */
const isRefusal = (error: unknown, statuses: readonly number[]): boolean =>
  (error instanceof GitHubError || error instanceof JiraError) && error.sent && error.status !== undefined && error.waitUntil === undefined && statuses.includes(error.status);

const fingerprintOf = (text: string): string => new Bun.CryptoHasher('sha256').update(text).digest('hex');
