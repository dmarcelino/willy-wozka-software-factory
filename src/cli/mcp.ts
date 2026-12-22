import { safeMessage } from '../control/errors.ts';
import { serve } from '../mcp/protocol.ts';
import { toolsFor, type ToolOptions } from '../mcp/tools.ts';
import { StoreUnusable } from '../state/store.ts';
import { factoryIn } from './approvals.ts';
import { type Command, command } from './command.ts';
import { self } from './self.ts';

// The MCP server for the developer's own AI tools: docs/mcp.md.

const HOW_TO_ADD = 'An AI tool starts it. Add it to Claude Code with:\n  claude mcp add --scope user wozka -- wozka mcp\nAdd it to Codex with:\n  codex mcp add wozka -- wozka mcp\nMore: docs/mcp.md';

/** A server goes on after an update of the factory, and then cannot use what the new version changed. */
const errorText = (error: unknown): string => `${safeMessage(error)}${error instanceof StoreUnusable ? ' After an update of the factory, restart this MCP server in the AI tool.' : ''}`;

/** Only tests take GitHub, Jira and the tokens from elsewhere. */
export const mcpCommand = (elsewhere: Partial<ToolOptions> = {}): Command => command({
  name: 'mcp',
  summary: 'Let an AI tool on this machine, such as Claude Code, use the factory',
  details:
    'An MCP server over standard input and output, which the AI tool starts itself. It opens no port. ' +
    'With it a session can see what the factory does, start work, and start a spec and hand it over. ' +
    'What protects the factory it can only ask for: you see and confirm that with wozka requests. ' +
    'It never shows the title, text or comments of a ticket.\n' +
    'Add it to Claude Code with: claude mcp add --scope user wozka -- wozka mcp\n' +
    'Add it to Codex with: codex mcp add wozka -- wozka mcp\n' +
    'More: docs/mcp.md.',
  async run({ context: { env, err, manifest } }) {
    if (process.stdin.isTTY) throw new Error(`wozka mcp is not for a terminal. ${HOW_TO_ADD}`);
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    for (const name of signals) process.on(name, stop);
    try {
      const tools = toolsFor({ layout: () => factoryIn(env), env, self: self(), ...elsewhere });
      const code = await serve({ tools, input: process.stdin, output: process.stdout, err, version: manifest?.factory ?? 'development', signal: stopping.signal, errorText });
      // At once, also while a spec starts: that is a process of its own, and goes on. What else acts is whole or not done.
      process.exit(code);
    } finally {
      for (const name of signals) process.off(name, stop);
    }
  },
});

export const mcp = mcpCommand();
