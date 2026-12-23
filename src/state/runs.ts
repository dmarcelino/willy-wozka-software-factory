import type { Database } from 'bun:sqlite';
import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

// The runs of the engine: docs/state.md and docs/engine.md. A run is recorded as running when its event is admitted,
// in the same transaction, and moves once to how it ended. Only the engine records runs.

export const OUTCOMES = ['succeeded', 'failed', 'cancelled', 'refused', 'interrupted'] as const;
export type Outcome = (typeof OUTCOMES)[number];
export type RunState = 'running' | Outcome;

/** Why a run ended as it did, where the outcome alone does not say. A fixed list, so that no text gets into the store. */
export const REASONS = ['not-approved', 'busy', 'update', 'stopped', 'left-behind', 'time-limit', 'unknown-status', 'usage-limit'] as const;
export type Reason = (typeof REASONS)[number];

/** How a triage chose the workflow it routed its ticket to: docs/triage.md. */
export const ROUTED_BY = ['label', 'rule', 'triage', 'default'] as const;
export type RoutedBy = (typeof ROUTED_BY)[number];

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
  /** The run of the same event that this one continues. */
  continues: number | null;
  /** For a triage that chose a workflow: which, and how. */
  routedTo: string | null;
  routedBy: RoutedBy | null;
  /** For a run that met a limit of the Claude plan, or the budget: until when it waits. Set while it still runs. */
  waitsUntil: string | null;
}

/** As Archon allows the name of a workflow, and the factory the file it is in. */
const WORKFLOW = /^[A-Za-z0-9][\w.-]{0,99}$/;
/** Archon's ids of runs. */
const ENGINE_ID = /^[0-9a-f][0-9a-f-]{7,63}$/;

/** Records a run as running, within a transaction. The caller has admitted its event in the same one. */
export function recordRunIn(db: Database, ticket: Ref, event: number | null, workflow: string, continues?: number): number {
  if (!WORKFLOW.test(workflow)) throw new Error('The name of the workflow is not a plain name, so the run was not recorded');
  const row = db
    .query<{ id: number }, [number, number | null, string, string, number | null]>(
      "INSERT INTO run (ticket_id, event_id, workflow, state, started_at, continues) VALUES (?, ?, ?, 'running', ?, ?) RETURNING id"
    )
    .get(ticketId(db, ticket), event, workflow, now(), continues ?? null)!;
  return row.id;
}

/** Whether a plain name of a workflow, as runs record it. */
export const isWorkflowName = (name: string): boolean => WORKFLOW.test(name);

/** A run by its id, within a transaction. */
export function runIn(db: Database, run: number): RunRecord | undefined {
  return select(db, 'WHERE r.id = ?', [run])[0];
}

/** The latest run of an event, within a transaction. */
export function latestRunOfEventIn(db: Database, event: number): RunRecord | undefined {
  return select(db, 'WHERE r.event_id = ? ORDER BY r.id DESC LIMIT 1', [event])[0];
}

/** Whether another run continues this one, within a transaction. */
export function isContinuedIn(db: Database, run: number): boolean {
  return db.query('SELECT 1 FROM run WHERE continues = ?').get(run) !== null;
}

/**
 * Whether a run that ended may be continued for `workflow`: a triage that routed its ticket there, or a run of the same
 * workflow that ended because the factory stopped, was killed, an update began, or it met a limit of the Claude plan. Whether
 * its wait is over, `holdIn` says.
 */
export function mayContinue(run: RunRecord, workflow: string): boolean {
  if (run.state === 'succeeded') return run.routedTo === workflow;
  if (run.workflow !== workflow) return false;
  return (
    (run.state === 'cancelled' && run.reason === 'stopped') ||
    (run.state === 'interrupted' && (run.reason === 'left-behind' || run.reason === 'usage-limit')) ||
    (run.state === 'refused' && run.reason === 'update')
  );
}

/**
 * The runs that wait to be continued: each the latest of its event, not continued yet, and either a triage that
 * routed or a run that was stopped, left behind, met an update or a limit of the plan, also while its wait lasts. With the workflow to continue it with. Oldest first.
 */
export function waitingRuns(store: Store): { run: RunRecord; workflow: string }[] {
  return store.transaction(db =>
    select(
      db,
      `WHERE r.state != 'running' AND r.event_id IS NOT NULL AND r.id = (SELECT max(o.id) FROM run o WHERE o.event_id = r.event_id)
         AND NOT EXISTS (SELECT 1 FROM run c WHERE c.continues = r.id) ORDER BY r.id`,
      []
    )
  )
    .map(run => ({ run, workflow: run.routedTo ?? run.workflow }))
    .filter(({ run, workflow }) => mayContinue(run, workflow));
}

/** Records, within a transaction, the workflow that a triage run chose for its ticket, and how. Only once. */
export function routeIn(db: Database, run: number, workflow: string, by: RoutedBy): void {
  if (!WORKFLOW.test(workflow) || !ROUTED_BY.includes(by)) throw new Error('This is no workflow or way of choosing it, so nothing was recorded');
  if (db.run('UPDATE run SET routed_to = ?, routed_by = ? WHERE id = ? AND routed_to IS NULL', [workflow, by, run]).changes !== 1) {
    throw new Error(`Run ${run} was routed already, or is not recorded`);
  }
}

