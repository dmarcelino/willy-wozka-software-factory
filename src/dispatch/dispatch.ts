import { readRunSettings } from '../config/machine.ts';
import { EngineRefused, type StartResult, TRIAGE_WORKFLOW } from '../engine/engine.ts';
import { NotApproved } from '../guard/guard.ts';
import { readRecord } from '../poller/thread.ts';
import { closedWithoutMerge, closeTicket, type Closed, ENDING, endsTicket, startOver, STARTING_OVER } from '../close/close.ts';
import { eventIn, eventsOf, finishEventIn, newEvents, newCommentsAfterFailedWork, newEventsOfReview, type RecordedEvent } from '../state/events.ts';
import { isTicketNoticeSaid } from '../state/notices.ts';
import { failedWorkRuns, latestRun, routedRun, type RunRecord, runningRuns, waitingRuns } from '../state/runs.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { findTicket, moveTicketIn, type Ref, type Stage, ticketId } from '../state/tickets.ts';
import { prepareReviewFix } from '../review/input.ts';
import { REVIEW_FIX_WORKFLOW } from '../review/notices.ts';
import { endClosed, tellHeldBack, triage, type Triaged, type TriageOptions } from '../triage/triage.ts';
import { prepareWork } from '../work/input.ts';
import { isWorkFailedTold, tellWorkFailed, workFailed, workRefused, workStopped } from '../work/notices.ts';

// Which event of which ticket starts which run: docs/poller.md, "Runs". Called after each pass of `wozka watch`. It
// starts runs without waiting for them, at most one per ticket, and as many as `parallel` allows.

export interface DispatchOptions extends TriageOptions {
  /** A line on standard output: a run started or ended. */
  out: (line: string) => void;
  /** A line on standard error: what was refused, and why. */
  err: (line: string) => void;
  /** Ends the runs that are held, as a signal would. */
  stopRuns: () => void;
  /** Ends the runs that are recorded as running but that no process holds, such as those of a watcher that was killed. */
  cleanUp: () => Promise<unknown>;
}

/** What the table says to do for one ticket. */
type Step =
  | { kind: 'triage'; event: RecordedEvent; covers: number[]; continues?: number | undefined }
  | { kind: 'continue'; run: RunRecord; workflow: string }
  | { kind: 'again'; event: RecordedEvent; covers: number[]; workflow: string }
  | { kind: 'close'; event: RecordedEvent }
  /** A merge or a close of the issue of a ticket at work: the close stage. */
  | { kind: 'end'; events: RecordedEvent[] }
  /** A pull request closed without a merge: the ticket starts over. */
  | { kind: 'over'; event: RecordedEvent }
  /** Events that start nothing and are done: a draft marked ready moves the ticket from `build` to `review`. */
  | { kind: 'done'; events: RecordedEvent[]; ready: boolean }
  | { kind: 'fix'; event: RecordedEvent; covers: number[] }
  | { kind: 'held-back' }
  | { kind: 'work-failed'; run: RunRecord };

const NEW_EVENTS = 1_000;

export class Dispatcher {
  /** What runs, per ticket, and whether it is a run of the engine. */
  private readonly running = new Map<string, { done: Promise<void>; run: boolean }>();
  /** What was said once: a refusal per ticket and message, a pull request per ticket. */
  private readonly said = new Set<string>();
  /** The tickets whose active run was asked to end because the ticket closed. */
  private readonly cancelled = new Set<string>();
  private stopping = false;

  constructor(private readonly options: DispatchOptions) {}

  /** How many tickets have something running. */
  get size(): number {
    return this.running.size;
  }

