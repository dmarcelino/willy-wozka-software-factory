import { readRunSettings } from '../config/machine.ts';
import { EngineRefused, type StartResult, TRIAGE_WORKFLOW } from '../engine/engine.ts';
import { NotApproved } from '../guard/guard.ts';
import { readRecord } from '../poller/thread.ts';
import { eventIn, newEvents, newCommentsAfterFailedWork, type RecordedEvent } from '../state/events.ts';
import { isTicketNoticeSaid } from '../state/notices.ts';
import { failedWorkRuns, latestRun, routedRun, type RunRecord, runningRuns, waitingRuns } from '../state/runs.ts';
import { findTicket, type Ref, ticketId } from '../state/tickets.ts';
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
  | { kind: 'held-back' }
  | { kind: 'work-failed'; run: RunRecord };

const NEW_EVENTS = 1_000;

export class Dispatcher {
  /** What runs, per ticket, and whether it is a run of the engine. */
  private readonly running = new Map<string, { done: Promise<void>; run: boolean }>();
  /** What was said once: a refusal per ticket and message, a pull request per ticket. */
  private readonly said = new Set<string>();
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
      if (this.running.has(keyOf(ticket))) continue;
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
      const run = step.kind === 'triage' || step.kind === 'continue' || step.kind === 'again';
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
    // A routed ticket, or a run for work that was stopped: the same event, continued.
    if (waiting !== undefined && waiting.workflow !== TRIAGE_WORKFLOW) return { kind: 'continue', ...waiting };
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
    const workflow = step.kind === 'triage' ? TRIAGE_WORKFLOW : step.workflow;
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
    const start = await this.options.engine.start({
      ...which, workflow, admitted, wish: { repo: ticket.tracker, title: record?.title ?? `Ticket ${ticket.key}` },
      // What the run's agents read: the ticket as last vouched. A throw fails the run before Archon starts.
      prepare: worktree => prepareWork({ store, layout }, ticket, worktree.folder, workflow),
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
