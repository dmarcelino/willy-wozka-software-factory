import { agentStep } from './cli/agent-step.ts';
import { appKey } from './cli/app-key.ts';
import { approvals } from './cli/approvals.ts';
import { approve } from './cli/approve.ts';
import { install, update } from './cli/change.ts';
import { asksForHelp, type CliContext, type Command, type Description, helpOf, listOf, UsageError } from './cli/command.ts';
import { config } from './cli/config.ts';
import { credential } from './cli/credential.ts';
import { hostStep } from './cli/host-step.ts';
import { mcp } from './cli/mcp.ts';
import { requests } from './cli/requests.ts';
import { resume } from './cli/resume.ts';
import { revoke } from './cli/revoke.ts';
import { shell } from './cli/shell.ts';
import { smokeTest } from './cli/smoke-test.ts';
import { spec } from './cli/spec.ts';
import { start } from './cli/start.ts';
import { status } from './cli/status.ts';
import { version } from './cli/version.ts';
import { watchCli } from './cli/watch.ts';

/** Every command except `help`. A new command gets a file in `src/cli/` and a place here. */
export const COMMANDS: readonly Command[] = [version, install, update, shell, start, spec, approve, approvals, revoke, config, credential, appKey, watchCli, status, requests, mcp, resume, smokeTest, agentStep, hostStep];

/** Help is answered before anything is parsed, so `help` is described like a command but never run as one. */
const HELP: Description = {
  name: 'help',
  summary: 'Show the commands, or what one command does',
  arguments: [{ name: 'command', optional: true, help: 'The command to explain' }],
};

/** Runs one command and returns the exit code: 0 for success, 1 for a failure, 2 for wrong usage. */
export async function runCli(argv: readonly string[], context: CliContext, commands = COMMANDS): Promise<number> {
  const all = [...commands, HELP];
  const [first, ...args] = argv;
  if (first === undefined) {
    context.err(listOf(all));
    return 2;
  }
  try {
    if (first === 'help' || asksForHelp(argv)) {
      const topic = helpTopic(first, args);
      context.out(topic === undefined ? listOf(all) : helpOf(find(all, topic)));
      return 0;
    }
    return await find(commands, commandName(first)).run(args, context);
  } catch (error) {
    if (error instanceof UsageError) {
      context.err(`${error.message}\nSee: wozka help${error.command === undefined ? '' : ` ${error.command}`}`);
      return 2;
    }
    context.err(`Error: ${(error as Error).message}`);
    return 1;
  }
}

/** The command to explain, or undefined for the list. Options next to it do not matter. */
function helpTopic(first: string, args: readonly string[]): string | undefined {
  const isHelp = first === 'help' || asksForHelp([first]);
  if (first === 'help' && args[0] !== undefined && asksForHelp([args[0]])) return 'help';
  const word = isHelp ? args[0] : commandName(first);
  return word?.startsWith('-') ? undefined : word;
}

function commandName(first: string): string {
  return first === '--version' ? 'version' : first;
}

function find<T extends Description>(commands: readonly T[], name: string): T {
  const found = commands.find(command => command.name === name);
  if (found === undefined) throw new UsageError(`Unknown command "${name}"`);
  return found;
}