  /** Starts what the new events and the runs that wait call for, oldest ticket first. Waits for none of the runs. */
  async pass(): Promise<void> {
    if (this.stopping) return;
    const { layout } = this.options;
    let parallel: number;
    try {
      parallel = readRunSettings(layout.config).parallel;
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
        this.cancelOnClose(ticket, events);
        continue;
      }
      let step: Step | undefined;
      try {
        step = this.stepFor(ticket, events);
      } catch (error) {
        // One ticket whose records cannot be read stops no other.
        const message = (error as Error).message.replace(/\.$/, '');
        this.sayOnce(`${keyOf(ticket)} ${message}`, `${ticket.tracker} #${ticket.key}: skipped. ${message}. Nothing starts for it until that changes.`);
        continue;
      }
      if (step === undefined) continue;
      const run = step.kind === 'triage' || step.kind === 'continue' || step.kind === 'again' || step.kind === 'fix';
      if (run && runs() + others >= parallel) continue;
      this.launch(ticket, step, run);
    }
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
      const tickets = [...this.running.keys()].map(key => key.replace('#', ' #')).join(', ');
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
    for (const { run } of waitingRuns(store)) add(run.ticket);
    // A failed run whose notice could not be posted: it is tried again.
    for (const run of failedWorkRuns(store, TRIAGE_WORKFLOW)) if (!isWorkFailedTold(this.options, run)) add(run.ticket);
    return [...found.values()].sort((a, b) => a.id - b.id).map(({ ticket, events }) => [ticket, events.sort((a, b) => a.id - b.id)]);
  }

  /** The table of design decision 3 of triage-and-routing. */
  private stepFor(ticket: Ref, events: RecordedEvent[]): Step | undefined {
    const { store } = this.options;
    const stage = findTicket(store, ticket)?.stage;
    const record = readRecord(this.options, ticket);
    if (record?.pullRequest) {
      this.sayOnce(`pull request ${keyOf(ticket)}`, `${ticket.tracker} #${ticket.key}: a pull request. The factory does not work on pull requests yet, so its events wait.`);
      return undefined;
    }
    // An ended ticket starts nothing, also not a run that waited when it ended.
    if (stage === undefined || stage === 'ended') return undefined;
    const latest = latestRun(store, ticket);
    const waiting = latest === undefined ? undefined : waitingRuns(store).find(({ run }) => run.id === latest.id);
    if (stage === 'triage' || stage === 'questions') {
      const closed = events.find(({ kind }) => kind === 'ticket-closed');
      if (closed !== undefined) return { kind: 'close', event: closed };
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
    const { current, stale } = ofLatestPull(store, ticket, events);
    const closing = closingStep(stage, current);
    if (closing !== undefined) return closing;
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
      if (asked.length > 0) return { kind: 'fix', event: asked.at(-1)!, covers: asked.slice(0, -1).map(({ id }) => id) };
      if (latest?.workflow === REVIEW_FIX_WORKFLOW && workFailed(latest) && !isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
      return undefined;
    }
    if ((stage !== 'spec' && stage !== 'build') || latest === undefined || latest.workflow === TRIAGE_WORKFLOW || !workStopped(latest)) return undefined;
    // Work that failed, or was refused for files that wait for approval: the newest comment since starts the routed workflow again, for all of them.
    const comments = events.filter(({ kind }) => kind === 'comment');
    if (comments.length > 0) {
      const workflow = routedRun(store, ticket)?.routedTo;
      if (workflow === null || workflow === undefined) throw new Error('No triage routed it to a workflow');
      const event = comments.at(-1)!;
      return { kind: 'again', event, covers: comments.slice(0, -1).map(({ id }) => id), workflow };
    }
    // Its notice, when it could not be posted after the run.
    if (!isWorkFailedTold(this.options, latest)) return { kind: 'work-failed', run: latest };
    return undefined;
  }

  private launch(ticket: Ref, step: Step, run: boolean): void {
    const key = keyOf(ticket);
    const done = this.run(ticket, step)
      .catch((error: Error) => {
        if (error instanceof EngineRefused) this.sayOnce(`${key} ${error.message}`, `${ticket.tracker} #${ticket.key}: nothing was started. ${error.message}`);
        else this.options.err(`${ticket.tracker} #${ticket.key}: ${error.message}`);
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, { done, run });
  }

  private async run(ticket: Ref, step: Step): Promise<void> {
    const { out, err } = this.options;
    const at = `${ticket.tracker} #${ticket.key}`;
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
    if (step.kind === 'work-failed') {
      await this.tellFailed(step.run);
      return;
    }
    if (step.kind === 'end' || step.kind === 'over') {
      const close = { ...this.options, say: (line: string) => this.options.err(line) };
      const closed = step.kind === 'end' ? await closeTicket(close, ticket, step.events) : await startOver(close, ticket, step.event);
      const line = closedLine(step, closed);
      if (line !== undefined) out(`${at}: ${line}`);
      this.cancelled.delete(keyOf(ticket));
      return;
    }
    if (step.kind === 'done') {
      const { store } = this.options;
      store.transaction(db => {
        for (const event of step.events) finishEventIn(db, event.id);
        if (step.ready) moveTicketIn(db, ticket, 'build', 'review');
      });
      if (step.ready) out(`${at}: its pull request was marked ready for review, so the ticket is in review`);
      return;
    }
    const workflow = step.kind === 'triage' ? TRIAGE_WORKFLOW : step.kind === 'fix' ? REVIEW_FIX_WORKFLOW : step.workflow;
    const admitted = (run: number) => {
      this.forget(ticket);
      out(`${at}: ${workflow} started (run ${run})`);
    };
    if (step.kind === 'triage') {
      const triaged = await triage(this.options, step.event, { covers: step.covers, continues: step.continues, admitted });
      const line = triagedLine(triaged);
      if (line !== undefined) out(`${at}: ${line}`);
      if (triaged.result === 'failed') err(`${at}: triage failed. ${triaged.reason}`);
      return;
    }
    const record = readRecord(this.options, ticket);
    const { store, layout } = this.options;
    const which = step.kind === 'continue' ? { event: step.run.event!, continues: step.run.id } : { event: step.event.id, covers: step.covers };
    // A fix run's agent is told what started it: the events it is for and covers, by the ids of what caused them.
    const fixing = workflow === REVIEW_FIX_WORKFLOW;
    const startedBy =
      step.kind === 'fix' ? [step.event, ...step.covers.map(id => store.transaction(db => eventIn(db, id)))] : fixing && step.kind === 'continue' ? coveredBy(store, ticket, step.run) : [];
    const started = startedBy.flatMap(event => (event?.comment === undefined ? [] : [event.comment]));
    const start = await this.options.engine.start({
      ...which, workflow, admitted, wish: { repo: ticket.tracker, title: record?.title ?? `Ticket ${ticket.key}` },
      // What the run's agents read: the ticket as last vouched. A throw fails the run before Archon starts.
      prepare: worktree => (fixing ? prepareReviewFix({ store, layout }, ticket, worktree.folder, workflow, started) : prepareWork({ store, layout }, ticket, worktree.folder, workflow)),
    });
    const line = endedLine(workflow, start);
    if (line !== undefined) out(`${at}: ${line}`);
    if (!start.started) return;
    const { run } = start;
    if (workFailed(run)) {
      const why = start.error?.message.split('\n')[0] ?? (run.reason === 'time-limit' ? 'It reached the time limit.' : 'No reason was given.');
      err(`${at}: ${workflow} ${run.state}. ${why}`);
      await this.tellFailed(run);
    } else if (workRefused(run)) {
      const { error } = start;
      const how = error instanceof NotApproved && error.command !== undefined ? `See it, and approve it, with: ${error.command}` : (error?.message.split('\n')[0] ?? '');
      err(`${at}: ${workflow} refused: files wait for your approval. ${how}`.trimEnd());
      await this.tellFailed(run);
    } else if (start.error !== undefined) {
      err(`${at}: ${workflow} ${run.state}. ${start.error.message.split('\n')[0]}`);
    }
    if (run.state === 'succeeded' && findTicket(store, ticket)?.stage !== 'review') {
      err(`${at}: ${workflow} succeeded, but the ticket did not reach review: no pull request that is ready for review was opened.`);
    }
  }

  /**
   * A ticket that this dispatcher runs something for, with a new merge or close: its run is cancelled, once, and the next
   * pass after it ended closes the ticket or starts it over.
   */
  private cancelOnClose(ticket: Ref, events: RecordedEvent[]): void {
    const key = keyOf(ticket);
    const { current } = ofLatestPull(this.options.store, ticket, events);
    if (this.cancelled.has(key) || closingStep(findTicket(this.options.store, ticket)?.stage, current) === undefined) return;
    this.cancelled.add(key);
    this.options.err(`${ticket.tracker} #${ticket.key}: closed on GitHub, so its run is cancelled`);
    this.options.engine.cancel(ticket).catch((error: Error) => {
      this.cancelled.delete(key);
      this.options.err(`${ticket.tracker} #${ticket.key}: its run could not be cancelled. ${error.message}`);
    });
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

  /** Once a run of a ticket is admitted, a refusal of it later is said again. */
  private forget(ticket: Ref): void {
    const prefix = `${keyOf(ticket)} `;
    for (const key of this.said) if (key.startsWith(prefix)) this.said.delete(key);
  }
}

const keyOf = ({ tracker, key }: Ref): string => `${tracker}#${key}`;

/**
 * What a fix run that is continued was started for: its event, and the reviews and comments it covered then, which are
 * those done after the event of the fix run before it. The store does not link covered events to their run.
 */
function coveredBy(store: Store, ticket: Ref, run: RunRecord): RecordedEvent[] {
  const event = run.event!;
  const earlier = store.transaction(db =>
    db
      .query<{ event: number | null }, [string, string, string, number]>(
        'SELECT max(event_id) AS event FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) AND workflow = ? AND event_id < ?'
      )
      .get(ticket.tracker, ticket.key, REVIEW_FIX_WORKFLOW, event)?.event ?? 0
  );
  return eventsOf(store, ticket).filter(
    ({ id, kind, state }) => id === event || (id > earlier && id < event && state === 'done' && (kind === 'review' || kind === 'comment'))
  );
}

/**
 * The closes without a merge and the drafts marked ready of the ticket's latest pull request, with every other event
 * (`current`), apart from those of an earlier pull request (`stale`), which must not start a ticket over that has a new one.
 */
function ofLatestPull(store: Store, ticket: Ref, events: RecordedEvent[]): { current: RecordedEvent[]; stale: RecordedEvent[] } {
  const pull = threadsOf(store, ticket).filter(({ kind }) => kind === 'pull-request').at(-1)?.key;
  const isStale = ({ kind, thread }: RecordedEvent) => (kind === 'closed' || kind === 'ready') && thread !== pull;
  return { current: events.filter(event => !isStale(event)), stale: events.filter(isStale) };
}

/** The close stage's row: a merge or a close of the issue ends a ticket at work, a pull request closed without a merge in `build` or `review` starts it over. */
function closingStep(stage: Stage | undefined, events: RecordedEvent[]): Step | undefined {
  if (stage === undefined) return undefined;
  const closes = events.filter(({ kind }) => kind === 'merged' || kind === 'ticket-closed' || kind === 'closed');
  if (ENDING.includes(stage) && endsTicket(closes)) return { kind: 'end', events: closes };
  const closed = closedWithoutMerge(closes);
  if (closed !== undefined && STARTING_OVER.includes(stage)) return { kind: 'over', event: closed };
  return undefined;
}

/** The end of a ticket, or its start over, in words. */
function closedLine(step: { kind: 'end'; events: RecordedEvent[] } | { kind: 'over' }, closed: Closed): string | undefined {
  if (closed.result === 'nothing') return undefined;
  const removed = 'its sandbox, worktree and Archon\'s folders were removed';
  if (step.kind === 'over') return `its pull request was closed without a merge, so ${removed}, and the ticket starts over in questions`;
  const why = step.events.some(({ kind }) => kind === 'merged') ? 'merged' : 'its issue was closed';
  const pulls = closed.closedPullRequests.length === 0 ? '' : `, pull request ${closed.closedPullRequests.map(n => `#${n}`).join(', ')} closed`;
  return `${why}, so the ticket ended${pulls}: ${removed}`;
}

/** The end of a triage, in words. Never a text of the ticket or of an agent. */
function triagedLine(triaged: Triaged): string | undefined {
  if (triaged.result === 'routed') return `triage ended: ${triaged.workflow} chosen, by ${triaged.by}`;
  if (triaged.result === 'questions') return 'triage ended: questions posted';
  if (triaged.result === 'failed') return 'triage failed';
  if (triaged.result === 'not-approved') return 'triage refused: the repo has files you have not approved';
  return endedLine(TRIAGE_WORKFLOW, triaged.start);
}

function endedLine(workflow: string, start: StartResult): string | undefined {
  if (!start.started) return undefined;
  const { state, reason } = start.run;
  return `${workflow} ended: ${state}${reason === null ? '' : ` (${reason})`}`;
}
