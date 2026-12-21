import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import type { Flow } from '../exec.ts';
import { BusyError } from '../lock.ts';
import { changeSandbox, findSandbox } from '../state/sandboxes.ts';
import { recordUsage } from '../state/usage.ts';
import { claudeArguments, claudeEnvironment, continued, isTalk, Lines, Talk, usageIn } from './claude-talk.ts';
import { findPlace, type OpenSandbox, type Place, type SandboxOptions, useSandbox } from './ticket-sandbox.ts';
import { BOX_HOME } from './toolchain.ts';

/** By its full path: an agent can put another `claude` in front of it in the `PATH`. */
export const CLAUDE = `${BOX_HOME}/.local/bin/claude`;

/** The exit code of a program that was asked to end. */
const ENDED = 143;

export interface StepOptions extends SandboxOptions {
  args: readonly string[];
  /** The folder Archon started Claude Code in. */
  cwd: string;
  /** The environment Archon started it with. */
  env: Readonly<Record<string, string | undefined>>;
  input: AsyncIterable<Uint8Array>;
  /** Hands output to Archon. Throws when nobody takes it any more. */
  output: (data: string | Uint8Array) => Promise<void>;
  /** For the developer, beside the output. */
  error: (text: string | Uint8Array) => void;
  /** Aborted when Archon wants the program to end, or is gone. */
  stop: AbortSignal;
  /** How long Claude Code gets to write down its conversation. */
  lastWordsMs?: number;
  /** How long a question about plugins waits for another step. Archon gives up after a minute. */
  patienceMs?: number;
}

/**
 * Runs Claude Code in the sandbox of the ticket whose folder it was started in, and returns its exit code. When
 * this returns, nothing in the sandbox runs and the `.git` file is as the factory wrote it. Throws when there is
 * no such ticket, or when that check found something. Never runs Claude Code on this machine.
 */
export async function runAgentStep(options: StepOptions): Promise<number> {
  const folder = realpathSync(options.cwd);
  const place = findPlace(options, folder);
  if (place === undefined) {
    throw new Error(`Claude Code was started in ${folder}. That is not the worktree of an open ticket and not the copy for a triage, so it was not run.`);
  }
  const args = claudeArguments(options.args, folder);
  if (args[0] === 'plugin' && args[1] === 'list') return await listPlugins(options, place, args);

  const ending = new AbortController();
  const stop = AbortSignal.any([options.stop, ending.signal]);
  let running: { flow: Flow; talk: Talk | undefined } | undefined;
  let before: unknown;
  let code: number;
  try {
    code = await useSandbox(
      { ...options, signal: stop },
      place,
      async box => {
        before = await spentBefore(options, box, args);
        running = start(options, box, args, () => ending.abort());
        return await untilEnd(running, stop, options.lastWordsMs ?? 10_000);
      },
      { say: line => options.error(`${line}\n`) }
    );
  } finally {
    // Its sandbox is stopped by now. Only what it said last can still be on its way.
    await Promise.race([running?.flow.ended.catch(() => {}), Bun.sleep(5_000)]);
    running?.flow.signal('SIGKILL');
    if (running?.talk?.result !== undefined) record(options, place, running.talk.result, before);
  }
  // Only now: the sandbox is stopped, and its check found nothing.
  if (running?.talk?.idle !== undefined) await options.output(`${running.talk.idle}\n`).catch(() => {});
  return code;
}

