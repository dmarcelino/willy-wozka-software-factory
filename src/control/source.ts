import { visibleName } from '../visible.ts';

/** Who asked for an action: the developer at a terminal, or a session through the MCP server, with what its client calls itself. */
export type Source = { via: 'terminal' } | { via: 'mcp'; client: string };

export const TERMINAL: Source = Object.freeze({ via: 'terminal' });

const MAX_CLIENT = 100;

/** What a client calls itself, on one line. Nobody checked it, so it is always shown as what the client says. */
export function mcpSource(client: unknown): Source {
  const name = typeof client === 'string' ? visibleName(client).trim() : '';
  return { via: 'mcp', client: name === '' ? 'no name' : [...name].slice(0, MAX_CLIENT).join('').trim() };
}

/**
 * How a process that the MCP server started learns its source. It only takes rights away: the event says `mcp`, the
 * limits of the MCP server hold, and errors have no text of others. Whoever sets it for a command of their own gets less.
 */
export const sourceVariables = (source: Source): Record<string, string> => (source.via === 'mcp' ? { WOZKA_SOURCE: 'mcp', WOZKA_CLIENT: source.client } : {});

export const sourceIn = (env: Record<string, string | undefined>): Source => (env.WOZKA_SOURCE === 'mcp' ? mcpSource(env.WOZKA_CLIENT) : TERMINAL);

/** For a person to read. */
export const describeSource = (source: Source): string => (source.via === 'terminal' ? 'the terminal' : `the MCP server, for a client that says it is ${source.client}`);
