import { now, type Store } from './store.ts';
import { type Ref, ticketId } from './tickets.ts';

/** Tokens used with one model. */
export interface Usage {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Records what `measurement` found for a model, in `run` when it was in one. Reported again under the same name, it replaces
 * the earlier figures.
 */
export function recordUsage(store: Store, ticket: Ref, measurement: string, { model, input, output, cacheRead, cacheWrite }: Usage, run?: number): void {
  const tokens = [input, output, cacheRead, cacheWrite];
  if (!tokens.every(count => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error(`Tokens have to be whole numbers from 0, not ${tokens.join(', ')}. Nothing was recorded.`);
  }
  store.transaction(db =>
    db.run(
      `INSERT OR REPLACE INTO usage (ticket_id, measurement, model, input, output, cache_read, cache_write, recorded_at, run_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ticketId(db, ticket), measurement, model, ...tokens, now(), run ?? null]
    )
  );
}

/** What a ticket used in total, per model. */
export function usageOf(store: Store, ticket: Ref): Usage[] {
  return store.transaction(db =>
    db
      .query<Usage, [number]>(
        `SELECT model, sum(input) AS input, sum(output) AS output, sum(cache_read) AS cacheRead, sum(cache_write) AS cacheWrite
         FROM usage WHERE ticket_id = ? GROUP BY model ORDER BY model`
      )
      .all(ticketId(db, ticket))
  );
}

/** What each run of a ticket used, per model, by the run's id. Without what was measured outside a run, or before runs were kept with it. */
export function usageByRun(store: Store, ticket: Ref): Map<number, Usage[]> {
  const rows = store.transaction(db =>
    db
      .query<Usage & { run: number }, [number]>(
        `SELECT run_id AS run, model, sum(input) AS input, sum(output) AS output, sum(cache_read) AS cacheRead, sum(cache_write) AS cacheWrite
         FROM usage WHERE ticket_id = ? AND run_id IS NOT NULL GROUP BY run_id, model ORDER BY run_id, model`
      )
      .all(ticketId(db, ticket))
  );
  const found = new Map<number, Usage[]>();
  for (const { run, ...usage } of rows) found.set(run, [...(found.get(run) ?? []), usage]);
  return found;
}

/** Whether any tokens are recorded for a run. */
export const hasUsage = (store: Store, run: number): boolean => store.transaction(db => db.query('SELECT 1 FROM usage WHERE run_id = ?').get(run) !== null);
