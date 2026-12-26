import { spawn } from 'node:child_process';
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

/**
 * Runs a program with its arguments as a list, never through a shell. Past the time limit the
 * program and everything in its process group are ended. Throws only when the program cannot be started.
 */
export function exec(program: string, args: readonly string[], options: ExecOptions): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    const finish = (code: number | null) => {
      stopWaiting();
      resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), timedOut });
    };
    const signalGroup = (name: NodeJS.Signals) => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, name);
      } catch {
        // It ended between the time limit and the signal.
      }
    };
    const kill = () => {
      signalGroup('SIGKILL');
      // Do not wait for pipes that something outside the group may still hold open.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    let grace: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      if (timedOut) return;
      timedOut = true;
      if (options.graceMs === undefined) return kill();
      signalGroup('SIGTERM');
      grace = setTimeout(kill, options.graceMs);
    };
    const timer = setTimeout(end, options.timeoutMs);
    options.signal?.addEventListener('abort', end, { once: true });
    const stopWaiting = () => {
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal?.removeEventListener('abort', end);
    };
    if (options.signal?.aborted) end();
    child.once('error', error => {
      stopWaiting();
      reject(error);
    });
    child.once('close', finish);
  });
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
  const child = spawn(program, [...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  // The program may end before it has read everything.
  child.stdin.on('error', () => {});
  const drain = async (from: AsyncIterable<Buffer>, to: (chunk: Buffer) => void | Promise<void>) => {
    for await (const chunk of from) await to(chunk);
  };
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => resolve(code));
  });
  const ended = Promise.all([exited, drain(child.stdout, onOutput), drain(child.stderr, onError)]).then(([code]) => code);
  return {
    write: input =>
      new Promise(resolve => {
        if (child.stdin.destroyed || child.stdin.write(input)) return resolve();
        const done = () => {
          child.stdin.off('drain', done).off('close', done);
          resolve();
        };
        child.stdin.on('drain', done).on('close', done);
      }),
    end: () => void child.stdin.end(),
    signal: name => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, name);
      } catch {
        // It has ended already.
      }
    },
    ended,
    pid: child.pid,
  };
}

/** Runs a program in the user's terminal and returns its exit code. Null when a signal ended it. */
export function inTerminal(program: string, args: readonly string[], { cwd, env }: Pick<FlowOptions, 'cwd' | 'env'>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args], { cwd, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => resolve(code));
  });
}