/** The latest triage run of a ticket that routed it to a workflow, or undefined when none did. */
export function routedRun(store: Store, ticket: Ref): RunRecord | undefined {
  return store.transaction(db => {
    const id = db.query<{ id: number }, [string, string]>('SELECT id FROM ticket WHERE tracker = ? AND key = ?').get(ticket.tracker, ticket.key)?.id;
    return id === undefined ? undefined : select(db, 'WHERE r.ticket_id = ? AND r.routed_to IS NOT NULL ORDER BY r.id DESC LIMIT 1', [id])[0];
  });
}

/**
 * The latest run of each ticket in `spec` or `build`, where it is a run for work, not of `triage`, that failed, reached
 * its time limit or was refused for files that wait for approval; and of each ticket in `review`, where it is a run of
 * `reviewFix` that failed or reached its time limit. Oldest first.
 */
export function failedWorkRuns(store: Store, triage: string, reviewFix = 'review-fix', specFix = 'spec-fix'): RunRecord[] {
  const stopped = "(r.state = 'failed' OR (r.state = 'interrupted' AND r.reason = 'time-limit') OR (r.state = 'refused' AND r.reason = 'not-approved'))";
  const failed = "(r.state = 'failed' OR (r.state = 'interrupted' AND r.reason = 'time-limit'))";
  return store.transaction(db =>
    select(
      db,
      `WHERE r.id = (SELECT max(o.id) FROM run o WHERE o.ticket_id = r.ticket_id) AND (
           (t.stage IN ('spec', 'build') AND r.workflow != ? AND ${stopped})
        OR (t.stage = 'spec-approval' AND r.workflow != ? AND r.workflow != ? AND ${stopped})
        OR (t.stage = 'spec-approval' AND r.workflow = ? AND ${failed})
        OR (t.stage = 'review' AND r.workflow = ? AND ${failed})) ORDER BY r.id`,
      [triage, triage, specFix, specFix, reviewFix]
    )
  );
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

/**
 * Records how a run ended. Returns false, and changes nothing, when it had ended already. `within` is done in the same
 * transaction, only when the run had not ended yet: what the run decided is recorded together with its end, or not at all.
 */
export function endRun(store: Store, run: number, outcome: Outcome, reason?: Reason, within?: (db: Database) => void): boolean {
  if (!OUTCOMES.includes(outcome)) throw new Error(`${String(outcome)} is no outcome of a run, so nothing was recorded`);
  if (reason !== undefined && !REASONS.includes(reason)) throw new Error('This is no reason on the list, so nothing was recorded');
  if (reason === 'usage-limit' && outcome !== 'interrupted') throw new Error('Only an interrupted run ends at a limit, so nothing was recorded');
  return store.transaction(db => {
    if (reason === 'usage-limit' && runIn(db, run)?.waitsUntil === null) throw new Error(`Until when run ${run} waits is not recorded, so its end was not either`);
    const ended = db.run("UPDATE run SET state = ?, reason = ?, ended_at = ? WHERE id = ? AND state = 'running'", [outcome, reason ?? null, now(), run]).changes === 1;
    if (ended) within?.(db);
    return ended;
  });
}

/** Keeps until when a running run waits, which makes the process that holds it end it. The later of two counts. */
export function setWait(store: Store, run: number, until: string): void {
  const wait = new Date(until).toISOString();
  store.transaction(db => db.run("UPDATE run SET waits_until = max(coalesce(waits_until, ''), ?) WHERE id = ? AND state = 'running'", [wait, run]));
}

/** The running run of a ticket, or undefined. */
export function activeRun(store: Store, ticket: Ref): RunRecord | undefined {
  return store.transaction(db => select(db, "WHERE r.ticket_id = ? AND r.state = 'running' ORDER BY r.id DESC LIMIT 1", [ticketId(db, ticket)])[0]);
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

/** All runs of a ticket, oldest first. */
export function runsOf(store: Store, ticket: Ref): RunRecord[] {
  return store.transaction(db => select(db, 'WHERE r.ticket_id = ? ORDER BY r.id', [ticketId(db, ticket)]));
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
  continues: number | null;
  routed_to: string | null;
  routed_by: string | null;
  waits_until: string | null;
}

function select(db: Database, where: string, values: (string | number)[]): RunRecord[] {
  const rows = db
    .query<Row, (string | number)[]>(
      `SELECT r.id, t.tracker, t.key, r.event_id, r.workflow, r.engine_id, r.state, r.reason, r.cancel_asked_at, r.started_at, r.ended_at,
              r.continues, r.routed_to, r.routed_by, r.waits_until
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
      continues: row.continues,
      routedTo: row.routed_to !== null && WORKFLOW.test(row.routed_to) ? row.routed_to : null,
      routedBy: ROUTED_BY.includes(row.routed_by as RoutedBy) ? (row.routed_by as RoutedBy) : null,
      waitsUntil: row.waits_until,
    };
  });
}
