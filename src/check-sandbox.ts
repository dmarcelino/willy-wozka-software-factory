import { randomBytes } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { shorten } from './archon.ts';
import type { ExecResult } from './exec.ts';
import { confirmBlock, SANDBOX_DEFAULTS } from './sandbox-defaults.ts';
import { runSbx } from './sbx.ts';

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

/** sbx made a sandbox without the block every sandbox of the factory has. It is not used. */
export class UnblockedSandbox extends Error {}

/**
 * A plain sandbox for checks and tests, made in the user's own sbx with the defaults of every sandbox
 * of the factory. Whoever makes one has to remove it.
 */
export class CheckSandbox {
  private constructor(
    private readonly program: string,
    readonly name: string,
    /** The only folder of the host the sandbox gets, at the same path inside. */
    readonly folder: string
  ) {}

  /**
   * Throws when sbx cannot make it, and an UnblockedSandbox when it made one without the block. The
   * error names the sandbox when it could still exist.
   */
  static async make(program: string, folder: string, name = checkSandboxName(), timeoutMs = 120_000): Promise<CheckSandbox> {
    mkdirSync(folder, { recursive: true });
    const sandbox = new CheckSandbox(program, name, realpathSync(folder));
    const options = ['--name', sandbox.name, ...SANDBOX_DEFAULTS, '--no-input', '--no-progress'];
    const result = await runSbx(program, ['create', 'shell', sandbox.folder, ...options], timeoutMs);
    if (result.code === 0) {
      const missing = await confirmBlock(program, sandbox.name).then(() => undefined, (error: Error) => error.message);
      if (missing === undefined) return sandbox;
      const left = await sandbox.remove().then(() => '', (error: Error) => ` ${error.message}`);
      throw new UnblockedSandbox(`A sandbox was made, but not shown to be closed. ${missing}${left}`);
    }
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

  /** The hosts, with their ports, that programs in the sandbox tried to reach, as sbx logged them. */
  async networkLog(signal?: AbortSignal): Promise<{ allowed: string[]; blocked: string[] }> {
    const { stdout, stderr } = await runSbx(this.program, ['policy', 'log', this.name, '--json', '--limit', '0'], 30_000, signal);
    try {
      const log = JSON.parse(stdout) as Record<'allowed' | 'blocked', { host: string }[]>;
      const hosts = (entries: { host: string }[]) => entries.map(({ host }) => String(host));
      return { allowed: hosts(log.allowed), blocked: hosts(log.blocked) };
    } catch {
      throw new Error(`The network log of sbx cannot be read: ${shorten(stdout || stderr, 500)}`);
    }
  }

  /** Removes it, whatever runs in it. Not being there any more is fine. */
  remove(): Promise<void> {
    return removeSandbox(this.program, this.name);
  }
}
