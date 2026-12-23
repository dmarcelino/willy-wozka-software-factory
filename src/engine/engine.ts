import type { Database } from 'bun:sqlite';
import type { TicketWish, Triage, TriageWish } from '../sandbox/ticket-sandbox.ts';
import type { Paused } from '../state/breaker.ts';
import type { RecordedEvent } from '../state/events.ts';
import type { Hold } from '../state/plan.ts';
import type { RunRecord } from '../state/runs.ts';
import type { Ref } from '../state/tickets.ts';
import type { Worktree } from '../worktree/worktrees.ts';

// The one interface to the engine: docs/engine.md. The factory starts, cancels and reads the runs of tickets only
// through it. `archon-engine.ts` is the one implementation, and the only file that starts Archon's runs.

export type { Outcome, Reason, RunRecord, RunState } from '../state/runs.ts';

/** The name of the workflow that triages a ticket. It runs in the ticket's triage sandbox, never in a worktree. */
export const TRIAGE_WORKFLOW = 'triage';

interface Request {
  /** The recorded event the run is for. The ticket is the event's. */
  event: number;
  /** The name of a workflow of the factory, of the developer's `workflows` folder, or of the repo's approved `.archon/`. */
  workflow: string;
  /** Other new comment events of the ticket that this run answers too: done with its admission. */
  covers?: readonly number[] | undefined;
  /** The run of the same event that this one continues: a triage that routed to `workflow`, or one that was stopped or met a limit. */
  continues?: number | undefined;
  /** Called with the run's id once it is admitted, before anything of it runs. */
  admitted?: ((run: number) => void) | undefined;
}

/** A run for work, in the ticket's worktree. */
export interface WorkRequest extends Request {
  /** The repo and branch of the ticket's worktree, and the names of the secrets its sandbox gets. */
  wish: TicketWish;
  /**
   * Writes what the run's agents read into the worktree, after it was opened and while its sandbox is stopped, before
   * Archon starts. What it throws makes the run failed, with that error.
   */
  prepare?: ((worktree: Worktree) => void | Promise<void>) | undefined;
  triage?: undefined;
}

/** Where a triage run is: its copy of the base branch, or the folder with a copy per repo, its input and answer folders, and the folder of its workflows. */
export interface TriagePlace extends Triage {
  source: string;
}

/**
 * A triage, in the ticket's triage sandbox: design of triage-and-routing, decision 4. With several `repos`, it reads a
 * copy of each, and its run has only the workflows of the factory and of the developer: none of a repo's `.archon/`,
 * since it is not known yet which repo the work is for.
 */
export interface TriageRequest extends Request {
  triage: TriageWish & {
    /** Writes the input, while the triage sandbox is stopped. */
    prepare?: ((place: TriagePlace) => void | Promise<void>) | undefined;
    /**
     * After Archon's run succeeded and the sandbox was stopped, before the end is recorded. What it throws makes the
     * run failed, with that error. What it returns is written in the transaction that records the end.
     */
    answered?: ((place: TriagePlace, run: number) => Promise<((db: Database) => void) | undefined>) | undefined;
  };
  wish?: undefined;
}

export type StartRequest = WorkRequest | TriageRequest;

export type StartResult =
  /** A run was admitted and has ended: its record says how. `error` is why it was refused or failed, when the factory knows. */
  | { started: true; run: RunRecord; error?: Error | undefined }
  /** The event was done or set aside already. Nothing was started. */
  | { started: false; why: 'handled'; event: RecordedEvent }
  /** A comment of the factory's own caused the event. It is set aside now. */
  | { started: false; why: 'own'; event: RecordedEvent }
  /** The ticket is paused, or this run paused it. `notice` says why its notice was not posted, when it was not. The event is still new. */
  | { started: false; why: 'paused'; event: RecordedEvent; paused: Paused; notice?: string | undefined }
  /** The budget holds runs, or this run waits for a limit of its own. Nothing was counted, and the event is as it was. */
  | { started: false; why: 'held'; event: RecordedEvent; hold: Hold }
  /** As many runs as `parallel` allows are active on the machine. Nothing was counted, and the event is still new. */
  | { started: false; why: 'full'; event: RecordedEvent; parallel: number };

/** Which check before the admission refused. */
export type Check = 'event' | 'stopping' | 'config' | 'update' | 'active' | 'token' | 'submodules' | 'workflow';

/** A check before the admission refused the start. Nothing was admitted or counted, and the event is still new. */
export class EngineRefused extends Error {
  constructor(
    readonly check: Check,
    message: string
  ) {
    super(message);
  }
}

export type CancelResult =
  /** The run was ended, and its record says how. */
  | { cancelled: true; run: RunRecord }
  /** No run of the ticket was active. Nothing changed. */
  | { cancelled: false };

export interface Engine {
  /** Starts a run for an event, and resolves when it has ended. Throws an `EngineRefused` for a check before the admission. */
  start(request: StartRequest): Promise<StartResult>;
  /** Ends the active run of a ticket, from any process of the factory, and resolves when it is recorded. */
  cancel(ticket: Ref): Promise<CancelResult>;
  /** The latest run of a ticket, or undefined when it never had one. */
  status(ticket: Ref): RunRecord | undefined;
  /**
   * Removes what the engine keeps of the runs in these folders, a ticket's worktree and triage copy, once the ticket has
   * ended or starts over. Follows no link. Returns what it removed. Call it only while nothing runs in them.
   */
  forget(folders: readonly string[]): Promise<string[]>;
}
