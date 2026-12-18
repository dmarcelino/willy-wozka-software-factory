import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

// The runs of the engine: docs/state.md and docs/engine.md. A run is recorded as running when its event is admitted,
// in the same transaction, and moves once to how it ended. Only the engine records runs.

export const OUTCOMES = ['succeeded', 'failed', 'cancelled', 'refused', 'interrupted'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type RunState = 'running' | Outcome;

/** Why a run ended as it did, where the outcome alone does not say. A fixed list, so that no text gets into the store. */
export const REASONS = ['not-approved', 'busy', 'update', 'stopped', 'left-behind', 'time-limit', 'unknown-status'] as const;
export type Reason = (typeof REASONS)[number];

export interface RunRecord {
  id: number;
  ticket: Ref;
  /** The event that started it. */
  event: number | null;
  workflow: string;
  /** The engine's id of it, once known. */
  engineId: string | null;
  state: RunState;
  reason: Reason | null;
  /** Whether another process asked to cancel it. */
  cancelAsked: boolean;
  startedAt: string;
  endedAt: string | null;
}

/** As Archon allows the name of a workflow, and the factory the file it is in. */
const WORKFLOW = /^[A-Za-z0-9][\w.-]{0,99}$/;
/** Archon's ids of runs. */
const ENGINE_ID = /^[0-9a-f][0-9a-f-]{7,63}$/;

/** Records a run as running, within a transaction. The caller has admitted its event in the same one. */
export function recordRunIn(db: Database, ticket: Ref, event: number | null, workflow: string): number {
  if (!WORKFLOW.test(workflow)) throw new Error('The name of the workflow is not a plain name, so the run was not recorded');
  const row = db
    .query<{ id: number }, [number, number | null, string, string]>("INSERT INTO run (ticket_id, event_id, workflow, state, started_at) VALUES (?, ?, ?, 'running', ?) RETURNING id")
    .get(ticketId(db, ticket), event, workflow, now())!;
  return row.id;
}

/** How many runs are recorded as running, of every ticket. */
export function runningCountIn(db: Database): number {
  return db.query<{ n: number }, []>("SELECT count(*) AS n FROM run WHERE state = 'running'").get()!.n;
}

/** Keeps the engine's id of a run. */
export function setEngineId(store: Store, run: number, engineId: string): void {
  if (!ENGINE_ID.test(engineId)) throw new Error("This is not an id of Archon's, so it was not recorded");
  store.transaction(db => db.run('UPDATE run SET engine_id = ? WHERE id = ?', [engineId, run]));
}

/** Records how a run ended. Returns false, and changes nothing, when it had ended already. */
export function endRun(store: Store, run: number, outcome: Outcome, reason?: Reason): boolean {
  if (!OUTCOMES.includes(outcome)) throw new Error(`${String(outcome)} is no outcome of a run, so nothing was recorded`);
  if (reason !== undefined && !REASONS.includes(reason)) throw new Error('This is no reason on the list, so nothing was recorded');
  return store.transaction(
    db => db.run("UPDATE run SET state = ?, reason = ?, ended_at = ? WHERE id = ? AND state = 'running'", [outcome, reason ?? null, now(), run]).changes === 1
  );
}

/** Asks for the running run of a ticket to be cancelled. Returns it, or undefined when none is running. */
export function askCancel(store: Store, ticket: Ref): RunRecord | undefined {
  return store.transaction(db => {
    const running = select(db, "WHERE r.ticket_id = ? AND r.state = 'running' ORDER BY r.id DESC LIMIT 1", [ticketId(db, ticket)])[0];
    if (running === undefined) return undefined;
    db.run('UPDATE run SET cancel_asked_at = coalesce(cancel_asked_at, ?) WHERE id = ?', [now(), running.id]);
    return { ...running, cancelAsked: true };
  });
}

export function runOf(store: Store, run: number): RunRecord | undefined {
  return store.transaction(db => select(db, 'WHERE r.id = ?', [run])[0]);
}

/** The runs recorded as running, of every ticket, oldest first. */
export function runningRuns(store: Store): RunRecord[] {
  return store.transaction(db => select(db, "WHERE r.state = 'running' ORDER BY r.id", []));
}

/** The latest run of a ticket, or undefined when it never had one. */
export function latestRun(store: Store, ticket: Ref): RunRecord | undefined {
  return store.transaction(db => {
    const id = db.query<{ id: number }, [string, string]>('SELECT id FROM ticket WHERE tracker = ? AND key = ?').get(ticket.tracker, ticket.key)?.id;
    return id === undefined ? undefined : select(db, 'WHERE r.ticket_id = ? ORDER BY r.id DESC LIMIT 1', [id])[0];
  });
}

interface Row {
  id: number;
  tracker: string;
  key: string;
  event_id: number | null;
  workflow: string;
  engine_id: string | null;
  state: string;
  reason: string | null;
  cancel_asked_at: string | null;
  started_at: string;
  ended_at: string | null;
}

function select(db: Database, where: string, values: (string | number)[]): RunRecord[] {
  const rows = db
    .query<Row, (string | number)[]>(
      `SELECT r.id, t.tracker, t.key, r.event_id, r.workflow, r.engine_id, r.state, r.reason, r.cancel_asked_at, r.started_at, r.ended_at
       FROM run r JOIN ticket t ON t.id = r.ticket_id ${where}`
    )
    .all(...values);
  return rows.map(row => {
    if (row.state !== 'running' && !OUTCOMES.includes(row.state as Outcome)) throw new Error(`Run ${row.id} is in a state this version does not know: ${row.state}`);
    return {
      id: row.id,
      ticket: { tracker: row.tracker, key: row.key },
      event: row.event_id,
      workflow: row.workflow,
      engineId: row.engine_id,
      state: row.state as RunState,
      reason: REASONS.includes(row.reason as Reason) ? (row.reason as Reason) : null,
      cancelAsked: row.cancel_asked_at !== null,
      startedAt: row.started_at,
      endedAt: row.ended_at,
    };
  });
}
