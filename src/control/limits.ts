import type { Database } from 'bun:sqlite';
import { countViaIn } from '../state/events.ts';
import { Told } from '../told.ts';
import type { Source } from './source.ts';

// The circuit breaker counts per ticket, so nothing else would stop a misled session from starting work on every issue.
// These hold for all sessions together, because the state store counts. Each belongs in the transaction that records.

/** Starts of work and handoffs through the MCP server within an hour. */
export const STARTS_AN_HOUR = 10;
/** Specs of the developer that are open and not handed over, for another start through the MCP server. */
export const OPEN_SPECS = 10;

export function assertStartAllowedIn(db: Database, { via }: Source, now = Date.now()): void {
  if (via === 'terminal' || countViaIn(db, 'mcp', new Date(now - 3_600_000).toISOString()) < STARTS_AN_HOUR) return;
  throw new Told(`Through the MCP server at most ${STARTS_AN_HOUR} starts of work and handoffs are taken in an hour, for all sessions together, so nothing was recorded. The terminal has no such limit.`);
}

export function assertSpecAllowedIn(db: Database, { via }: Source): void {
  if (via === 'terminal') return;
  const { n } = db.query<{ n: number }, []>("SELECT count(*) AS n FROM ticket WHERE key GLOB 'spec-*' AND stage = 'spec' AND NOT EXISTS (SELECT 1 FROM spec WHERE spec.ticket_id = ticket.id)").get()!;
  if (n < OPEN_SPECS) return;
  throw new Told(`${n} specs are open and not handed over, and through the MCP server no more than ${OPEN_SPECS} can be, so nothing was made. Hand one over, or drop one. The terminal has no such limit.`);
}
