import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSbx } from '../src/check-sandbox.ts';
import { tempDir, writeProgram } from './helpers.ts';

/** Writes the stand-in `source` to `path` with its @...@ parts filled in. */
export function writeStandIn(source: string, path: string, values: Record<string, string>): string {
  const script = readFileSync(join(import.meta.dir, source), 'utf8');
  const filled = script.replace(/@([A-Z]+)@/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`${source} needs a value for ${key}`);
    return value;
  });
  return writeProgram(path, filled);
}

export interface SbxStandIn {
  service?: 'running' | 'unavailable';
  signedIn?: boolean;
  /** Lets a command read files outside the sandbox's folder. */
  leaks?: boolean;
  /** What does not work. */
  break?: 'create' | 'slow create' | 'exec' | 'first exec' | 'rm';
  /** What `sbx version --json` prints and exits with, in place of the usual answer. */
  version?: { answer: string; exit?: number };
}

/** A folder for PATH that holds a stand-in for sbx with no sandboxes. It isolates nothing, see its source. */
export function standInSbx(options: SbxStandIn = {}): { dir: string; program: string; sandboxes: () => Promise<string[]> } {
  const dir = tempDir();
  const state = join(dir, 'state');
  mkdirSync(state);
  if (options.version !== undefined) {
    writeFileSync(join(state, 'version-answer'), `${options.version.answer}\n`);
    writeFileSync(join(state, 'version-exit'), String(options.version.exit ?? 0));
  }
  const program = writeStandIn('stand-in-sbx.sh', join(dir, 'sbx'), {
    STATE: state,
    SERVICE: options.service ?? 'running',
    SIGNEDIN: options.signedIn === false ? 'no' : 'yes',
    LEAKS: options.leaks ? 'yes' : 'no',
    BREAK: options.break ?? '',
  });
  return { dir, program, sandboxes: () => sandboxNames(program) };
}

export async function sandboxNames(program: string): Promise<string[]> {
  const { stdout } = await runSbx(program, ['ls', '--json']);
  return (JSON.parse(stdout) as { name: string }[]).map(({ name }) => name).sort();
}
