import { exec, type ExecResult, findProgram, SYSTEM_PATH } from './exec.ts';
import { sessionOf } from './platform.ts';

export type SbxCheck =
  | { status: 'tested' | 'untested'; installed: string }
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string };

const INSTALL_DOCS = 'https://docs.docker.com/ai/sandboxes/install/';

/** Each call opts out of sbx's telemetry. Its service has a setting of its own. */
const OPT_OUT = { SBX_NO_TELEMETRY: '1' };

/**
 * Runs the user's sbx with their settings and sign-in. `program` is its full path. On Linux it
 * finds these by the variables of the user's session. Passes no SSH_AUTH_SOCK on: sbx would give the sandbox it makes the agent behind it.
 */
export function runSbx(program: string, args: readonly string[], timeoutMs = 30_000, signal?: AbortSignal): Promise<ExecResult> {
  return exec(program, args, { ...sbxPlace(), timeoutMs, signal });
}

/** Where and with which environment the factory starts sbx, in whatever way. `more` is for values that sbx passes into a sandbox. */
export function sbxPlace(more: Readonly<Record<string, string>> = {}): { cwd: string; env: Record<string, string> } {
  return { cwd: '/', env: { ...more, ...sessionOf(process.env), PATH: SYSTEM_PATH, HOME: process.env.HOME ?? '/', ...OPT_OUT } };
}

/** The full path of the sbx on the user's PATH. */
export const findSbx = (path?: string): string | undefined => findProgram('sbx', path);

/** Reads the version of the sbx on the user's PATH. Its service does not have to run. */
export async function checkSbx(tested: readonly string[], env: Record<string, string | undefined>): Promise<SbxCheck> {
  const PATH = env.PATH ?? '';
  const program = findSbx(PATH);
  if (program === undefined) return { status: 'missing' };
  try {
    const result = await exec(program, ['version', '--json'], {
      cwd: '/',
      env: { ...sessionOf(env), PATH, HOME: env.HOME ?? '/', ...OPT_OUT },
      timeoutMs: 10_000,
    });
    if (result.timedOut) return { status: 'unreadable', reason: 'sbx did not answer within 10 seconds' };
    const installed = clientVersion(result.stdout);
    if (installed === undefined) return { status: 'unreadable', reason: 'sbx answered in an unexpected form' };
    return { status: tested.includes(installed) ? 'tested' : 'untested', installed };
  } catch (error) {
    return { status: 'unreadable', reason: (error as Error).message };
  }
}

function clientVersion(output: string): string | undefined {
  try {
    const answer = JSON.parse(output) as { client?: { version?: unknown } } | null;
    const version = answer?.client?.version;
    return typeof version === 'string' ? /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(version)?.[1] : undefined;
  } catch {
    return undefined;
  }
}

/** One line for `wozka version`. */
export function describeSbx(check: SbxCheck, tested: readonly string[]): string {
  const list = tested.join(', ');
  switch (check.status) {
    case 'tested':
      return `sbx ${check.installed} (tested with this release)`;
    case 'untested':
      return `sbx ${check.installed} (not tested with this release, tested: ${list})`;
    case 'missing':
      return `sbx not installed (tested: ${list})`;
    case 'unreadable':
      return `sbx version could not be read: ${check.reason} (tested: ${list})`;
  }
}

/** The warning an installation or update shows, or undefined when there is nothing to warn about. */
export function sbxWarning(check: SbxCheck, tested: readonly string[]): string | undefined {
  if (check.status === 'tested') return undefined;
  const advice = check.status === 'missing' ? ` Sandboxes will not work until it is installed: ${INSTALL_DOCS}` : '';
  return `Warning: ${describeSbx(check, tested)}.${advice}`;
}
