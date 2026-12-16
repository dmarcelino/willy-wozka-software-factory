import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { shorten } from './archon.ts';
import { exec, type ExecResult } from './exec.ts';
import { SYSTEM_PATH } from './layout.ts';

/** Runs the user's sbx with their settings and sign-in. `program` is its full path. */
export function runSbx(program: string, args: readonly string[], timeoutMs = 30_000, signal?: AbortSignal): Promise<ExecResult> {
  return exec(program, args, { cwd: '/', env: { PATH: SYSTEM_PATH, HOME: process.env.HOME ?? '/' }, timeoutMs, signal });
}

/** Why no sandbox can be made right now, or undefined when sbx is ready. Starts and changes nothing. */
export async function sbxProblem(program: string | undefined): Promise<string | undefined> {
  if (program === undefined) return 'sbx was not found.';
  let checks: Record<string, unknown>[];
  try {
    const { stdout } = await runSbx(program, ['diagnose', '--json', '--no-input']);
    checks = (JSON.parse(stdout) as { checks: Record<string, unknown>[] }).checks;
    for (const id of ['daemon', 'authentication']) {
      const check = checks.find(check => check.id === id);
      if (check?.status !== 'pass') {
        const said = check === undefined ? `it says nothing about "${id}"` : `${String(check.name)}: ${String(check.message)}`;
        return `sbx is not ready. ${said}.${check?.hint ? ` ${String(check.hint)}` : ''}`;
      }
    }
    return undefined;
  } catch {
    return 'sbx did not say in a known form whether it is ready.';
  }
}

/** A name no sandbox of the user has. Only sandboxes with such a name are ever removed. */
export function checkSandboxName(): string {
  return `wozka-check-${randomBytes(6).toString('hex')}`;
}

export function isCheckSandboxName(name: unknown): name is string {
  return typeof name === 'string' && /^wozka-check-[0-9a-f]+$/.test(name);
}

/**
 * Removes a sandbox that an interrupted smoke test may have left. Returns what to tell the user when
 * that is not certain to have worked. Does not start sbx.
 */
export async function removeLeftSandbox(program: string | undefined, name: string): Promise<string | undefined> {
  const problem = await sbxProblem(program);
  if (program === undefined || problem !== undefined) {
    return `The sandbox ${name} of an interrupted test may still exist. ${problem} Remove it with: sbx rm --force ${name}`;
  }
  return removeSandbox(program, name).then(() => undefined, (error: Error) => error.message);
}

/** Not being there any more is fine. */
async function removeSandbox(program: string, name: string): Promise<void> {
  const result = await runSbx(program, ['rm', '--force', name]);
  if (result.code === 0 || (await isGone(program, name))) return;
  const said = shorten(result.stderr, 500);
  throw new Error(`The sandbox ${name} could not be removed. Remove it with: sbx rm --force ${name}\n${said}`);
}

async function isGone(program: string, name: string): Promise<boolean> {
  try {
    const { stdout } = await runSbx(program, ['ls', '--json']);
    return !(JSON.parse(stdout) as { name: string }[]).some(sandbox => sandbox.name === name);
  } catch {
    return false;
  }
}

/**
 * A plain sandbox for checks and tests, made in the user's own sbx. It is not how sandboxes for
 * tickets are made. Whoever makes one has to remove it.
 */
export class CheckSandbox {
  private constructor(
    private readonly program: string,
    readonly name: string,
    /** The only folder of the host the sandbox gets, at the same path inside. */
    readonly folder: string
  ) {}

  /** Throws when sbx cannot make it. The error names the sandbox when it could still exist. */
  static async make(program: string, folder: string, name = checkSandboxName(), timeoutMs = 120_000): Promise<CheckSandbox> {
    mkdirSync(folder, { recursive: true });
    const sandbox = new CheckSandbox(program, name, realpathSync(folder));
    const options = ['--name', sandbox.name, '--skills', 'off', '--no-input', '--no-progress'];
    const result = await runSbx(program, ['create', 'shell', sandbox.folder, ...options], timeoutMs);
    if (result.code === 0) return sandbox;
    // Only the client was stopped. Whether the service can still finish is not known.
    const reason = result.timedOut
      ? `It took longer than ${timeoutMs / 1000} seconds. If ${name} shows up in \`sbx ls\` later, remove it with: sbx rm --force ${name}`
      : shorten(result.stderr || result.stdout, 1000);
    const left = await sandbox.remove().then(() => '', (error: Error) => ` ${error.message}`);
    throw new Error(`sbx could not make a sandbox. ${reason}${left}`);
  }

  exec(command: readonly string[], timeoutMs = 30_000, signal?: AbortSignal): Promise<ExecResult> {
    return runSbx(this.program, ['exec', this.name, ...command], timeoutMs, signal);
  }

  /** Removes it, whatever runs in it. Not being there any more is fine. */
  remove(): Promise<void> {
    return removeSandbox(this.program, this.name);
  }
}
