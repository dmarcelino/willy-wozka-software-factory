import { readRunSettings, type RunSettings } from '../config/machine.ts';
import { EngineRefused, type StartResult, TRIAGE_WORKFLOW } from '../engine/engine.ts';
import { NotApproved } from '../guard/guard.ts';
import { readRecord, waitsForRecord } from '../poller/thread.ts';
import { closedWithoutMerge, closeTicket, type Closed, type CloseOptions, dropClosed, ENDING, endsTicket, settleMerged, startOver, STARTING_OVER } from '../close/close.ts';
import { codePulls, currentPulls, hasSeveralRepos, isOn, openCodePulls, outcomeOf, type PullOutcome } from '../close/pulls.ts';
import { canStart, type Who } from '../poller/rules.ts';
import { decidePull, type PullDecision, type SpecMemory } from '../pull/decide.ts';
import type { Author } from '../git.ts';
import { commitWork, writeChange } from '../host-steps/host-steps.ts';
import { findFix } from '../pull/fix.ts';
import { askedForFork, type ForRun, isPullTicket, preparePull, pullWish, readForRun, tellCiUnreadable, tellFork } from '../pull/tickets.ts';
import type { CiRead } from '../github/ci.ts';
import type { TicketWish } from '../sandbox/ticket-sandbox.ts';
import { recordPullIn, type PullRecord } from '../pull/records.ts';
import { eventIn, eventsOf, finishEventIn, newEvents, newCommentsAfterFailedWork, newEventsOfReview, newHandOvers, type RecordedEvent } from '../state/events.ts';
import { isJiraTicket } from '../state/jira.ts';
import { isTicketNoticeSaid } from '../state/notices.ts';
import { hasOwnWait, type Hold, HOLD_KEYS, HOLD_WORDS, holdOf, runsToday, waitIsFor } from '../state/plan.ts';
import { repoIfChosen, repoOf } from '../state/repo.ts';
import { failedWorkRuns, latestRun, type RunRecord, runningRuns, waitingRuns } from '../state/runs.ts';
import type { Store } from '../state/store.ts';
import { findTicket, lineName, moveTicket, moveTicketIn, type Ref, type Stage, ticketId } from '../state/tickets.ts';
import { ensureIssue, needsTicket, type WorkToTicket } from '../jira/required.ts';
import { coveredBy, prepareReviewFix } from '../review/input.ts';
import { PR_FIX_WORKFLOW } from '../pull/notices.ts';
import { REVIEW_FIX_WORKFLOW } from '../review/notices.ts';
import { endClosed, tellHeldBack, tellTextChanged, triage, type Triaged, type TriageOptions } from '../triage/triage.ts';
import { judgeApproval, tellStaleApproval } from '../spec/approval.ts';
import { prepareSpec, readsSpec, SPEC_FIX_WORKFLOW, STORY_BUILD_WORKFLOW } from '../spec/input.ts';
import { beginDeveloperSpecIn, isDeveloperSpec, isTerminalTicket } from '../spec/developer.ts';
import { tellSpecCheck, tellSpecStart } from '../spec/developer-notices.ts';
import { findWorktree, worktreesOf } from '../state/worktrees.ts';
import { findSpec, isOfSpec, type SpecRecord } from '../spec/records.ts';
import { takeSpecCommits } from '../spec/take.ts';
import { Clone } from '../worktree/clone.ts';
import { branchCommit, hasOwnChange } from '../worktree/push.ts';
import { prepareWork } from '../work/input.ts';
import { isWorkFailedTold, tellWorkFailed, workFailed, workRefused, workStopped } from '../work/notices.ts';

// Which event of which ticket starts which run: docs/poller.md, "Runs". Called after each pass of `wozka watch`. It
// starts runs without waiting for them, at most one per ticket, and as many as `parallel` allows. While the budget holds
// runs (docs/usage.md) it starts none, and does all else.

export interface DispatchOptions extends TriageOptions {
  /** A line on standard output: a run started or ended. */
  out: (line: string) => void;
  /** A line on standard error: what was refused, and why. */
  err: (line: string) => void;
  /** Ends the runs that are held, as a signal would. */
  stopRuns: () => void;
  /** Ends the runs that are recorded as running but that no process holds, such as those of a watcher that was killed. */
  cleanUp: () => Promise<unknown>;
  /**
   * Who can start work, by repo in lower case, as the poller read it. A review on a pull request the factory did not
   * open counts only from them. Unknown for a repo: no such review counts. `pass` can give it anew.
   */
  who?: ReadonlyMap<string, Who> | undefined;
  /**
   * Whether a run may start for the ticket, by what the CI of its repos gives to code that nobody read: src/ci/gates.ts, which says why
   * not. `alone`: the run works without the submodules, as for a pull request that was handed over.
   */
  ciAllows: (ticket: Ref, alone?: boolean) => boolean;
}

/** What the table says to do for one ticket. */
type Step =
  | { kind: 'triage'; event: RecordedEvent; covers: number[]; continues?: number | undefined }
  | { kind: 'continue'; run: RunRecord; workflow: string }
  | { kind: 'again'; event: RecordedEvent; covers: number[]; workflow: string }
  | { kind: 'close'; event: RecordedEvent }
  /**
   * A merge or a close of the issue of a ticket at work, or of the pull request of a pull request ticket, or the end of a
   * developer's spec: the close stage.
   */
  | { kind: 'end'; events: RecordedEvent[]; pull?: boolean | undefined; developer?: boolean | undefined }
  /** A pull request closed without a merge: the ticket starts over. */
  | { kind: 'over'; event: RecordedEvent }
  /**
   * With several repos, a merge or a close of some of the pull requests while another is open: each merged one is settled and
   * each closed one dropped, and its event is then done.
   */
  | { kind: 'parts'; merged: RecordedEvent[]; closed: RecordedEvent[] }
  /** Events that start nothing and are done: a draft marked ready moves the ticket from `build` to `review`. `line` is said. */
  | { kind: 'done'; events: RecordedEvent[]; ready: boolean; line?: string | undefined }
  /** A fix run: `review-fix` in `review`, `spec-fix` in `spec-approval`. */
  | { kind: 'fix'; event: RecordedEvent; covers: number[]; workflow: string }
  /** A valid approval of the spec: `workflow` starts once the worktree's branch is found at `commit`. */
  | { kind: 'build'; event: RecordedEvent; covers: number[]; workflow: string; commit: string }
  /** The newest of the events is an approval for an earlier version of the spec: told, and they are done. */
  | { kind: 'stale-approval'; event: RecordedEvent; events: RecordedEvent[] }
  | { kind: 'held-back' }
  /** The record of the ticket waits for a confirmation of its title and text: told once, and nothing else happens. */
  | { kind: 'unconfirmed' }
  | { kind: 'work-failed'; run: RunRecord }
  /** A pull request ticket whose CI chose `workflow`: its pull request is recorded, and the run is admitted for `event`. */
  | { kind: 'pull'; event: RecordedEvent; covers: number[]; workflow: string; pull: PullRecord; ci: CiRead }
  /** A pull request ticket whose CI cannot be read: the pull request is told once, and the events are done. */
  | { kind: 'ci-unreadable'; event: RecordedEvent; events: RecordedEvent[]; reason: string }
  /** A fork's pull request asked for a change: told once that the factory cannot push to a fork, and the events are done. */
  | { kind: 'fork'; event: RecordedEvent; events: RecordedEvent[] }
  /** A developer's spec whose light check failed at `commit`: told once, the events are done, and the ticket stays in `triage`. */
  | { kind: 'spec-check'; event: RecordedEvent; events: RecordedEvent[]; commit: string; problems: string[] }
  /** A developer's spec whose check passed: `story-build` from `commit`, and the record written at its admission. */
  | { kind: 'developer-spec'; event: RecordedEvent; covers: number[]; commit: string; ref: string; change: string; branch: string; base: string };

const NEW_EVENTS = 1_000;

export class Dispatcher {
  /** What runs, per ticket, and whether it is a run of the engine. */
  private readonly running = new Map<string, { done: Promise<void>; run: boolean }>();
  /** What was said once: a refusal per ticket and message, a pull request per ticket. */
  private readonly said = new Set<string>();
  /** The tickets whose active run was asked to end because the ticket closed. */
  private readonly cancelled = new Set<string>();
  /** The hold that was said last, by what it is for and until when. Undefined while runs start. */
  private held: string | undefined;
  private stopping = false;
  private who: ReadonlyMap<string, Who> | undefined;
  /** Whether a pull request ticket's head commit changes only a spec, so that the clone fetches it once: decidePull. */
  private readonly specs: SpecMemory = new Map();

  constructor(private readonly options: DispatchOptions) {
    this.who = options.who;
  }

  /** How many tickets have something running. */
  get size(): number {
    return this.running.size;
  }

