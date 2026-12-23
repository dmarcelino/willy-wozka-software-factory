import type { Database } from 'bun:sqlite';
import type { Budget } from '../config/machine.ts';
import { now, type Store } from './store.ts';

// What is known of the developer's Claude plan, and what holds runs for it: docs/usage.md. The figures come from a
// sandbox, where an agent can replace programs, so they are bounded here: until a limit resets, its figure only rises and
// its reset stays. Nothing else of the account is kept.

/** The limits of the whole plan, by the names of the budget. A limit for one model is none of them. */
export const PLAN_LIMITS = ['five_hour', 'weekly'] as const;
export type PlanLimit = (typeof PLAN_LIMITS)[number];

const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** How long each limit lasts. No figure holds runs for longer. */
const LENGTH_MS: Readonly<Record<PlanLimit, number>> = { five_hour: 5 * HOUR_MS, weekly: 7 * DAY_MS };

/** A figure as a program in a sandbox gave it. */
export interface Claimed {
  used: unknown;
  /** An ISO time. */
  resetsAt: unknown;
}

/** A limit that has not reset since it was read. */
export interface KnownLimit {
  name: PlanLimit;
  /** Percent, rounded down. */
  used: number;
  resetsAt: string;
  readAt: string;
}

/** Why no run starts, and until when. `run` is the wait of the one run that is to be continued. */
export interface Hold {
  for: PlanLimit | 'runs' | 'run';
  until: string;
}

/** Records what was read, as far as it is a figure with a reset ahead. Leaves out everything else, and repeats none of it. */
export function recordPlan(store: Store, claimed: Partial<Record<PlanLimit, Claimed | undefined>>, at = Date.now()): void {
  store.transaction(db => {
    for (const name of PLAN_LIMITS) {
      const { used, resetsAt } = claimed[name] ?? {};
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) continue;
      raiseIn(db, name, Math.min(100, Math.floor(used)), timeOf(resetsAt), at);
    }
  });
}

/**
 * Records that a limit is used up, as Claude Code said when it met it, and returns until when. Undefined when it named no
 * reset and none is known: then nothing is recorded.
 */
export function limitReached(store: Store, name: PlanLimit, resetsAt: string | undefined, at = Date.now()): string | undefined {
  return store.transaction(db => {
    raiseIn(db, name, 100, timeOf(resetsAt), at);
    return knownIn(db, at).find(limit => limit.name === name)?.resetsAt;
  });
}

function raiseIn(db: Database, name: PlanLimit, used: number, reset: number | undefined, at: number): void {
  const known = knownIn(db, at).find(limit => limit.name === name);
  const read = new Date(at).toISOString();
  if (known !== undefined) {
    db.run('UPDATE plan_limit SET used = max(used, ?), read_at = ? WHERE name = ?', [used, read, name]);
    return;
  }
  if (reset === undefined || reset <= at) return;
  db.run('INSERT OR REPLACE INTO plan_limit (name, used, resets_at, read_at) VALUES (?, ?, ?, ?)', [name, used, new Date(Math.min(reset, at + LENGTH_MS[name])).toISOString(), read]);
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,9})?)?(Z|[+-]\d\d:?\d\d)$/;

function timeOf(value: unknown): number | undefined {
  const time = typeof value === 'string' && TIME.test(value) ? Date.parse(value) : NaN;
  return Number.isNaN(time) ? undefined : time;
}

/** What is known of the plan now, within a transaction. A limit that has reset since is not. */
export function knownIn(db: Database, at = Date.now()): KnownLimit[] {
  const rows = db
    .query<{ name: string; used: number; resets_at: string; read_at: string }, [string]>('SELECT name, used, resets_at, read_at FROM plan_limit WHERE resets_at > ?')
    .all(new Date(at).toISOString());
  return PLAN_LIMITS.flatMap(name => rows.filter(row => row.name === name).map(row => ({ name, used: row.used, resetsAt: row.resets_at, readAt: row.read_at })));
}

export const knownOf = (store: Store, at = Date.now()): KnownLimit[] => store.transaction(db => knownIn(db, at));

/** Whether every limit that was ever read is known now and was read within `ms`. */
export function isReadWithin(store: Store, ms: number, at = Date.now()): boolean {
  return store.transaction(db => {
    const known = knownIn(db, at);
    const { n } = db.query<{ n: number }, []>('SELECT count(*) AS n FROM plan_limit').get()!;
    return n > 0 && known.length === n && known.every(({ readAt }) => Date.parse(readAt) > at - ms);
  });
}

