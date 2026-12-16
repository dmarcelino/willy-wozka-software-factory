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

/** Records what `measurement` found for a model. Reported again under the same name, it replaces the earlier figures. */
export function recordUsage(store: Store, ticket: Ref, measurement: string, { model, input, output, cacheRead, cacheWrite }: Usage): void {
  const tokens = [input, output, cacheRead, cacheWrite];
  if (!tokens.every(count => Number.isSafeInteger(count) && count >= 0)) {
    throw new Error(`Tokens have to be whole numbers from 0, not ${tokens.join(', ')}. Nothing was recorded.`);
  }
  store.transaction(db =>
    db.run(
      `INSERT OR REPLACE INTO usage (ticket_id, measurement, model, input, output, cache_read, cache_write, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [ticketId(db, ticket), measurement, model, ...tokens, now()]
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