  /** Starts what the new events and the runs that wait call for, oldest ticket first. Waits for none of the runs. */
  async pass(who?: ReadonlyMap<string, Who>): Promise<void> {
    if (who !== undefined) this.who = who;
    if (this.stopping) return;
    const { layout, store } = this.options;
    let settings: RunSettings;
    try {
      settings = readRunSettings(layout.config);
    } catch (error) {
      this.sayOnce('config', `No run starts: ${(error as Error).message}`);
      return;
    }
    // A run of a process that was killed would hold its place for good: it is ended first, and then waits to be continued.
    if (this.others() > 0) {
      try {
        await this.options.cleanUp();
      } catch (error) {
        this.sayOnce(`clean-up ${(error as Error).message}`, `Runs left behind could not be ended: ${(error as Error).message}`);
      }
      if (this.stopping) return;
    }
    const { parallel, budget } = settings;
    this.sayHold(holdOf(store, budget));
    // The admission decides, some time after the launch. Asked here so that nothing is read for a run it would refuse: again
    // for each ticket, as a run at work can reach a share meanwhile, and with the runs of this pass under the cap.
    const left = budget.runs - runsToday(store);
    let launched = 0;
    const held = () => launched >= left || holdOf(store, budget) !== undefined;
    const others = this.others();
    const runs = () => [...this.running.values()].filter(({ run }) => run).length;
    let tickets: [Ref, RecordedEvent[]][];
    try {
      tickets = this.tickets();
    } catch (error) {
      this.sayOnce(`tickets ${(error as Error).message}`, `No run starts: ${(error as Error).message}`);
      return;
    }
    for (const [ticket, events] of tickets) {
      if (this.running.has(keyOf(ticket))) {
        try {
          this.cancelOnClose(ticket, events, await this.unopened(ticket, events));
        } catch (error) {
          this.sayOnce(`${keyOf(ticket)} ${(error as Error).message}`, `${lineName(ticket)}: what a merge or a close means for its run could not be found out. ${(error as Error).message}`);
        }
        continue;
      }
      let step: Step | undefined;
      try {
        // A triggered pull request ticket: what GitHub says of it and of its CI, read for this pass only. With no run slot
        // free, or while the budget or the CI of its repo holds runs, it waits unread: a decision that a run would use is not read, nor the logs of
        // its CI, only to be dropped.
        const wants = this.wantsDecision(ticket, events);
        // Its own repo only: whether it is a developer's spec, whose build can push to the submodules too, is known after it.
        if (wants && (runs() + others >= parallel || held() || !this.options.ciAllows(ticket, true))) continue;
        const decided = wants ? await decidePull(this.options, ticket, this.specs, { build: buildCommitOf(events) }) : undefined;
        // A person's commits on the factory's spec branch, taken or told first: design decision 9 of developer-spec. No run,
        // so also while runs are held: an approval that came before them is told as stale now, and not after the reset.
        const kept = await this.takeSpec(ticket, events);
        if (kept === undefined) continue;
        step = this.stepFor(ticket, kept, decided, await this.unopened(ticket, kept));
      } catch (error) {
        // One ticket whose records cannot be read stops no other.
        const message = (error as Error).message.replace(/\.$/, '');
        this.sayOnce(`${keyOf(ticket)} ${message}`, `${lineName(ticket)}: skipped. ${message}. Nothing starts for it until that changes.`);
        continue;
      }
      if (step === undefined) continue;
      const run = step.kind === 'triage' || step.kind === 'continue' || step.kind === 'again' || step.kind === 'fix' || step.kind === 'build' || step.kind === 'pull' || step.kind === 'developer-spec';
      const alone = step.kind !== 'developer-spec' && isPullTicket(this.options, ticket);
      if (run && (runs() + others >= parallel || held() || waitsForLimit(store, ticket) || !this.options.ciAllows(ticket, alone))) continue;
      // GitHub or Jira gave the event and then no answer for the record: the run would not see what it is started for, and
      // its event would count as answered. A run that is continued has its event from before.
      if (run && step.kind !== 'continue' && events.length > 0 && waitsForRecord(this.options, ticket)) {
        this.sayOnce(`${keyOf(ticket)} record ${events.at(-1)!.id}`, `${lineName(ticket)}: waits. What was written there could not be read to its end yet. Nothing starts for it until a pass has read it.`);
        continue;
      }
      if (run) launched++;
      this.launch(ticket, step, run);
    }
  }

  /** Says once for each hold that no run starts, and once that runs start again. */
  private sayHold(hold: Hold | undefined): void {
    const held = hold && `${hold.for} ${hold.until}`;
    if (held === this.held) return;
    this.held = held;
    if (hold === undefined) this.options.out('Runs start again.');
    else this.options.err(`No run starts until ${timeOf(hold.until)}, because of ${HOLD_WORDS[hold.for]} (${HOLD_KEYS[hold.for]}). Runs that are at work go on, and the events wait.`);
  }

  /** How many runs are recorded as running for tickets that this dispatcher runs nothing for. */
  private others(): number {
    return runningRuns(this.options.store).filter(run => !this.running.has(keyOf(run.ticket))).length;
  }

