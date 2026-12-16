import { spawn } from 'node:child_process';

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
}

/**
 * Runs a program with its arguments as a list, never through a shell. Past the time limit the
 * program and everything in its process group are killed. Throws only when the program cannot be started.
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
    const kill = () => {
      timedOut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // It ended between the time limit and the kill.
      }
      // Do not wait for pipes that something outside the group may still hold open.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(kill, options.timeoutMs);
    options.signal?.addEventListener('abort', kill, { once: true });
    const stopWaiting = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', kill);
    };
    if (options.signal?.aborted) kill();
    child.once('error', error => {
      stopWaiting();
      reject(error);
    });
    child.once('close', finish);
  });
}
