import type { TicketWish } from '../sandbox/ticket-sandbox.ts';
import type { Paused } from '../state/breaker.ts';
import type { RecordedEvent } from '../state/events.ts';
import type { RunRecord } from '../state/runs.ts';
import type { Ref } from '../state/tickets.ts';

// The one interface to the engine: docs/engine.md. The factory starts, cancels and reads the runs of tickets only
// through it. `archon-engine.ts` is the one implementation, and the only file that starts Archon's runs.

export type { Outcome, Reason, RunRecord, RunState } from '../state/runs.ts';

export interface StartRequest {
  /** The recorded event the run is for. The ticket is the event's. */
  event: number;
  /** The name of a workflow of the factory or of the developer's `workflows` folder. */
  workflow: string;
  /** The repo and branch of the ticket's worktree, and the names of the secrets its sandbox gets. */
  wish: TicketWish;
}

export type StartResult =
  /** A run was admitted and has ended: its record says how. `error` is why it was refused or failed, when the factory knows. */
  | { started: true; run: RunRecord; error?: Error | undefined }
  /** The event was done or set aside already. Nothing was started. */
  | { started: false; why: 'handled'; event: RecordedEvent }
  /** A comment of the factory's own caused the event. It is set aside now. */
  | { started: false; why: 'own'; event: RecordedEvent }
  /** The ticket is paused, or this run paused it. `notice` says why its notice was not posted, when it was not. The event is still new. */
  | { started: false; why: 'paused'; event: RecordedEvent; paused: Paused; notice?: string | undefined }
  /** As many runs as `parallel` allows are active on the machine. Nothing was counted, and the event is still new. */
  | { started: false; why: 'full'; event: RecordedEvent; parallel: number };

/** Which check before the admission refused. */
export type Check = 'event' | 'stopping' | 'config' | 'update' | 'active' | 'token' | 'workflow';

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
}
