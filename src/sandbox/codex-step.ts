import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import pins from '../../pins.json';
import type { CodexSignIn } from '../agents.ts';
import { readCodex } from '../config/machine.ts';
import type { Flow } from '../exec.ts';
import { activeRun } from '../state/runs.ts';
import { recordUsage } from '../state/usage.ts';
import { ENDED, type InBox, startIn, type StepOptions, untilEnded } from './agent-step.ts';
import { Lines } from './claude-talk.ts';
import { codexArguments, CodexTalk, HELLO, NOT_STARTED, PLACEHOLDER, withoutKeys } from './codex-talk.ts';
import type { SandboxDriver } from './driver.ts';
import { findPlace, type OpenSandbox, type Place, useSandbox } from './ticket-sandbox.ts';
import { BOX_HOME, CODEX } from './toolchain.ts';

/**
 * Stands in for Codex on this machine: `src/cli/agent-step.ts` starts it for Archon. Answers what Archon asks before it
 * names a folder, then runs Codex in the sandbox of the ticket with that folder, and returns its exit code. When this
 * returns, nothing in the sandbox runs and the `.git` file is as the factory wrote it. Never runs Codex on this machine.
 */
export async function runCodexStep(options: StepOptions): Promise<number> {
  const { args, input, output, error } = options;
  if (args.length === 1 && args[0] === '--version') {
    await output(`codex-cli ${pins.codex.version}\n`);
    return 0;
  }
  if (args.length !== 1 || args[0] !== 'app-server') throw new Error(`Codex was started with arguments that the factory does not know, so it was not run: ${args.join(' ').slice(0, 300)}`);

  const talk = new CodexTalk();
  const ending = new AbortController();
  const stop = AbortSignal.any([options.stop, ending.signal]);
  const end = () => ending.abort();
  const send = (line: string) => output(`${line}\n`).catch(end);
  let inBox: Flow | undefined;
  /** The same, once it has got everything that came before. */
  let codex: Flow | undefined;
  let problem: Error | undefined;
  let inputEnded = false;
  // What Archon says while the sandbox is opened.
  const waiting: string[] = [];
  let named = () => {};
  const folderNamed = new Promise<void>(resolve => void (named = resolve));
  options.stop.addEventListener('abort', named, { once: true });
  const questions = new Lines(async line => {
    const { on, back } = talk.fromArchon(line);
    if (back !== undefined) await send(back);
    if (on !== undefined) codex === undefined ? waiting.push(on) : await codex.write(`${on}\n`);
    if (talk.folder !== undefined) named();
  }, Infinity);
  const reading = (async () => {
    for await (const chunk of input) await questions.push(chunk);
    await questions.end();
  })().catch((its: Error) => {
    problem = its;
    end();
  }).finally(() => {
    inputEnded = true;
    named();
    codex?.end();
  });

  await folderNamed;
  if (talk.folder === undefined) {
    if (options.stop.aborted) return ENDED;
    await reading;
    if (problem !== undefined) throw problem;
    // Archon only asked whether somebody is signed in.
    return 0;
  }
  const { place, signIn } = placeFor(options, talk.folder);
  talk.signIn = signIn;
  const run = activeRun(options.store, place.ticket);
  // A step of Claude Code beside it met a limit, and the engine ends the run.
  if (run !== undefined && run.waitsUntil !== null) return await untilEnded(options);

  let code: number;
  try {
    code = await useSandbox(
      { ...options, signal: stop },
      place,
      async box => {
        const started = (inBox = await start(options, box, signIn, talk, send, end));
        // Codex wants the greeting first. What Archon says while this is written waits behind it.
        waiting.unshift(...HELLO);
        const greet = async () => {
          while (waiting.length > 0) await started.write(`${waiting.shift()}\n`);
          codex = started;
          if (inputEnded) codex.end();
        };
        // Not awaited: a program in its place may never read, and a cancel has to end the step all the same.
        void greet().catch(end);
        const ended = await untilEnd(started, reading, talk, stop, options.lastWordsMs ?? 10_000);
        if (stop.aborted) await started.hangUp();
        return ended;
      },
      { codex: signIn, say: line => error(`${line}\n`) }
    );
  } finally {
    // Its sandbox is stopped by now. Only what it said last can still be on its way.
    await Promise.race([inBox?.ended.catch(() => {}), Bun.sleep(5_000)]);
    inBox?.signal('SIGKILL');
    record(options, place, talk, run?.id);
  }
  if (problem !== undefined) throw problem;
  return code;
}

