import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { type Budget, DEFAULT_BUDGET, readRunSettings } from '../config/machine.ts';
import type { Flow } from '../exec.ts';
import { BusyError } from '../lock.ts';
import { DAY_MS, isReadWithin, knownOf, limitReached, type PlanLimit, recordPlan } from '../state/plan.ts';
import { activeRun, setWait } from '../state/runs.ts';
import { changeSandbox, findSandbox } from '../state/sandboxes.ts';
import { hasUsage, recordUsage } from '../state/usage.ts';
import { claudeArguments, claudeEnvironment, continued, isTalk, Lines, type MetLimit, Talk, usageIn } from './claude-talk.ts';
import type { FlowHandlers, RunOptions, SandboxDriver } from './driver.ts';
import { askPlanUse } from './plan-usage.ts';
import { findPlace, type OpenSandbox, type Place, type SandboxOptions, useSandbox } from './ticket-sandbox.ts';
import { BOX_HOME, CLAUDE } from './toolchain.ts';

/** The exit code of a program that was asked to end. */
export const ENDED = 143;
/** How long the figures of the plan count as read a moment ago, for every step on this machine. */
const ASK_AGAIN_MS = 5 * 60_000;
/** How long a run waits when no limit of the plan was named. Claude Code has tried again by itself before that. */
const THROTTLED_MS = 15 * 60_000;
/** The longest wait of a single run, for a limit that is not the whole plan's. */
const LONGEST_MS = 7 * DAY_MS;
/** Claude Code's names for the limits of the whole plan. */
const OF_PLAN: Readonly<Record<string, PlanLimit>> = { five_hour: 'five_hour', seven_day: 'weekly' };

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
  /** How long a step that met a limit waits for the engine to end it. */
  endMs?: number;
}

/**
 * Runs Claude Code in the sandbox of the ticket whose folder it was started in, and returns its exit code. When
 * this returns, nothing in the sandbox runs and the `.git` file is as the factory wrote it. Throws when there is
 * no such ticket, or when that check found something. Never runs Claude Code on this machine.
 *
 * A step of a run that meets a limit of the Claude plan, or that the budget stops before it uses a model, records until
 * when its run waits, tells Archon nothing of it, and waits for the engine to end the run: docs/usage.md.
 */
export async function runAgentStep(options: StepOptions): Promise<number> {
  const folder = realpathSync(options.cwd);
  const place = findPlace(options, folder);
  if (place === undefined) {
    throw new Error(`Claude Code was started in ${folder}. That is not the worktree of an open ticket and not the copy for a triage, so it was not run.`);
  }
  const args = claudeArguments(options.args, folder);
  if (args[0] === 'plugin' && args[1] === 'list') return await listPlugins(options, place, args);

  // Of a run only: the smoke test and a shell have none, and nothing would continue them.
  const run = isTalk(args) ? activeRun(options.store, place.ticket) : undefined;
  // Archon tries a step again, or starts one beside it, before the engine ended the run.
  if (run !== undefined && run.waitsUntil !== null) return await untilEnded(options);

  const ending = new AbortController();
  const stop = AbortSignal.any([options.stop, ending.signal]);
  let running: { flow: InBox; talk: Talk | undefined } | undefined;
  let before: unknown;
  let code: number;
  let wait: string | undefined;
  try {
    code = await useSandbox(
      { ...options, signal: stop },
      place,
      async box => {
        // Another step of the run can have met a limit while this one waited for the sandbox.
        wait = run === undefined ? undefined : (activeRun(options.store, place.ticket)?.waitsUntil ?? (await heldBefore(options, box, run.id, stop)));
        if (wait !== undefined) return ENDED;
        before = await spentBefore(options, box, args);
        running = start(options, box, args, run !== undefined, () => ending.abort());
        const ended = await untilEnd(running, stop, options.lastWordsMs ?? 10_000);
        if (stop.aborted) await running.flow.hangUp();
        return ended;
      },
      { say: line => options.error(`${line}\n`) }
    );
  } finally {
    // Its sandbox is stopped by now. Only what it said last can still be on its way.
    await Promise.race([running?.flow.ended.catch(() => {}), Bun.sleep(5_000)]);
    running?.flow.signal('SIGKILL');
    if (running?.talk?.result !== undefined) record(options, place, running.talk.result, before, run?.id);
    // For every ticket, also when the check found something and this run fails.
    if (run !== undefined && running?.talk?.limit !== undefined) wait = waitFor(options, running.talk.limit);
  }
  // Only now: the sandbox is stopped, and its check found nothing.
  if (run !== undefined && wait !== undefined) {
    setWait(options.store, run.id, wait);
    return await untilEnded(options);
  }
  for (const line of running?.talk?.rest() ?? []) await options.output(`${line}\n`).catch(() => {});
  if (running?.talk?.idle !== undefined) await options.output(`${running.talk.idle}\n`).catch(() => {});
  return code;
}

