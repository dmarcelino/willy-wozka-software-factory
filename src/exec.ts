import { delimiter, isAbsolute } from 'node:path';

/** The PATH of every program the factory starts for itself. */
export const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/**
 * For a program of the factory that is only asked for its version. It looks for sbx on its PATH, and on Linux sbx is on
 * the system's: asked for its version, it would start its service with the HOME of the call.
 */
export const NO_PATH = '';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd: string;
  /** The complete environment. Nothing is inherited. */
  env: Record<string, string>;
  timeoutMs: number;
  /** Ends the program early, reported as `timedOut`. */
  signal?: AbortSignal | undefined;
  /** Asks the program to end first, and kills it only when it has not after this many milliseconds. */
  graceMs?: number;
}

/** The full path of a program on the user's PATH. A relative entry could name a folder an agent writes to, so it does not count. */
export function findProgram(name: string, path = ''): string | undefined {
  const absolute = path.split(delimiter).filter(isAbsolute).join(delimiter);
  return Bun.which(name, { PATH: absolute }) ?? undefined;
}

/** How long to wait for the end of a program that was killed. The system reports it within milliseconds, if it does. */
const KILLED_MS = 2_000;

/**
 * Starts a program that leads its own process group. With `Bun.spawn`, and not with `node:child_process`: on macOS, Bun can
 * emit the 'exit' and 'close' of that one before anybody can listen (https://github.com/oven-sh/bun/issues/45483), and
 * whoever waits for them waits forever. `exited` is a promise, which also tells who asks later.
 */
function start<In extends 'ignore' | 'pipe'>(program: string, args: readonly string[], { cwd, env }: Pick<ExecOptions, 'cwd' | 'env'>, stdin: In) {
  const child = Bun.spawn([program, ...args], { cwd, env, stdin, stdout: 'pipe', stderr: 'pipe', detached: true });
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-child.pid, name);
    } catch {
      // It has ended already.
    }
  };
  return { child, signal, exited: child.exited.then(() => codeOf(child)) };
}

/** Null when a signal ended it. `exited` itself gives a number then too. */
const codeOf = ({ exitCode, signalCode }: Pick<Bun.Subprocess, 'exitCode' | 'signalCode'>) => (signalCode === null ? exitCode : null);

/** Gives the output to `to` as it comes, and waits for that. `stop` lets go of a pipe that something else may still hold open. */
function drain(from: ReadableStream<Uint8Array>, to: (chunk: Buffer) => void | Promise<void>) {
  const reader = from.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  const all = async () => {
    try {
      for (let next = await reader.read(); !next.done; next = await reader.read()) {
        const { buffer, byteOffset, byteLength } = next.value;
        await to(Buffer.from(buffer, byteOffset, byteLength));
      }
    } finally {
      stop();
    }
  };
  return { done: all(), stop };
}

/**
 * Runs a program with its arguments as a list, never through a shell. Past the time limit the
 * program and everything in its process group are ended, and the result comes also when the system does not say that they
 * have. Throws only when the program cannot be started.
 */
export async function exec(program: string, args: readonly string[], options: ExecOptions): Promise<ExecResult> {
  const { child, signal, exited } = start(program, args, options, 'ignore');
  const [out, err]: [Buffer[], Buffer[]] = [[], []];
  const outputs = [drain(child.stdout, chunk => void out.push(chunk)), drain(child.stderr, chunk => void err.push(chunk))];
  const lost = Promise.withResolvers<null>();
  const timers: ReturnType<typeof setTimeout>[] = [];
  let timedOut = false;
  const kill = () => {
    signal('SIGKILL');
    // Do not wait for pipes that something outside the group may still hold open.
    for (const { stop } of outputs) stop();
    timers.push(setTimeout(() => lost.resolve(null), KILLED_MS));
  };
  const end = () => {
    if (timedOut) return;
    timedOut = true;
    if (options.graceMs === undefined) return kill();
    signal('SIGTERM');
    timers.push(setTimeout(kill, options.graceMs));
  };
  timers.push(setTimeout(end, options.timeoutMs));
  options.signal?.addEventListener('abort', end, { once: true });
  if (options.signal?.aborted) end();
  try {
    const ended = Promise.all([exited, ...outputs.map(({ done }) => done)]).then(([code]) => code as number | null);
    const code = await Promise.race([ended, lost.promise]);
    return { code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), timedOut };
  } finally {
    for (const timer of timers) clearTimeout(timer);
    options.signal?.removeEventListener('abort', end);
  }
}

export interface FlowOptions {
  cwd: string;
  /** The complete environment. Nothing is inherited. */
  env: Record<string, string>;
  /** Gets the output as it comes. The program waits while a returned promise is not done. */
  onOutput: (chunk: Buffer) => void | Promise<void>;
  onError?: (chunk: Buffer) => void | Promise<void>;
}

/** A program that still runs. */
export interface Flow {
  /** Gives the program input, and waits until it took most of it. Does nothing when it no longer reads. */
  write(input: string | Uint8Array): Promise<void>;
  /** Ends its input. */
  end(): void;
  /** Sends a signal to the program and everything in its process group. */
  signal(name: NodeJS.Signals): void;
  /** Its exit code, once it has ended and all output was handled. Null when a signal ended it. */
  ended: Promise<number | null>;
  /** Its process id, which is also the id of its process group. */
  pid: number | undefined;
}

/** Starts a program with its arguments as a list, and lets its input and output flow while it runs. There is no time limit. */
export function flow(program: string, args: readonly string[], { cwd, env, onOutput, onError = () => {} }: FlowOptions): Flow {
  let started: ReturnType<typeof start<'pipe'>>;
  try {
    started = start(program, args, { cwd, env }, 'pipe');
  } catch (error) {
    return { write: async () => {}, end: () => {}, signal: () => {}, ended: Promise.reject(error), pid: undefined };
  }
  const { child, signal, exited } = started;
  const ended = Promise.all([exited, drain(child.stdout, onOutput).done, drain(child.stderr, onError).done]).then(([code]) => code);
  return {
    write: async input => {
      // The program may end before it has read everything.
      try {
        child.stdin.write(input);
        await Promise.race([child.stdin.flush(), exited]);
      } catch {}
    },
    end: () => void Promise.try(() => child.stdin.end()).catch(() => {}),
    signal,
    ended,
    pid: child.pid,
  };
}

/** Runs a program in the user's terminal and returns its exit code. Null when a signal ended it. */
export async function inTerminal(program: string, args: readonly string[], { cwd, env }: Pick<FlowOptions, 'cwd' | 'env'>): Promise<number | null> {
  const child = Bun.spawn([program, ...args], { cwd, env, stdio: ['inherit', 'inherit', 'inherit'] });
  await child.exited;
  return codeOf(child);
}