/** Everything that has to hold before a sandbox is opened. Reads the setting again, so that a change counts at the next step. */
function placeFor({ layout, store, env }: StepOptions, named: string): { place: Place; signIn: CodexSignIn } {
  const place = existsSync(named) ? findPlace({ layout, store }, realpathSync(named)) : undefined;
  if (place === undefined) throw new Error(`Codex was asked to work in ${named}. That is not the worktree of an open ticket, so it was not run.`);
  if (place.kind === 'triage') throw new Error('Triage runs on Claude Code only, so the step for Codex was not run.');
  const signIn = readCodex(layout.config);
  if (signIn === undefined) throw new Error(NOT_STARTED.off);
  // Set by the engine, in `src/archon.ts`. A sandbox can have Codex from an earlier run.
  if (!env.WOZKA_CODEX) throw new Error(NOT_STARTED.unnamed);
  return { place, signIn };
}

/**
 * Removes Codex' settings for the whole machine from a sandbox. `managed_config.toml` there wins over the arguments that
 * Codex is started with, so an agent with root could switch web search on for a later step. A new sandbox has none of them.
 */
export async function clearMachineSettings(driver: SandboxDriver, box: string): Promise<void> {
  const { code, stderr } = await driver.exec(box, ['sudo', '-n', 'rm', '-rf', '--', '/etc/codex'], { folder: BOX_HOME });
  if (code !== 0) throw new Error(`${NOT_STARTED.settings} ${stderr.slice(0, 300)}`);
}

async function start({ driver, error }: StepOptions, box: OpenSandbox, signIn: CodexSignIn, talk: CodexTalk, send: (line: string) => Promise<void>, end: () => void): Promise<InBox> {
  await clearMachineSettings(driver, box.name);
  if (signIn === 'api-key') {
    // Before each start: an agent can change it, and gains nothing by that. sbx puts the developer's key into every request.
    const script = 'mkdir -p "$HOME/.codex" && printf \'{"OPENAI_API_KEY":"%s"}\' "$1" > "$HOME/.codex/auth.json"';
    const { code, stderr } = await driver.exec(box.name, ['sh', '-c', script, 'sh', PLACEHOLDER], { folder: BOX_HOME });
    if (code !== 0) throw new Error(`The placeholder for the API key could not be written in the sandbox: ${stderr.slice(0, 300)}`);
  }
  let codex: InBox;
  const lines = new Lines(async line => {
    const { on, back } = talk.fromSandbox(line);
    if (on !== undefined) await send(on);
    // Not awaited: it may not read, and what it writes would wait too.
    else if (back !== undefined) void codex.write(`${back}\n`).catch(() => {});
    else if (!line.trimStart().startsWith('{')) error(`${withoutKeys(line)}\n`);
  }, undefined, 'Codex');
  // By line, so that a key is seen whole.
  const errors = new Lines(line => error(`${withoutKeys(line)}\n`), undefined, 'Codex');
  codex = startIn(driver, box.name, [CODEX, ...codexArguments(box.folder, signIn)], {
    env: box.env,
    folder: box.folder,
    onOutput: chunk =>
      lines.push(chunk).catch((problem: Error) => {
        error(`${problem.message}\n`);
        end();
      }),
    onError: chunk => errors.push(chunk).catch(end),
  });
  void codex.ended.then(() => errors.end()).catch(() => {});
  return codex;
}

/** Waits for Codex. Once Archon ended the input, it gets a moment to write its conversation down: a later step can continue it. */
async function untilEnd(codex: Flow, reading: Promise<void>, talk: CodexTalk, stop: AbortSignal, lastWordsMs: number): Promise<number> {
  const stopped = new Promise<'stopped'>(resolve => {
    if (stop.aborted) resolve('stopped');
    stop.addEventListener('abort', () => resolve('stopped'), { once: true });
  });
  const late = reading.then(() => Bun.sleep(lastWordsMs)).then(() => 'late' as const);
  const first = await Promise.race([codex.ended, stopped, late]);
  // The turn has ended and Archon has it. What did not end by itself ends with the sandbox.
  if (first === 'late') return talk.completed ? 0 : ENDED;
  return first === 'stopped' ? ENDED : (first ?? ENDED);
}

/** Also for a step that failed after it reported them. */
function record({ store, error }: StepOptions, { ticket }: Place, { usage }: CodexTalk, run: number | undefined): void {
  if (usage === undefined) return;
  try {
    recordUsage(store, ticket, `codex ${randomUUID()}`, usage, run);
  } catch (problem) {
    error(`The tokens of this step were not recorded: ${(problem as Error).message}\n`);
  }
}