/** Whether a limit was ever read, also one that has reset since. */
export const wasEverRead = (store: Store): boolean => store.transaction(db => db.query('SELECT 1 FROM plan_limit').get() !== null);

/**
 * What holds runs, within a transaction, or undefined when nothing does: a share of the plan, the cap on runs, and for the
 * run that is to be continued its own wait. Of several, the one that lasts longest.
 */
export function holdIn(db: Database, budget: Budget, { waitsUntil = null }: { waitsUntil?: string | null } = {}, at = Date.now()): Hold | undefined {
  const holds: Hold[] = [];
  if (waitsUntil !== null && hasOwnWaitIn(db, waitsUntil, at)) holds.push({ for: 'run', until: waitsUntil });
  const share = { five_hour: budget.fiveHour, weekly: budget.weekly };
  for (const { name, used, resetsAt } of knownIn(db, at)) if (used >= share[name]) holds.push({ for: name, until: resetsAt });
  const starts = startsIn(db, at);
  // The oldest that have to leave before one more fits.
  if (starts.length >= budget.runs) holds.push({ for: 'runs', until: new Date(Date.parse(starts[starts.length - budget.runs]!) + DAY_MS).toISOString() });
  return holds.sort((a, b) => Date.parse(b.until) - Date.parse(a.until))[0];
}

/**
 * Whether a run waits for more than a limit of the whole plan. That one holds every run, by the budget as it is now: a run
 * that stopped at a share goes on when the share is raised.
 */
const hasOwnWaitIn = (db: Database, waitsUntil: string, at: number): boolean => Date.parse(waitsUntil) > at && !knownIn(db, at).some(({ resetsAt }) => resetsAt === waitsUntil);
export const hasOwnWait = (store: Store, waitsUntil: string, at = Date.now()): boolean => store.transaction(db => hasOwnWaitIn(db, waitsUntil, at));

/** The same for every ticket: what the dispatcher, the status and `wozka watch` go by. */
export const holdOf = (store: Store, budget: Budget, at = Date.now()): Hold | undefined => store.transaction(db => holdIn(db, budget, {}, at));

/** What holds runs, in words, and the key of the budget it is compared with. For the status and `wozka watch` alike. */
export const HOLD_WORDS: Readonly<Record<Hold['for'], string>> = {
  five_hour: 'the five-hour limit of the Claude plan',
  weekly: 'the weekly limit of the Claude plan',
  runs: 'the cap on runs in 24 hours',
  run: 'a limit of Claude',
};
export const HOLD_KEYS: Readonly<Partial<Record<Hold['for'], string>>> = { five_hour: 'budget.five_hour', weekly: 'budget.weekly', runs: 'budget.runs' };

/** What a run waits for until then: the limit of the plan that resets at that moment, or `run` for any other. */
export const waitIsFor = (store: Store, waitsUntil: string): Hold['for'] =>
  store.transaction(db => {
    const row = db.query<{ name: string }, [string]>('SELECT name FROM plan_limit WHERE resets_at = ?').get(waitsUntil);
    return PLAN_LIMITS.find(name => name === row?.name) ?? 'run';
  });

/** When each run of the last 24 hours was admitted, oldest first. From the factory's own records alone. */
const startsIn = (db: Database, at: number): string[] =>
  db.query<{ started_at: string }, [string]>('SELECT started_at FROM run WHERE started_at > ? ORDER BY started_at').all(new Date(at - DAY_MS).toISOString()).map(row => row.started_at);

/** How many runs count for the cap. */
export const runsToday = (store: Store, at = Date.now()): number => store.transaction(db => startsIn(db, at).length);

/** Forgets what is known of the plan, and ends the waits of runs that met a limit. Returns how many runs waited: not those of tickets that ended, which nothing continues. */
export function forgetPlan(store: Store): { known: number; waited: number } {
  return store.transaction(db => {
    const waited = db.run("UPDATE run SET waits_until = ? WHERE waits_until > ? AND NOT EXISTS (SELECT 1 FROM run c WHERE c.continues = run.id) AND ticket_id IN (SELECT id FROM ticket WHERE stage <> 'ended')", [now(), now()]).changes;
    return { known: db.run('DELETE FROM plan_limit').changes, waited };
  });
}