/** Starts Claude Code, and passes on what goes in and out. `end` is called when its work is done, or nobody reads the output any more. */
function start({ driver, env, input, output, error }: StepOptions, box: OpenSandbox, args: string[], end: () => void): { flow: Flow; talk: Talk | undefined } {
  const talk = isTalk(args) ? new Talk() : undefined;
  const send = (data: string | Uint8Array) => output(data).catch(end);
  const lines = new Lines(async line => {
    const on = talk!.fromSandbox(line);
    if (on !== undefined) await send(`${on}\n`);
    else if (!line.trimStart().startsWith('{')) error(`${line}\n`);
    if (talk!.finished) end();
  });
  const claude = driver.flow(box.name, [CLAUDE, ...args], {
    env: { ...claudeEnvironment(env), ...box.env },
    folder: box.folder,
    onOutput: async chunk => {
      if (talk === undefined) return await send(chunk);
      await lines.push(chunk).catch((problem: Error) => {
        error(`${problem.message}\n`);
        end();
      });
    },
    onError: error,
  });
  const questions = new Lines(async line => {
    const { on, back } = talk!.fromArchon(line);
    if (back !== undefined) await send(`${back}\n`);
    if (on !== undefined) await claude.write(`${on}\n`);
  }, Infinity);
  void (async () => {
    for await (const chunk of input) await (talk === undefined ? claude.write(chunk) : questions.push(chunk));
    if (talk !== undefined) await questions.end();
    claude.end();
  })().catch(end);
  return { flow: claude, talk };
}

/** Waits for Claude Code. When it has to stop, it gets a moment, but only if it is not in the middle of something. */
async function untilEnd({ flow, talk }: { flow: Flow; talk: Talk | undefined }, stop: AbortSignal, lastWordsMs: number): Promise<number> {
  const stopped = new Promise<'stopped'>(resolve => {
    if (stop.aborted) resolve('stopped');
    stop.addEventListener('abort', () => resolve('stopped'), { once: true });
  });
  const first = await Promise.race([flow.ended, stopped]);
  if (first !== 'stopped') return first ?? ENDED;
  if (talk === undefined || talk.busy) return ENDED;
  // It writes its conversation down when its input has ended, and a later step may continue that.
  flow.end();
  const last = await Promise.race([flow.ended, Bun.sleep(lastWordsMs).then(() => 'late' as const)]);
  return last === 'late' ? ENDED : (last ?? ENDED);
}

/** What a continued conversation had used before this step. */
async function spentBefore({ driver }: StepOptions, { name }: OpenSandbox, args: readonly string[]): Promise<unknown> {
  const id = continued(args);
  if (id === undefined) return undefined;
  const script = 'find "$HOME/.claude/projects" -type f -name "$1.jsonl" -exec grep -h \'"type":"cost-state"\' {} + | tail -n 1';
  const { stdout } = await driver.exec(name, ['sh', '-c', script, 'sh', id], { folder: BOX_HOME });
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

function record({ store, error }: StepOptions, { ticket }: Place, result: Record<string, unknown>, before: unknown): void {
  // Under its own name, because a conversation can be continued more than once.
  const measurement = `${String(result.session_id).slice(0, 64)} ${randomUUID()}`;
  try {
    for (const usage of usageIn(result, before)) recordUsage(store, ticket, measurement, usage);
  } catch (problem) {
    error(`The tokens of this step were not recorded: ${(problem as Error).message}\n`);
  }
}

/**
 * Archon asks for the plugins before each step, with a limit of one minute. While another step of the
 * ticket has the sandbox, the last answer from it has to do.
 */
async function listPlugins(options: StepOptions, place: Place, args: string[]): Promise<number> {
  const { driver, store, output, error, env, stop, patienceMs = 20_000 } = options;
  const ask = (waitMs?: number) =>
    useSandbox({ ...options, signal: stop }, place, box => driver.exec(box.name, [CLAUDE, ...args], { env: claudeEnvironment(env), folder: box.folder, signal: stop }), { waitMs });
  const said = await ask(patienceMs).catch((problem: Error) => {
    const known = findSandbox(store, place.ticket, place.kind)?.plugins;
    if (!(problem instanceof BusyError)) throw problem;
    return known ? { code: 0, stdout: known, stderr: '', timedOut: false } : ask();
  });
  if (said.code === 0) changeSandbox(store, place.ticket, place.kind, { plugins: said.stdout });
  error(said.stderr);
  await output(said.stdout).catch(() => {});
  return said.code ?? ENDED;
}