  /** Waits until what was started has ended. */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running.values()].map(({ done }) => done));
  }

  /** Starts nothing more, ends the runs, and waits until each has ended. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.running.size > 0) {
      const tickets = [...this.running.keys()].map(key => key.replace('#', key.includes('/') ? ' #' : ' ')).join(', ');
      this.options.err(`Ending what runs for ${tickets} first. A second Ctrl-C ends wozka watch at once; the next start continues the runs.`);
      this.options.stopRuns();
    }
    await Promise.allSettled([...this.running.values()].map(({ done }) => done));
  }

  /** The tickets with new events or with a run that waits, oldest ticket first, each with its new events oldest first. */
  private tickets(): [Ref, RecordedEvent[]][] {
    const { store } = this.options;
    const found = new Map<string, { ticket: Ref; id: number; events: RecordedEvent[] }>();
    const add = (ticket: Ref) => {
      const key = keyOf(ticket);
      if (!found.has(key)) found.set(key, { ticket, id: store.transaction(db => ticketId(db, ticket)), events: [] });
      return found.get(key)!;
    };
    // Only the stages the table acts on: the events of later stages wait for later steps, and would fill the window.
    for (const event of newEvents(store, NEW_EVENTS, ['triage', 'questions'])) add(event.ticket).events.push(event);
    // In `spec` and `build` only for tickets whose work failed: a comment there starts it again.
    for (const event of newCommentsAfterFailedWork(store, NEW_EVENTS, TRIAGE_WORKFLOW)) add(event.ticket).events.push(event);
    // In `review` all; before it only merges, closes and drafts marked ready. An event is in one list at most, but a
    // ticket's comment after failed work can be in both: each event once.
    for (const event of newEventsOfReview(store, NEW_EVENTS)) {
      const known = add(event.ticket);
      if (!known.events.some(({ id }) => id === event.id)) known.events.push(event);
    }
    // A spec handed over from the terminal, in `spec` or after a failed build.
    for (const event of newHandOvers(store, NEW_EVENTS)) add(event.ticket).events.push(event);
    for (const { run } of waitingRuns(store)) add(run.ticket);
    // A failed run whose notice could not be posted: it is tried again.
    for (const run of failedWorkRuns(store, TRIAGE_WORKFLOW)) if (!isWorkFailedTold(this.options, run)) add(run.ticket);
    return [...found.values()].sort((a, b) => a.id - b.id).map(({ ticket, events }) => [ticket, events.sort((a, b) => a.id - b.id)]);
  }

  /** Whether the ticket is a pull request in `triage` with a trigger or comment that waits, and no run to continue. */
  private wantsDecision(ticket: Ref, events: RecordedEvent[]): boolean {
    const { store } = this.options;
    if (!isPullTicket(this.options, ticket) || findTicket(store, ticket)?.stage !== 'triage') return false;
    if (closingOfPull(ticket, events).length > 0 || waitingOf(store, ticket) !== undefined || this.isUnconfirmed(ticket)) return false;
    return events.some(({ kind }) => kind === 'triggered' || kind === 'comment');
  }

  /** Whether the title and text of the ticket wait for a confirmation: only a close or a merge does anything then. */
  private isUnconfirmed(ticket: Ref): boolean {
    return readRecord(this.options, ticket)?.unconfirmed !== undefined;
  }

  /** The table of design decision 3 of triage-and-routing, and for a pull request ticket design decision 2 of existing-pull-requests. */
  private stepFor(ticket: Ref, events: RecordedEvent[], decided: PullDecision | undefined, unopened: readonly string[]): Step | undefined {
    const { store } = this.options;
    const stage = findTicket(store, ticket)?.stage;
    const record = readRecord(this.options, ticket);
    // An ended ticket starts nothing, also not a run that waited when it ended.
    if (stage === undefined || stage === 'ended') return undefined;
    const latest = latestRun(store, ticket);
    const waiting = waitingOf(store, ticket);
    const unconfirmed: Step | undefined = record?.unconfirmed === undefined ? undefined : { kind: 'unconfirmed' };
    if (isPullTicket(this.options, ticket)) return this.pullStep(ticket, events, stage, latest, waiting, decided, unconfirmed);
    if (stage === 'triage' || stage === 'questions') {
      const closed = events.find(({ kind }) => kind === 'ticket-closed');
      if (closed !== undefined) return { kind: 'close', event: closed };
      if (unconfirmed !== undefined) return unconfirmed;
      const asked = events.filter(({ kind }) => kind === 'comment' || (kind === 'triggered' && stage === 'triage'));
      if (asked.length > 0) {
        // The trigger, when it waits, or else the newest comment. The record is the same: the newest.
        const event = asked.find(({ kind }) => kind === 'triggered') ?? asked.at(-1)!;
        return { kind: 'triage', event, covers: asked.filter(({ id, kind }) => id !== event.id && kind === 'comment').map(({ id }) => id) };
      }
      if (waiting !== undefined && waiting.workflow === TRIAGE_WORKFLOW && waiting.run.event !== null) {
        const event = store.transaction(db => eventIn(db, waiting.run.event!));
        if (event !== undefined) return { kind: 'triage', event, covers: [], continues: waiting.run.id };
      }
      if (record !== undefined && record.heldBack.length > 0 && !isTicketNoticeSaid(store, ticket, 'held-back')) return { kind: 'held-back' };
      return undefined;
    }
    // A close comes first: before a run that waits is continued, a fix run starts or the work starts again.
    const spec = findSpec(store, ticket);
    if (isDeveloperSpec(spec) || isTerminalTicket(ticket)) {
      const developer = this.developerStep(ticket, events, stage, latest, waiting, spec, unopened);
      if (developer !== undefined) return unconfirmed !== undefined && developer.kind !== 'end' ? unconfirmed : developer;
    }
    const { closing, current, stale } = closingOf(store, ticket, events, stage, spec, unopened);
    // What was merged is taken back only once a run that waits has ended: its work is in the same worktree.
    if (closing !== undefined && !(isOnlyMerged(closing) && waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW)) return closing;
    if (unconfirmed !== undefined) return unconfirmed;
    const old = ofAnotherRepo(store, ticket, current);
    if (old !== undefined) return { kind: 'done', ...old, ready: false };
    if (stage === 'spec-approval') return this.specStep(ticket, current, latest, waiting, spec);
    // Of a pull request before the latest: it says nothing about the work now.
    if (stale.length > 0 && (stage === 'build' || stage === 'review')) return { kind: 'done', events: stale, ready: false };
    const ready = current.filter(({ kind }) => kind === 'ready');
    if (ready.length > 0 && (stage === 'build' || stage === 'review')) return { kind: 'done', events: ready, ready: stage === 'build' };
    // A routed ticket, or a run for work that was stopped: the same event, continued.
    if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
    if (stage === 'review') {
      // A trigger again starts nothing either: the ticket is at work.
      const approvals = events.filter(({ kind }) => kind === 'approval' || kind === 'triggered');
      if (approvals.length > 0) return { kind: 'done', events: approvals, ready: false };
      // The newest review or comment, for all of them: the agent reads them all in the record.
      const asked = events.filter(({ kind }) => kind === 'review' || kind === 'comment');
      if (asked.length > 0) return { kind: 'fix', event: asked.at(-1)!, covers: asked.slice(0, -1).map(({ id }) => id), workflow: REVIEW_FIX_WORKFLOW };
      if (latest?.workflow === REVIEW_FIX_WORKFLOW && workFailed(latest) && !isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
      return undefined;
    }
    if ((stage !== 'spec' && stage !== 'build') || latest === undefined || latest.workflow === TRIAGE_WORKFLOW || !workStopped(latest)) return undefined;
    return this.againStep(events, latest);
  }

  /**
   * The rows of a pull request ticket: design decision 2 of existing-pull-requests. A merge or a close of its pull request
   * ends it in any stage. In `triage`, its trigger or a comment is decided by what GitHub says of the pull request and its
   * CI. From `spec` on, the rows of a routed ticket, apart from three: a draft marked ready moves nothing, a review of
   * someone who cannot start work is done, and a fork's pull request that is asked for a change is told that the factory
   * cannot push to a fork.
   */
  private pullStep(ticket: Ref, events: RecordedEvent[], stage: Stage, latest: RunRecord | undefined, waiting: { run: RunRecord; workflow: string } | undefined, decided: PullDecision | undefined, unconfirmed: Step | undefined): Step | undefined {
    const at = lineName(ticket);
    const closes = closingOfPull(ticket, events);
    if (closes.length > 0) return { kind: 'end', events: closes, pull: true };
    if (unconfirmed !== undefined) return unconfirmed;
    if (stage === 'triage' || stage === 'questions') {
      // Admitted, and killed before the ticket moved on: the same run, continued.
      if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
      const asked = events.filter(({ kind }) => kind === 'triggered' || kind === 'comment');
      if (asked.length === 0 || decided === undefined) return undefined;
      const event = asked.find(({ kind }) => kind === 'triggered') ?? asked.at(-1)!;
      const covers = asked.filter(({ id }) => id !== event.id).map(({ id }) => id);
      switch (decided.result) {
        case 'closed':
          // Its close event ends the ticket, once the poller has read it.
          return undefined;
        case 'own':
          this.sayOnce(`${keyOf(ticket)} own`, `${at}: a pull request of the factory's, for ticket ${decided.of.key} of ${decided.of.tracker}. A trigger on it starts nothing, and its events wait.`);
          return undefined;
        case 'spec':
          // A developer's spec: never triaged, and its CI is not read. Design decision 2 of developer-spec.
          if (decided.problems.length > 0 || decided.change === undefined) return { kind: 'spec-check', event, events: asked, commit: decided.commit, problems: decided.problems };
          return { kind: 'developer-spec', event, covers, commit: decided.commit, ref: decided.ref, change: decided.change, branch: decided.read.record.headBranch, base: decided.read.record.base };
        case 'unreadable':
          return { kind: 'ci-unreadable', event, events: asked, reason: decided.reason };
        case 'waiting':
          this.sayOnce(
            `${keyOf(ticket)} waiting ${decided.commit}`,
            decided.forPerson
              ? `${at}: its CI waits for an approval on GitHub. Nothing starts until it has run and finished.`
              : `${at}: its CI has not finished, or ended a moment ago and GitHub may not list all its jobs yet. Nothing starts until that is over, and the factory looks again at each pass.`
          );
          return undefined;
        case 'run':
          return { kind: 'pull', event, covers, workflow: decided.workflow, pull: decided.read.record, ci: decided.ci };
      }
    }
    // A draft of the author's marked ready says nothing of the factory's work.
    const ready = events.filter(({ kind }) => kind === 'ready');
    if (ready.length > 0) return { kind: 'done', events: ready, ready: false };
    if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
    if (stage === 'review') {
      const approvals = events.filter(({ kind }) => kind === 'approval' || kind === 'triggered');
      if (approvals.length > 0) return { kind: 'done', events: approvals, ready: false };
      // A colleague's review is meant for the pull request's author, who is not the factory.
      const who = this.who?.get(repoOf(this.options.store, ticket).toLowerCase());
      const others = events.filter(event => event.kind === 'review' && (who === undefined || !canStart(who, event.actor === null ? null : { id: event.actor })));
      if (others.length > 0) return { kind: 'done', events: others, ready: false, line: `${others.length === 1 ? 'a review' : `${others.length} reviews`} of someone who cannot start work started nothing: on a pull request the factory did not open, only those who can start work ask it for changes` };
      const asked = events.filter(({ kind }) => kind === 'review' || kind === 'comment');
      if (asked.length > 0 && askedForFork(this.options, ticket)) return { kind: 'fork', event: asked.at(-1)!, events: asked };
      if (asked.length > 0) return { kind: 'fix', event: asked.at(-1)!, covers: asked.slice(0, -1).map(({ id }) => id), workflow: REVIEW_FIX_WORKFLOW };
      if (latest?.workflow === REVIEW_FIX_WORKFLOW && workFailed(latest) && !isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
      return undefined;
    }
    if ((stage !== 'spec' && stage !== 'build') || latest === undefined || latest.workflow === TRIAGE_WORKFLOW || !workStopped(latest)) return undefined;
    return this.againStep(events, latest);
  }

  /**
   * The rows of a developer's spec from `spec` on, ahead of the others: design decision 10 of developer-spec. Before its
   * code pull request exists, a merge or a close of its spec pull request ends it; after, the spec pull request's events
   * are done, and a merge or a close of the code pull request ends it, with no start over. A handoff from the terminal
   * starts `story-build`, the first time and after a failed build. Anything else: the rows of a story.
   */
  private developerStep(ticket: Ref, events: RecordedEvent[], stage: Stage, latest: RunRecord | undefined, waiting: { run: RunRecord; workflow: string } | undefined, spec: SpecRecord | undefined, unopened: readonly string[]): Step | undefined {
    const { ends, done } = developerEnds(this.options.store, ticket, events, spec, unopened);
    if (ends.length > 0) return { kind: 'end', events: ends, developer: true };
    if (done.length > 0) return { kind: 'done', events: done, ready: false, line: 'events of its spec pull request started nothing: its code pull request is open' };
    const handOvers = events.filter(({ kind }) => kind === 'handed-over');
    if (handOvers.length === 0) return undefined;
    const covers = handOvers.slice(0, -1).map(({ id }) => id);
    if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
    // The first handoff, or one after a build that failed: `wozka spec hand-off` refuses otherwise.
    const first = latest === undefined && stage === 'spec';
    const again = latest !== undefined && latest.workflow !== TRIAGE_WORKFLOW && workStopped(latest) && (stage === 'spec' || stage === 'build');
    if (first || again) return { kind: 'again', event: handOvers.at(-1)!, covers, workflow: STORY_BUILD_WORKFLOW };
    return { kind: 'done', events: handOvers, ready: false, line: 'a handoff while its build is not stopped started nothing' };
  }

  /**
   * Work that failed, or was refused for files that wait for approval: the newest comment since starts the workflow of
   * that run again, for all of them. Otherwise its notice, when it could not be posted after the run.
   */
  private againStep(events: RecordedEvent[], latest: RunRecord): Step | undefined {
    const comments = events.filter(({ kind }) => kind === 'comment');
    if (comments.length > 0) return { kind: 'again', event: comments.at(-1)!, covers: comments.slice(0, -1).map(({ id }) => id), workflow: latest.workflow };
    if (!isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
    return undefined;
  }

  /**
   * For a ticket in `spec-approval` with approvals, reviews or comments and no run active or waiting: takes the commits a
   * person added on its spec branch, or tells why not. Not taken: those events are done, and the rest are returned. The
   * notice could not be posted: undefined, the events stay new, and the next pass tries again.
   */
  private async takeSpec(ticket: Ref, events: RecordedEvent[]): Promise<RecordedEvent[] | undefined> {
    const { store } = this.options;
    const asked = events.filter(({ kind }) => kind === 'approval' || kind === 'review' || kind === 'comment' || kind === 'triggered');
    const closing = events.some(({ kind }) => kind === 'merged' || kind === 'closed' || kind === 'ticket-closed');
    if (asked.length === 0 || closing || findTicket(store, ticket)?.stage !== 'spec-approval' || waitingOf(store, ticket) !== undefined || this.isUnconfirmed(ticket)) return events;
    const taken = await takeSpecCommits(this.options, ticket);
    if (taken.result === 'taken') this.options.out(`${lineName(ticket)}: took the commits a person pushed to its spec branch, up to ${taken.commit.slice(0, 7)}`);
    if (taken.result === 'moved') this.sayOnce(`${keyOf(ticket)} not-taken moved`, taken.line);
    if (taken.result !== 'refused') return events;
    if (taken.notPosted !== undefined) {
      this.sayOnce(`${keyOf(ticket)} not-taken ${taken.head} not posted`, taken.notPosted);
      return undefined;
    }
    this.sayOnce(`${keyOf(ticket)} not-taken ${taken.head}`, taken.line);
    store.transaction(db => {
      for (const event of asked) finishEventIn(db, event.id);
    });
    return events.filter(event => !asked.includes(event));
  }

  /** The rows for a ticket in `spec-approval`, after the close rows: design decision 7 of story-and-spec-pr. */
  private specStep(ticket: Ref, events: RecordedEvent[], latest: RunRecord | undefined, waiting: { run: RunRecord; workflow: string } | undefined, spec: SpecRecord | undefined): Step | undefined {
    const ofSpec = (event: RecordedEvent) => isOfSpec(spec, event);
    // A merge of another pull request ended the ticket in the close rows.
    const merges = events.filter(event => event.kind === 'merged' && ofSpec(event));
    if (merges.length > 0) return { kind: 'done', events: merges, ready: false, line: 'its spec pull request was merged, which starts nothing: the spec still waits for an approval' };
    const ready = events.filter(({ kind }) => kind === 'ready');
    if (ready.length > 0) return { kind: 'done', events: ready, ready: false };
    if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
    // A run that is no revision of the spec failed, such as a build before it moved the ticket: a comment starts it again.
    const stopped = latest !== undefined && latest.workflow !== TRIAGE_WORKFLOW && latest.workflow !== SPEC_FIX_WORKFLOW && workStopped(latest);
    if (stopped && events.some(({ kind }) => kind === 'comment')) return this.againStep(events, latest);
    // Of the spec pull request, and comments on it or on the issue. An approval of another thread, a review or comment on
    // another pull request, and a trigger again are done with them, and start nothing.
    const counts = (event: RecordedEvent) =>
      (event.kind === 'approval' && ofSpec(event)) || (event.kind === 'review' && ofSpec(event)) || (event.kind === 'comment' && (ofSpec(event) || isOn(ticket, event)));
    // By GitHub's time: the poller reads labels and comments from lists of their own, so the order it records them in
    // is not the order they happened in.
    const asked = events.filter(counts).sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt) || a.id - b.id);
    const others = events.filter(event => !counts(event) && (event.kind === 'approval' || event.kind === 'review' || event.kind === 'comment' || event.kind === 'triggered'));
    const newest = asked.at(-1);
    if (newest === undefined) {
      if (others.length > 0) return { kind: 'done', events: others, ready: false };
      if (latest !== undefined && latest.workflow === SPEC_FIX_WORKFLOW && workFailed(latest) && !isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
      if (stopped) return this.againStep(events, latest);
      return undefined;
    }
    // The newest decides, and covers the rest.
    const covers = [...asked.slice(0, -1), ...others].map(({ id }) => id);
    if (newest.kind !== 'approval') return { kind: 'fix', event: newest, covers, workflow: SPEC_FIX_WORKFLOW };
    const verdict = judgeApproval(spec, newest);
    if (verdict.result === 'valid') return { kind: 'build', event: newest, covers, workflow: verdict.workflow, commit: verdict.commit };
    if (verdict.result === 'stale') return { kind: 'stale-approval', event: newest, events: [...asked, ...others] };
    return { kind: 'done', events: [...asked, ...others], ready: false };
  }

  private launch(ticket: Ref, step: Step, run: boolean): void {
    const key = keyOf(ticket);
    const done = this.run(ticket, step)
      .catch((error: Error) => {
        if (error instanceof EngineRefused) this.sayOnce(`${key} ${error.message}`, `${lineName(ticket)}: nothing was started. ${error.message}`);
        else this.options.err(`${lineName(ticket)}: ${error.message}`);
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, { done, run });
  }

  private async run(ticket: Ref, step: Step): Promise<void> {
    const { out, err } = this.options;
    const at = lineName(ticket);
    if (step.kind === 'close') {
      await endClosed(this.options, step.event);
      out(`${at}: closed, so the ticket ended and its triage sandbox was removed`);
      return;
    }
    if (step.kind === 'held-back') {
      const record = readRecord(this.options, ticket);
      if (record !== undefined) await tellHeldBack(this.options, ticket, record);
      return;
    }
    if (step.kind === 'unconfirmed') {
      const record = readRecord(this.options, ticket);
      if (record?.unconfirmed === undefined) return;
      const { action, unconfirmed } = record;
      const why = unconfirmed.by === undefined
        ? 'It was changed after it was handed over, and GitHub does not show whether that was its title or text, or by whom.'
        : 'Its title or text was changed after it was handed over, and not only by people who can start work.';
      this.sayOnce(`${keyOf(ticket)} unconfirmed ${action.key}`, `${at}: waits. ${why} Nothing starts until someone who can start work has read it and comments there.`);
      const notPosted = await tellTextChanged(this.options, ticket, record);
      // Not posted: the next pass tries again.
      if (notPosted !== undefined) this.sayOnce(`${keyOf(ticket)} unconfirmed ${action.key} not posted`, notPosted);
      return;
    }
    if (step.kind === 'work-failed') {
      await this.tellFailed(step.run);
      return;
    }
    if (step.kind === 'end' || step.kind === 'over') {
      const close = this.closing;
      const closed = step.kind === 'end' ? await closeTicket(close, ticket, step.events, { pull: step.pull === true, developer: step.developer === true }) : await startOver(close, ticket, step.event);
      const line = closedLine(step, closed);
      if (line !== undefined) out(`${at}: ${line}`);
      this.cancelled.delete(keyOf(ticket));
      return;
    }
    if (step.kind === 'parts') {
      await this.takeBack(ticket, step);
      this.cancelled.delete(keyOf(ticket));
      return;
    }
    if (step.kind === 'ci-unreadable' || step.kind === 'fork') {
      const { store } = this.options;
      const notPosted = step.kind === 'fork' ? await tellFork(this.options, ticket, step.event) : await tellCiUnreadable(this.options, ticket, step.event);
      // Not posted: the events stay new, and the next pass tries again.
      if (notPosted !== undefined) return this.sayOnce(`${keyOf(ticket)} ${step.kind} ${step.event.id}`, notPosted);
      store.transaction(db => {
        for (const event of step.events) finishEventIn(db, event.id);
      });
      if (step.kind === 'fork') out(`${at}: a fork's pull request was asked for a change, which starts nothing: it was told that the factory cannot push to a fork`);
      else err(`${at}: its CI cannot be read, so nothing started. ${step.reason} The pull request was told which rights the token needs.`);
      return;
    }
    if (step.kind === 'spec-check') {
      const { store } = this.options;
      const notPosted = await tellSpecCheck(this.options, ticket, step.event, step.commit, step.problems);
      // Not posted: the events stay new, and the next pass tries again.
      if (notPosted !== undefined) return this.sayOnce(`${keyOf(ticket)} spec-check ${step.event.id}`, notPosted);
      store.transaction(db => {
        for (const event of step.events) finishEventIn(db, event.id);
      });
      err(`${at}: a developer's spec that cannot be built yet, at ${step.commit.slice(0, 12)}, so nothing started. The pull request was told what is missing; a comment checks it again.`);
      return;
    }
    if (step.kind === 'done') {
      const { store } = this.options;
      store.transaction(db => {
        for (const event of step.events) finishEventIn(db, event.id);
        if (step.ready) moveTicketIn(db, ticket, 'build', 'review');
      });
      if (step.ready) out(`${at}: its pull request was marked ready for review, so the ticket is in review`);
      if (step.line !== undefined) out(`${at}: ${step.line}`);
      return;
    }
    if (step.kind === 'stale-approval') {
      const { store } = this.options;
      const notPosted = await tellStaleApproval(this.options, ticket, findSpec(store, ticket), step.event);
      // Not posted: the events stay new, and the next pass tries again.
      if (notPosted !== undefined) return this.sayOnce(`${keyOf(ticket)} stale-approval ${step.event.id}`, notPosted);
      store.transaction(db => {
        for (const event of step.events) finishEventIn(db, event.id);
      });
      err(`${at}: an approval for an earlier version of the spec started nothing. The spec pull request was told that the current version needs approving.`);
      return;
    }
    if (step.kind === 'build') {
      // A revision that committed and whose push failed left the branch ahead of the approved spec: nothing starts.
      if ((await branchCommit(this.options, ticket)) !== step.commit) {
        const { store } = this.options;
        store.transaction(db => {
          for (const id of [step.event.id, ...step.covers]) finishEventIn(db, id);
        });
        err(`${at}: the approval started nothing: the ticket's branch is no longer at the commit pushed to the spec branch, which a revision of the spec that did not finish leaves. A comment on the spec pull request starts the revision again.`);
        return;
      }
    }
    const workflow = step.kind === 'triage' ? TRIAGE_WORKFLOW : step.kind === 'developer-spec' ? STORY_BUILD_WORKFLOW : step.workflow;
    // A developer's spec is a pull request ticket until the admission of its build writes its record: not from then on.
    const pulling = step.kind !== 'triage' && step.kind !== 'developer-spec' && isPullTicket(this.options, ticket);
    const admitted = (run: number) => {
      // The admission finishes the comments and reviews a run covers; a revision or a build of a spec covers approvals
      // and triggers as well.
      if (step.kind === 'fix' || step.kind === 'build') finishCovered(this.options.store, step.covers);
      // A pull request ticket is routed by the admission of its run, as a triage routes a ticket.
      if (pulling) moveTicket(this.options.store, ticket, 'triage', 'spec');
      // A developer's spec: its record, and the move to `spec`, in one transaction. Design decision 3 of developer-spec.
      if (step.kind === 'developer-spec') {
        this.options.store.transaction(db => {
          beginDeveloperSpecIn(db, ticket, { repo: repoOf(this.options.store, ticket), branch: step.branch, commit: step.commit, change: step.change, thread: ticket.key, sourceRef: step.ref });
          moveTicketIn(db, ticket, 'triage', 'spec');
        });
      }
      this.forget(ticket);
      out(`${at}: ${workflow} started (run ${run})`);
    };
    if (step.kind === 'triage') {
      const triaged = await triage(this.options, step.event, { covers: step.covers, continues: step.continues, admitted });
      const line = triagedLine(this.options.store, triaged);
      if (line !== undefined) out(`${at}: ${line}`);
      if (triaged.result === 'failed') err(`${at}: triage failed. ${triaged.reason}`);
      return;
    }
    const record = readRecord(this.options, ticket);
    const { store, layout } = this.options;
    // A pull request ticket: recorded at the decision, before its run is admitted; for a later run, its pull request and
    // CI read again, and its record brought up to date.
    let forRun: ForRun | undefined;
    try {
      forRun = !pulling ? undefined : step.kind === 'pull' ? { pull: this.recordPull(ticket, step.pull), ci: step.ci } : await readForRun(this.options, ticket);
    } catch (error) {
      // Tried again at each pass, and said once, as a refusal of the engine is: a close ends the ticket, a refusal of
      // GitHub may pass.
      const message = (error as Error).message;
      this.sayOnce(`${keyOf(ticket)} ${message}`, `${at}: nothing was started. ${message}`);
      return;
    }
    const which = step.kind === 'continue' ? { event: step.run.event!, continues: step.run.id } : { event: step.event.id, covers: step.covers };
    // A fix run's agent, and a spec fix's, is told what started it: the events it is for and covers, by the ids of what caused them.
    const fixing = workflow === REVIEW_FIX_WORKFLOW || workflow === SPEC_FIX_WORKFLOW;
    const startedBy =
      step.kind === 'fix' ? [step.event, ...step.covers.map(id => store.transaction(db => eventIn(db, id)))] : fixing && step.kind === 'continue' ? coveredBy(store, ticket, step.run) : [];
    // Only reviews and comments are answered: an approval or a trigger it covers is not.
    const started = startedBy.flatMap(event => (event?.comment === undefined || (event.kind !== 'review' && event.kind !== 'comment') ? [] : [{ id: event.comment, repo: event.tracker }]));
    // A terminal spec's branch is `wozka/spec-<name>`: no title.
    const title = isTerminalTicket(ticket) ? '' : (record?.title ?? `Ticket ${ticket.key}`);
    // In a project that requires tickets, before anything of the run is admitted: without an issue the event stays new.
    if (!(await this.ensureTicket(ticket, workflow, step, forRun, at))) return;
    const wish = forRun !== undefined ? pullWish(repoOf(store, ticket), title, forRun.pull, { continuing: step.kind === 'continue', fix: findFix(store, ticket) }) : this.developerWish(ticket, title, step) ?? { repo: repoOf(store, ticket), title };
    // Cut off before, whatever ended it: not the first run after a triage, which is of the triage's event too.
    const cutOff = step.kind === 'continue' && step.run.workflow !== TRIAGE_WORKFLOW;
    // Read before the run is admitted: a mistake that comes into the file later does not fail it.
    const author = cutOff && (workflow === REVIEW_FIX_WORKFLOW || workflow === PR_FIX_WORKFLOW) ? authorIn(layout.config) : undefined;
    const start = await this.options.engine.start({
      ...which, workflow, admitted, wish,
      // What the run's agents read: the ticket as last vouched. A throw fails the run before Archon starts.
      prepare: async worktree => {
        // Fix runs begin with `update`, which refuses changes that have no commit: the run would fail before an agent can go
        // on with them. Checked as every commit is. Without an author, `update` says so.
        if (author !== undefined) await commitWork(this.options, ticket, { author, message: CUT_OFF_MESSAGE });
        if (fixing) prepareReviewFix({ store, layout }, ticket, worktree.folder, workflow, started, { continuing: cutOff });
        else prepareWork({ store, layout }, ticket, worktree.folder, workflow, { continuing: cutOff });
        // What the earlier run committed: the git in the sandbox does not have it. A step `update` writes it again.
        if (cutOff && forRun === undefined) await writeChange(this.options, { ...worktree, repo: repoOf(store, ticket) });
        // A pull request ticket: its CI, and for a check its change: docs/pull-requests.md. Commits that following its
        // branch dropped were of an earlier run that never pushed them.
        if (forRun !== undefined) {
          if ((worktree.dropped ?? []).length > 0) err(`${at}: the run starts from the pull request's branch as GitHub has it, so ${droppedLine(worktree.dropped!)}`);
          if (worktree.leftFix !== undefined) err(`${at}: the run starts without the fix on ${worktree.leftFix}, because the pull request's branch has commits that it does not hold. The next fix that is pushed there takes its place.`);
          await preparePull(this.options, ticket, worktree.folder, workflow, forRun);
        }
        // Which spec it works on, from the factory's record: docs/stories.md.
        const continuing = step.kind === 'continue';
        if (readsSpec(store, ticket, workflow, { continuing })) prepareSpec(store, ticket, worktree.folder, { continuing });
        // The first build of a developer's spec pull request is said on it once, also when its run is continued.
        const eventId = step.kind === 'continue' ? step.run.event : step.event.id;
        if (workflow === STORY_BUILD_WORKFLOW && eventId !== null) await this.tellStart(ticket, eventId);
      },
    });
    const line = endedLine(store, workflow, start);
    if (line !== undefined) out(`${at}: ${line}`);
    if (!start.started) return;
    const { run } = start;
    if (workFailed(run)) {
      const why = start.error?.message.split('\n')[0] ?? (run.reason === 'time-limit' ? 'It reached the time limit.' : 'No reason was given.');
      err(`${at}: ${workflow} ${run.state}. ${why}`);
      await this.tellFailed(run);
    } else if (workRefused(run)) {
      const { error } = start;
      // With several repos, each that waits, as a triage says them.
      for (const refusal of error instanceof NotApproved ? [error, ...(error.others ?? [])] : [error]) {
        const how = refusal instanceof NotApproved && refusal.command !== undefined ? `See it, and approve it, with: ${refusal.command}` : (refusal?.message.split('\n')[0] ?? '');
        err(`${at}: ${workflow} refused: files wait for your approval. ${how}`.trimEnd());
      }
      await this.tellFailed(run);
    } else if (start.error !== undefined) {
      err(`${at}: ${workflow} ${run.state}. ${start.error.message.split('\n')[0]}`);
    }
    const stage = findTicket(store, ticket)?.stage;
    if (run.state === 'succeeded' && stage === 'spec-approval' && workflow !== findSpec(store, ticket)?.thenWorkflow) {
      out(`${at}: its spec pull request is open, and waits for an approval`);
    } else if (run.state === 'succeeded' && stage !== 'review') {
      err(`${at}: ${workflow} succeeded, but the ticket did not reach review: no pull request that is ready for review was opened.`);
    }
    if (run.state === 'succeeded' && stage === 'review' && workflow === REVIEW_FIX_WORKFLOW) await this.tellWithoutPull(ticket);
  }

  /** What the close stage gets: what it says is for the developer. */
  private get closing(): CloseOptions {
    return { ...this.options, say: line => this.options.err(line) };
  }

  /**
   * With several repos: settles each merged pull request and drops each closed one, while another is open. Each event is
   * done once its part is, so that a repeat after a kill goes on where it stopped.
   */
  private async takeBack(ticket: Ref, { merged, closed }: Extract<Step, { kind: 'parts' }>): Promise<void> {
    const { store, out, err } = this.options;
    const at = lineName(ticket);
    const spec = findSpec(store, ticket);
    const finish = (event: RecordedEvent) => store.transaction(db => finishEventIn(db, event.id));
    // Before a part is taken back: that changes no other.
    const unopened = await this.unopened(ticket, merged);
    const stillOpen = () => {
      const open = openCodePulls(store, ticket, spec).map(({ tracker, key }) => `#${key} of ${tracker}`);
      if (open.length > 0 || unopened.length === 0) return `Still open: ${open.join(', ')}.`;
      const latest = latestRun(store, ticket);
      const next = latest === undefined || !workStopped(latest) ? 'Nothing starts its work again by itself. Close the issue to end the ticket without it.'
        : isTerminalTicket(ticket) ? 'Hand the spec over again to go on.' : 'A comment starts its work again.';
      return `The ticket goes on, because its change in ${unopened.join(', ')} has no pull request yet. ${next}`;
    };
    let stopped = false;
    for (const event of closed) {
      await dropClosed(this.closing, ticket, { tracker: event.tracker, key: event.thread });
      // Before the event is done: whether a run ended for it, or waited and is not continued any more.
      const latest = latestRun(store, ticket);
      stopped ||= latest !== undefined && latest.endedAt !== null && ((latest.state === 'cancelled' && latest.reason === null && latest.endedAt >= event.recordedAt) || (waitingOf(store, ticket) !== undefined && latest.startedAt <= event.recordedAt));
      finish(event);
      out(`${at}: pull request #${event.thread} of ${event.tracker} was closed without a merge, so what the ticket changed there is gone. ${stillOpen()}`);
    }
    if (stopped && findTicket(store, ticket)?.stage === 'review') err(`${at}: its run does not go on, because it worked on that repo too. A review or a comment starts the fix again.`);
    else if (stopped) err(`${at}: its run does not go on, because it worked on that repo too, and no comment starts it again. What becomes of the pull requests that are still open decides how the ticket goes on.`);
    for (const event of merged) {
      const settled = await settleMerged(this.closing, ticket, { tracker: event.tracker, key: event.thread });
      finish(event);
      const what = settled.result === 'settled' ? 'so its branch was deleted and its worktree is at the latest base commit again'
        : settled.result === 'nothing' ? 'and the ticket has no worktree of that repo'
          : settled.reason === 'commits' ? "and the ticket's branch there has other commits, so it stays for the next pull request"
            : settled.reason === 'pull-request' ? 'and its branch stays, because another pull request comes from it' : 'and its worktree stays as it is, because GitHub still has its branch';
      out(`${at}: pull request #${event.thread} of ${event.tracker} was merged, ${what}. ${stillOpen()}`);
    }
  }

  /**
   * With a merge among the events of a ticket in `build` with several repos: those with a change that never had a pull
   * request in this attempt, as when GitHub refused to open the second one. From the clones alone; it asks GitHub nothing.
   */
  private async unopened(ticket: Ref, events: readonly RecordedEvent[]): Promise<string[]> {
    const { store, layout } = this.options;
    if (!events.some(({ kind }) => kind === 'merged') || findTicket(store, ticket)?.stage !== 'build') return [];
    const parts = worktreesOf(store, ticket).filter(({ readOnly }) => !readOnly);
    if (parts.length < 2) return [];
    const pulls = currentPulls(store, ticket, findSpec(store, ticket));
    const found: string[] = [];
    for (const part of parts) {
      if (pulls.some(({ tracker }) => tracker.toLowerCase() === part.repo.toLowerCase())) continue;
      if (await hasOwnChange(Clone.reader(layout, part.repo, this.options), part)) found.push(part.repo);
    }
    return found;
  }

  /**
   * After a fix run of a ticket with several repos: a repo whose change was pushed and that has no open pull request, by the
   * factory's records alone. A workflow of the developer's own can lack the step that opens it.
   */
  private async tellWithoutPull(ticket: Ref): Promise<void> {
    const { store, layout } = this.options;
    const parts = worktreesOf(store, ticket).filter(({ readOnly }) => !readOnly);
    if (parts.length < 2) return;
    const isIn = (repo: string, { tracker }: { tracker: string }) => tracker.toLowerCase() === repo.toLowerCase();
    const open = openCodePulls(store, ticket, findSpec(store, ticket));
    // One that was just merged or closed is taken back at the next pass.
    const ended = eventsOf(store, ticket).filter(({ kind, state }) => state === 'new' && (kind === 'merged' || kind === 'closed'));
    for (const part of parts.filter(({ repo }) => ![...open, ...ended].some(one => isIn(repo, one)))) {
      const clone = Clone.reader(layout, part.repo, this.options);
      const ours = await clone.commitOf(`refs/heads/${part.branch}`);
      // Where the clone keeps what it last pushed. Never pushed: nothing is there.
      const pushed = await clone.fetched(part.branch).catch(() => undefined);
      if (pushed !== ours || !(await hasOwnChange(clone, part))) continue;
      this.sayOnce(
        // Not with the ticket first: the next run of it would forget that, and say it again.
        `without-pull ${keyOf(ticket)} ${part.repo}`,
        `${lineName(ticket)}: its change in ${part.repo} was pushed, but no pull request is open there. The factory's own ${REVIEW_FIX_WORKFLOW} opens it with the step \`pull-request --missing\`, after \`push\`: a workflow of your own needs that step too.`
      );
    }
  }

  /**
   * A ticket that this dispatcher runs something for, with a new merge or close: its run is cancelled, once, and the next
   * pass after it ended closes the ticket or starts it over.
   */
  private cancelOnClose(ticket: Ref, events: RecordedEvent[], unopened: readonly string[]): void {
    const key = keyOf(ticket);
    const stage = findTicket(this.options.store, ticket)?.stage;
    const spec = findSpec(this.options.store, ticket);
    const step = closingOf(this.options.store, ticket, events, stage, spec, unopened).closing;
    // One of several merged while another is open: the run goes on. A part that is being taken back is no run.
    const cancels = step !== undefined && !isOnlyMerged(step) && !(step.kind === 'parts' && this.running.get(key)?.run !== true);
    const closing = isPullTicket(this.options, ticket)
      ? closingOfPull(ticket, events).length > 0
      : isDeveloperSpec(spec) || isTerminalTicket(ticket)
        ? developerEnds(this.options.store, ticket, events, spec, unopened).ends.length > 0
          || (step?.kind === 'parts' && cancels)
        : cancels;
    if (this.cancelled.has(key) || !closing) return;
    this.cancelled.add(key);
    this.options.err(`${lineName(ticket)}: closed${isJiraTicket(ticket) ? '' : ' on GitHub'}, so its run is cancelled`);
    this.options.engine.cancel(ticket).catch((error: Error) => {
      this.cancelled.delete(key);
      this.options.err(`${lineName(ticket)}: its run could not be cancelled. ${error.message}`);
    });
  }

  /**
   * Where a run of a developer's spec works: on a new branch of the factory's own from the commit that was checked, while
   * it has no worktree yet. Undefined for any other ticket.
   */
  private developerWish(ticket: Ref, title: string, step: Step): TicketWish | undefined {
    const { store } = this.options;
    if (step.kind === 'developer-spec') return { repo: repoOf(store, ticket), title, base: step.base, start: { ref: step.ref, commit: step.commit } };
    const spec = findSpec(store, ticket);
    if (!isDeveloperSpec(spec) || spec!.sourceRef === undefined || spec!.pushedCommit === undefined || findWorktree(store, ticket) !== undefined) return undefined;
    return { repo: repoOf(store, ticket), title, start: { ref: spec!.sourceRef, commit: spec!.pushedCommit } };
  }

  /**
   * Whether a run of `workflow` has the issue in Jira that the project requires, made and linked now when it had none:
   * docs/jira.md. Said once when it has not; the event stays new, and a later pass tries again. An issue the ticket is or
   * has already costs no call.
   */
  private async ensureTicket(ticket: Ref, workflow: string, step: Step, forRun: ForRun | undefined, at: string): Promise<boolean> {
    if (!needsTicket(this.options.store, ticket, workflow)) return true;
    const spec = findSpec(this.options.store, ticket);
    const work: WorkToTicket = {
      title: step.kind === 'developer-spec' || forRun !== undefined ? readRecord(this.options, ticket)?.title : undefined,
      change: step.kind === 'developer-spec' ? step.change : spec?.change,
      ...(isTerminalTicket(ticket) ? {} : { pull: { repo: repoOf(this.options.store, ticket), number: Number(ticket.key) } }),
    };
    try {
      const made = await ensureIssue(this.options, ticket, work);
      if (made.result === 'created' && made.issue !== undefined) this.options.out(`${at}: ${made.issue.key} of ${made.issue.site} was created for it, and is linked to it`);
      return true;
    } catch (error) {
      if (this.stopping) return false;
      const { message } = error as Error;
      this.sayOnce(`${keyOf(ticket)} ticket ${message}`, `${at}: nothing was started, as this project requires a ticket in Jira. ${message}`);
      return false;
    }
  }

  /** The start comment of a developer's spec pull request, for the event its first build is for. Not posted: said once. */
  private async tellStart(ticket: Ref, eventId: number): Promise<void> {
    const { store } = this.options;
    const spec = findSpec(store, ticket);
    if (!isDeveloperSpec(spec) || spec!.thread === undefined || spec!.change === undefined || spec!.pushedCommit === undefined || !isFirstBuild(store, ticket, eventId)) return;
    const notPosted = await tellSpecStart(this.options, ticket, eventId, spec!.change, spec!.pushedCommit);
    if (notPosted !== undefined) this.sayOnce(`${keyOf(ticket)} spec-start ${eventId}`, notPosted);
  }

  /** Posts the notice of a failed run. When it cannot be posted, that is said once, and the next passes try again. */
  private async tellFailed(run: RunRecord): Promise<void> {
    const notPosted = await tellWorkFailed(this.options, run);
    if (notPosted !== undefined) this.sayOnce(`${keyOf(run.ticket)} work-failed ${run.id}`, notPosted);
  }

  private sayOnce(key: string, line: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    this.options.err(line);
  }

  /** Records the pull request of a pull request ticket at the decision, and returns the record as it is then. */
  private recordPull(ticket: Ref, pull: PullRecord): PullRecord {
    return this.options.store.transaction(db => recordPullIn(db, ticket, pull));
  }

  /** Once a run of a ticket is admitted, a refusal of it later is said again. */
  private forget(ticket: Ref): void {
    const prefix = `${keyOf(ticket)} `;
    for (const key of this.said) if (key.startsWith(prefix)) this.said.delete(key);
  }
}

const keyOf = ({ tracker, key }: Ref): string => `${tracker}#${key}`;

/** The run of the ticket that waits to be continued, when its latest run is one, and no pull request was dropped since it began. */
function waitingOf(store: Store, ticket: Ref): { run: RunRecord; workflow: string } | undefined {
  const latest = latestRun(store, ticket);
  const waiting = latest === undefined ? undefined : waitingRuns(store).find(({ run }) => run.id === latest.id);
  return waiting !== undefined && droppedDuring(store, ticket, waiting.run) ? undefined : waiting;
}

/** Whether the ticket's run waits for a limit of its own that is still ahead. Then no other run of the ticket starts either: it would meet the same limit. */
function waitsForLimit(store: Store, ticket: Ref): boolean {
  const until = waitingOf(store, ticket)?.run.waitsUntil;
  return typeof until === 'string' && hasOwnWait(store, until);
}

/** The commits that following a pull request's branch dropped, in words: by their short ids, newest first. */
function droppedLine(commits: readonly string[]): string {
  const ids = commits.slice(0, 10).map(commit => commit.slice(0, 12)).join(', ');
  const more = commits.length > 10 ? ` and ${commits.length - 10} more` : '';
  return `${commits.length === 1 ? 'the commit' : `${commits.length} commits`} ${ids}${more} of an earlier run that ${commits.length === 1 ? 'was' : 'were'} never pushed ${commits.length === 1 ? 'was' : 'were'} dropped`;
}

/** The commit a trigger vouched for, when the trigger is the event the decision is for: the poller records it with it. */
function buildCommitOf(events: readonly RecordedEvent[]): string | undefined {
  return events.find(({ kind }) => kind === 'triggered')?.commit;
}

/**
 * Of a developer's spec: the events that end it (`ends`), and the events of its spec pull request that are done once its
 * code pull request exists (`done`). A merge or a close of the spec pull request ends it only before that.
 */
function developerEnds(store: Store, ticket: Ref, events: readonly RecordedEvent[], spec: SpecRecord | undefined, unopened: readonly string[]): { ends: RecordedEvent[]; done: RecordedEvent[] } {
  const code = codePulls(store, ticket, spec).at(-1);
  const closes = (event: RecordedEvent) => event.kind === 'merged' || event.kind === 'closed' || event.kind === 'ticket-closed';
  const ofSpec = (event: RecordedEvent) => isOfSpec(spec, event);
  if (code === undefined) return { ends: events.filter(event => ofSpec(event) && closes(event)), done: [] };
  const several = hasSeveralRepos(store, ticket, spec);
  const pulls = several ? currentPulls(store, ticket, spec) : [];
  const ends = events.filter(event => (several ? ['end', 'over'].includes(outcomeOf(pulls, event, unopened)) : isOn(code, event) && closes(event)));
  return { ends, done: ends.length > 0 ? [] : events.filter(ofSpec) };
}

/** Whether the run for `eventId` is the first `story-build` of the ticket: all its builds were for that event. */
function isFirstBuild(store: Store, ticket: Ref, eventId: number): boolean {
  return store.transaction(
    db =>
      db
        .query<{ n: number }, [string, string, string, number]>(
          'SELECT count(*) AS n FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) AND workflow = ? AND event_id IS NOT ?'
        )
        .get(ticket.tracker, ticket.key, STORY_BUILD_WORKFLOW, eventId)!.n === 0
  );
}

/** A merge or a close of a pull request ticket's own pull request, among its events. */
function closingOfPull(ticket: Ref, events: readonly RecordedEvent[]): RecordedEvent[] {
  return events.filter(({ kind, thread, tracker }) => (kind === 'merged' || kind === 'closed' || kind === 'ticket-closed') && thread === ticket.key && tracker === ticket.tracker);
}

/** Marks the covered approvals and triggers done that are still new. */
function finishCovered(store: Store, covers: readonly number[]): void {
  store.transaction(db => {
    for (const id of covers) {
      const event = eventIn(db, id);
      if (event?.state === 'new' && (event.kind === 'approval' || event.kind === 'triggered')) finishEventIn(db, id);
    }
  });
}

/**
 * The comments, reviews and approvals on pull requests in a repo that a Jira ticket had before it started over in another
 * one. They start nothing: the record that a run reads has only the pull requests of the repo the work is in now.
 */
function ofAnotherRepo(store: Store, ticket: Ref, events: readonly RecordedEvent[]): { events: RecordedEvent[]; line: string } | undefined {
  const repo = isJiraTicket(ticket) ? repoIfChosen(store, ticket) : undefined;
  if (repo === undefined) return undefined;
  // The repos of a superproject's submodules are the ticket's too.
  const now = [repo, ...worktreesOf(store, ticket).map(part => part.repo)].map(name => name.toLowerCase());
  const old = events.filter(({ kind, tracker }) => (kind === 'comment' || kind === 'review' || kind === 'approval') && tracker !== ticket.tracker && !now.includes(tracker.toLowerCase()));
  if (old.length === 0) return undefined;
  const pulls = [...new Set(old.map(({ thread, tracker }) => `#${thread} of ${tracker}`))].join(', ');
  return { events: old, line: `what was written on ${pulls} started nothing: its work is in ${repo} now` };
}

/** Merges alone, with another pull request open or still to be opened: no run is cancelled for them. */
const isOnlyMerged = (step: Step): boolean => step.kind === 'parts' && step.closed.length === 0;

/**
 * Whether a pull request of the ticket was dropped after this run began, so that a run that waits is not continued: it
 * would work on what the person rejected. Its close is done by then.
 */
function droppedDuring(store: Store, ticket: Ref, run: RunRecord): boolean {
  const spec = findSpec(store, ticket);
  if (!hasSeveralRepos(store, ticket, spec)) return false;
  const pulls = currentPulls(store, ticket, spec);
  return eventsOf(store, ticket).some(event => event.kind === 'closed' && event.state === 'done' && event.recordedAt >= run.startedAt && pulls.some(pull => !pull.open && isOn(pull, event)));
}

/** What the merges, closes and `ready` among the events lead to, with the other events and those that are stale. */
function closingOf(store: Store, ticket: Ref, events: RecordedEvent[], stage: Stage | undefined, spec: SpecRecord | undefined, unopened: readonly string[]): { closing: Step | undefined; current: RecordedEvent[]; stale: RecordedEvent[] } {
  // Before the code of a story, its spec pull request is the only one, in the first repo.
  if (stage === undefined || stage === 'spec-approval' || !hasSeveralRepos(store, ticket, spec)) {
    const { current, stale } = ofLatestPull(store, ticket, events, stage, spec);
    return { closing: closingStep(stage, current, spec), current, stale };
  }
  const pulls = currentPulls(store, ticket, spec);
  const about = events.filter(({ kind }) => kind === 'merged' || kind === 'closed' || kind === 'ready');
  const of = (outcome: PullOutcome) => about.filter(event => outcomeOf(pulls, event, unopened) === outcome);
  // Of the spec pull request, which the factory closed, of an earlier one, or of one that was opened again.
  const stale = events.filter(event => (event.kind === 'approval' && isOfSpec(spec, event)) || (about.includes(event) && outcomeOf(pulls, event) === 'nothing'));
  const current = events.filter(event => !stale.includes(event));
  const ends = events.filter(event => event.kind === 'ticket-closed' || of('end').includes(event));
  const [over, merged, closed] = [of('over'), of('settle'), of('drop')];
  let closing: Step | undefined;
  if (ENDING.includes(stage) && ends.length > 0) closing = { kind: 'end', events: ends };
  else if (STARTING_OVER.includes(stage) && over.length > 0) closing = { kind: 'over', event: over.at(-1)! };
  else if (ENDING.includes(stage) && merged.length + closed.length > 0) closing = { kind: 'parts', merged, closed };
  return { closing, current, stale };
}

/**
 * For a ticket with one repo: the closes without a merge and the drafts marked ready of its latest code pull request, or in
 * `spec-approval`
 * of its spec pull request, with every other event (`current`), apart from those of an earlier pull request (`stale`),
 * which must not start a ticket over that has a new one. In `build` and `review` the merge, close, `ready` and
 * approvals of the spec pull request are stale too: it was closed for the code pull request, and says nothing of it.
 */
function ofLatestPull(store: Store, ticket: Ref, events: RecordedEvent[], stage: Stage | undefined, spec: SpecRecord | undefined): { current: RecordedEvent[]; stale: RecordedEvent[] } {
  const pull = codePulls(store, ticket, spec).at(-1);
  const isLatest = (event: RecordedEvent) => (stage === 'spec-approval' ? isOfSpec(spec, event) : pull !== undefined && isOn(pull, event));
  const isStale = (event: RecordedEvent) =>
    isOfSpec(spec, event) && stage !== 'spec-approval'
      ? event.kind === 'merged' || event.kind === 'closed' || event.kind === 'ready' || event.kind === 'approval'
      : (event.kind === 'closed' || event.kind === 'ready') && !isLatest(event);
  return { current: events.filter(event => !isStale(event)), stale: events.filter(isStale) };
}

/**
 * The close stage's row: a merge of a pull request that is not the spec's, or a close of the issue, ends a ticket at
 * work. A code pull request closed without a merge in `build` or `review`, or the spec pull request in `spec-approval`,
 * starts it over.
 */
function closingStep(stage: Stage | undefined, events: RecordedEvent[], spec: SpecRecord | undefined): Step | undefined {
  if (stage === undefined) return undefined;
  const closes = events.filter(event => (event.kind === 'merged' && !isOfSpec(spec, event)) || event.kind === 'ticket-closed' || event.kind === 'closed');
  if (ENDING.includes(stage) && endsTicket(closes)) return { kind: 'end', events: closes };
  const closed = closedWithoutMerge(closes);
  if (closed !== undefined && STARTING_OVER.includes(stage) && (stage !== 'spec-approval' || isOfSpec(spec, closed))) return { kind: 'over', event: closed };
  return undefined;
}

/** The end of a ticket, or its start over, in words. */
function closedLine(step: { kind: 'end'; events: RecordedEvent[]; pull?: boolean | undefined; developer?: boolean | undefined } | { kind: 'over'; pull?: undefined; developer?: undefined }, closed: Closed): string | undefined {
  if (closed.result === 'nothing') return undefined;
  const several = closed.pulls;
  const removed = `its sandbox, ${several === undefined ? 'worktree' : 'worktrees'} and Archon's folders were removed`;
  if (step.kind === 'over') return `${several === undefined || several.others === 1 ? 'its pull request was' : 'its pull requests were'} closed without a merge, so ${removed}, and the ticket starts over in questions`;
  const merged = step.events.some(({ kind }) => kind === 'merged');
  if (several !== undefined && step.events.some(({ kind }) => kind !== 'ticket-closed')) {
    const how = several.others === 0 ? 'each of its pull requests was merged' : several.merged === 0 ? 'its pull requests were closed without a merge' : `none of its pull requests is open any more (${several.merged} merged, ${several.others} closed without a merge)`;
    return `${how}, so the ticket ended: ${removed}${step.developer === true ? ", and the developer's spec branch was left as it is" : ''}`;
  }
  if (step.developer === true) {
    const what = closed.branch === 'none' ? 'nothing had started for it' : `${removed}, and the developer's spec branch was left as it is`;
    const after = !merged && closed.codeClosed === true ? '. The spec stays in the closed pull requests' : '';
    return `${merged ? 'its pull request was merged' : 'its pull request was closed without a merge'}, so the ticket ended: ${what}${after}`;
  }
  if (step.pull === true) {
    const what = closed.branch === 'none' ? 'nothing had started for it' : `${removed}, and its branch is left to GitHub`;
    return `${merged ? 'its pull request was merged' : 'its pull request was closed without a merge'}, so the ticket ended: ${what}`;
  }
  const why = merged ? 'merged' : 'its issue was closed';
  const pulls = closed.closedPullRequests.length === 0 ? '' : several !== undefined && closed.closedPullRequests.length > 1 ? `, its ${closed.closedPullRequests.length} open pull requests closed` : `, pull request ${closed.closedPullRequests.map(n => `#${n}`).join(', ')} closed`;
  return `${why}, so the ticket ended${pulls}: ${removed}`;
}

/** The end of a triage, in words. Never a text of the ticket or of an agent. */
function triagedLine(store: Store, triaged: Triaged): string | undefined {
  if (triaged.result === 'routed') return `triage ended: ${triaged.workflow} chosen, by ${triaged.by}`;
  if (triaged.result === 'questions') return 'triage ended: questions posted';
  if (triaged.result === 'failed') return 'triage failed';
  if (triaged.result === 'not-approved') return 'triage refused: the repo has files you have not approved';
  return endedLine(store, TRIAGE_WORKFLOW, triaged.start);
}

function endedLine(store: Store, workflow: string, start: StartResult): string | undefined {
  if (!start.started) return undefined;
  const { state, reason, waitsUntil } = start.run;
  if (reason === 'usage-limit' && waitsUntil !== null) return `${workflow} ended: it waits for ${HOLD_WORDS[waitIsFor(store, waitsUntil)]}, and goes on by itself after ${timeOf(waitsUntil)}`;
  return `${workflow} ended: ${state}${reason === null ? '' : ` (${reason})`}`;
}

/** Whom commits name. Undefined for a file with a mistake too, for which the engine then refuses the start. */
function authorIn(config: string): Author | undefined {
  try {
    return readRunSettings(config).author;
  } catch {
    return undefined;
  }
}

/** The commit of what an agent had changed when its run was cut off. */
const CUT_OFF_MESSAGE = 'Keep what a run changed before it was cut off';

/** A time as `wozka status` prints it. */
const timeOf = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