/** The program of a step in its sandbox, which a call of sbx started. */
export interface InBox extends Flow {
  /**
   * Ends a call that nothing came from yet. For a step that has to stop: its sandbox is stopped next, and a call that is
   * still on its way would start it again afterwards, with the agent and without a check. One that something came from
   * has done that already, and can still pass on what the program said last.
   */
  hangUp(): Promise<void>;
}

/** Starts the agent of a step. The only way to, so that each one can be hung up. */
export function startIn(driver: SandboxDriver, name: string, command: readonly string[], options: RunOptions & FlowHandlers): InBox {
  let heard = false;
  const flow = driver.flow(name, command, {
    ...options,
    onOutput: chunk => {
      heard = true;
      return options.onOutput(chunk);
    },
  });
  return {
    ...flow,
    hangUp: async () => {
      if (heard) return;
      flow.signal('SIGKILL');
      await Promise.race([flow.ended.catch(() => {}), Bun.sleep(5_000)]);
    },
  };
}

/** Says nothing more to Archon, and waits until the engine ended the run. When nobody does, the step fails. */
export async function untilEnded({ stop, endMs = 60_000 }: StepOptions): Promise<number> {
  const deadline = Date.now() + endMs;
  while (!stop.aborted && Date.now() < deadline) await Bun.sleep(100);
  return stop.aborted ? ENDED : 1;
}

/**
 * Asks how much of the plan is used, unless that was read a moment ago, and returns until when the run has to wait: at the
 * first step of a run from the share of the budget on, at a later one only when a limit is used up. Without figures the
 * step goes on.
 */
async function heldBefore(options: StepOptions, { name }: OpenSandbox, run: number, signal: AbortSignal): Promise<string | undefined> {
  const { store, driver, env } = options;
  if (!isReadWithin(store, ASK_AGAIN_MS)) recordPlan(store, (await askPlanUse({ driver, env, signal }, name)) ?? {});
  const { fiveHour, weekly } = hasUsage(store, run) ? { fiveHour: 100, weekly: 100 } : budgetOf(options);
  const share = { five_hour: fiveHour, weekly };
  return knownOf(store).filter(limit => limit.used >= share[limit.name]).map(({ resetsAt }) => resetsAt).sort().at(-1);
}

/** As it is configured now. A mistake that came into the file while the run was at work does not end it. */
function budgetOf({ layout, error }: StepOptions): Budget {
  try {
    return readRunSettings(layout.config).budget;
  } catch (problem) {
    error(`The budget could not be read, so its defaults count for this step: ${(problem as Error).message}\n`);
    return DEFAULT_BUDGET;
  }
}

/** Until when a run waits that met this limit. One of the whole plan is recorded as used up, for the runs of every ticket. */
function waitFor({ store }: StepOptions, { type, resetsAt }: MetLimit): string {
  const now = Date.now();
  const limit = type !== undefined && Object.hasOwn(OF_PLAN, type) ? OF_PLAN[type] : undefined;
  const known = limit === undefined ? undefined : limitReached(store, limit, resetsAt, now);
  if (known !== undefined) return known;
  const reset = type === undefined || resetsAt === undefined ? NaN : Date.parse(resetsAt);
  return new Date(reset > now ? Math.min(reset, now + LONGEST_MS) : now + THROTTLED_MS).toISOString();
}

/** Starts Claude Code, and passes on what goes in and out. `end` is called when its work is done, it met a limit, or nobody reads the output any more. */
function start({ driver, env, input, output, error }: StepOptions, box: OpenSandbox, args: string[], stopsAtLimit: boolean, end: () => void): { flow: InBox; talk: Talk | undefined } {
  const talk = isTalk(args) ? new Talk(stopsAtLimit) : undefined;
  const send = (data: string | Uint8Array) => output(data).catch(end);
  const lines = new Lines(async line => {
    const on = talk!.fromSandbox(line);
    if (on !== undefined) await send(`${on}\n`);
    else if (!line.trimStart().startsWith('{')) error(`${line}\n`);
    if (talk!.finished || talk!.limit !== undefined) end();
  });
  const claude = startIn(driver, box.name, [CLAUDE, ...args], {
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

function record({ store, error }: StepOptions, { ticket }: Place, result: Record<string, unknown>, before: unknown, run: number | undefined): void {
  // Under its own name, because a conversation can be continued more than once.
  const measurement = `${String(result.session_id).slice(0, 64)} ${randomUUID()}`;
  try {
    for (const usage of usageIn(result, before)) recordUsage(store, ticket, measurement, usage, run);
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
