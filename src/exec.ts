import { spawn } from 'node:child_process';
import { delimiter, isAbsolute } from 'node:path';

/** The PATH of every program the factory starts for itself. */
export const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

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
