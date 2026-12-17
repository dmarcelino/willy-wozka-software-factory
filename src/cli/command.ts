import { parseArgs } from 'node:util';
import type { Manifest } from '../manifest.ts';

export interface CliContext {
  /** The manifest of this program, or undefined when it runs from source. */
  manifest: Manifest | undefined;
  env: Record<string, string | undefined>;
  /** Prints to standard output: results only, see the spec `command-line`. */
  out: (line: string) => void;
  /** Prints to standard error: warnings and errors. */
  err: (line: string) => void;
}

export interface Argument {
  name: string;
  help: string;
  optional?: boolean;
}

/** `value` names what a string option takes, as shown in the help. */
export type Option = { type: 'boolean'; help: string } | { type: 'string'; value: string; help: string; /** It can be given more than once. */ multiple?: true };

type Options = Record<string, Option>;
type Value<T extends Option> = T['type'] extends 'boolean' ? boolean : T extends { multiple: true } ? string[] : string;
type Values<T extends Options> = { [K in keyof T]?: Value<T[K]> };

export interface Description {
  name: string;
  /** One line, for the list of commands. */
  summary: string;
  /** More text for the command's own help. */
  details?: string;
  arguments?: readonly Argument[];
  /** `--help` and `-h` are added to every command. */
  options?: Options;
  /** Only the factory itself uses it, so it is not in the list of commands. */
  internal?: boolean;
}

interface Definition<T extends Options> extends Description {
  options?: T;
  /** Returns the exit code: 0 for success, 1 for a failure. */
  run(input: { values: Values<T>; args: string[]; context: CliContext }): Promise<number>;
}

export interface Command extends Description {
  run(argv: readonly string[], context: CliContext): Promise<number>;
}

/** The command was written wrongly. `command` is the one whose help explains it, if known. */
export class UsageError extends Error {
  constructor(
    message: string,
    readonly command?: string
  ) {
    super(message);
  }
}

/** Declares a command. Parsing and help both come from the declaration. */
export function command<const T extends Options>(definition: Definition<T>): Command {
  return {
    ...definition,
    async run(argv, context) {
      const { values, args } = parse(definition, argv);
      return await definition.run({ values: values as Values<T>, args, context });
    },
  };
}

function parse({ name, arguments: expected = [], options = {} }: Description, argv: readonly string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options, strict: true, allowPositionals: expected.length > 0 });
  } catch (error) {
    throw new UsageError((error as Error).message, name);
  }
  const args = parsed.positionals;
  const missing = expected.find((argument, index) => !argument.optional && args[index] === undefined);
  if (missing !== undefined) throw new UsageError(`Missing argument <${missing.name}>`, name);
  if (args.length > expected.length) throw new UsageError(`Unexpected argument '${args[expected.length]}'`, name);
  return { values: parsed.values, args };
}

/** Whether the arguments ask for help. Looked at before anything is parsed, so that a mistake next to it does not matter. */
export function asksForHelp(argv: readonly string[]): boolean {
  const end = argv.indexOf('--');
  return argv.slice(0, end === -1 ? undefined : end).some(arg => arg === '--help' || arg === '-h');
}

/** The help of one command. */
export function helpOf({ name, summary, details, arguments: expected = [], options = {}, internal }: Description): string {
  const usage = ['wozka', name, ...expected.map(({ name, optional }) => (optional ? `[${name}]` : `<${name}>`)), '[options]'];
  const parts = [summary];
  if (internal) parts.push('Internal: only the factory itself uses this command.');
  if (details !== undefined) parts.push(details);
  parts.push(`Usage: ${usage.join(' ')}`);
  if (expected.length > 0) parts.push(`Arguments:\n${columns(expected.map(({ name, help }) => [name, help]))}`);
  const rows = Object.entries(options).map(([name, option]): [string, string] => [
    option.type === 'string' ? `--${name} <${option.value}>` : `--${name}`,
    option.help,
  ]);
  parts.push(`Options:\n${columns([...rows, ['-h, --help', 'Show this help']])}`);
  return parts.join('\n\n');
}

/** The list of commands. */
export function listOf(commands: readonly Description[]): string {
  const rows = commands.filter(({ internal }) => !internal).map(({ name, summary }): [string, string] => [name, summary]);
  return `Usage: wozka <command>\n\nCommands:\n${columns(rows)}\n\nMore about one command: wozka help <command>`;
}

function columns(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}   ${right}`).join('\n');
}
