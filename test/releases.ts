import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRelease } from '../scripts/build-release.ts';
import { exec, type ExecResult, SYSTEM_PATH } from '../src/exec.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { writeStandIn } from './stand-ins.ts';

export interface StandIn {
  /** A higher number changes the data when it is first opened, as a newer Archon does. */
  schema?: number;
  telemetry?: 'disabled' | 'enabled';
  /** What does not work: opening the live data, opening the copy, or running a step. */
  break?: 'live' | 'copy' | 'step';
  /** The version of the provider, when it should differ from Archon's. */
  provider?: string;
}

/** The folder `release` filled with a stand-in for Archon, laid out like the real package. */
export function fillStandIn(release: string, version: string, commit: string, options: StandIn = {}): void {
  mkdirSync(join(release, 'archon', 'plugins'), { recursive: true });
  mkdirSync(join(release, 'licenses'), { recursive: true });
  writeStandIn('stand-in-archon.sh', join(release, 'archon', 'archon'), {
    VERSION: version,
    COMMIT: commit,
    SCHEMA: String(options.schema ?? 1),
    TELEMETRY: options.telemetry ?? 'disabled',
    BREAK: options.break ?? '',
  });
  writeFileSync(join(release, 'archon', 'plugins', 'provider-version'), options.provider ?? version);
  writeFileSync(join(release, 'licenses', 'archon-LICENSE.txt'), 'example\n');
}

/** A release folder with the real factory program and a stand-in for Archon. */
export async function standInRelease(version: string, options: StandIn = {}): Promise<string> {
  const [pack, out] = [tempDir(), join(tempDir(), 'release')];
  const archon = { version: `0.20.0-wozka.${version}`, commit: version.replaceAll('.', '').padEnd(40, 'a') };
  fillStandIn(pack, archon.version, archon.commit, options);
  const archive = join(tempDir(), 'package.tar.gz');
  const packed = await exec('/usr/bin/tar', ['-czf', archive, '-C', pack, 'archon', 'licenses'], { cwd: pack, env: {}, timeoutMs: 10_000 });
  if (packed.code !== 0) throw new Error(packed.stderr);
  await buildRelease({ archonPackage: archive, out, version, archon });
  return out;
}

/** Programs a Linux may have in the system's folders, where macOS never has them. A test that needs one brings its own. */
const LEFT_OUT = ['sbx', 'git-lfs'];
let links: string | undefined;

/** A PATH with links to the system's programs, but not to sbx and git-lfs, so that a test finds the same everywhere. */
export function systemPath(): string {
  if (links !== undefined) return links;
  const folder = tempDir();
  const taken = new Set(LEFT_OUT);
  for (const dir of SYSTEM_PATH.split(':')) {
    for (const name of readdirSync(dir)) {
      if (!taken.has(name)) symlinkSync(join(dir, name), join(folder, name));
      taken.add(name);
    }
  }
  return (links = folder);
}

/**
 * Makes `program` behave as on a machine with an sbx in the system's folders: whenever it is started with a PATH, a
 * stand-in for sbx comes first on it. Returns what the stand-in was asked, once for each start.
 */
export function withSbxOfTheSystem(program: string): () => string[] {
  const [dir, real] = [tempDir(), join(tempDir(), 'real')];
  const asked = join(dir, 'asked');
  // As the real one, it starts something that writes to the HOME it was given.
  writeProgram(join(dir, 'sbx'), `#!/bin/sh\necho "$*" >> '${asked}'\n/bin/mkdir -p "$HOME/.sbx"\necho 'sbx version: v0.56.0'\n`);
  renameSync(program, real);
  // A shell without a PATH makes one up, so another program says what there was.
  writeProgram(program, `#!/bin/sh\n[ -n "$(/usr/bin/printenv PATH)" ] && export PATH="${dir}:$PATH"\nexec '${real}' "$@"\n`);
  return () => (existsSync(asked) ? readFileSync(asked, 'utf8').trimEnd().split('\n') : []);
}

/** Runs a program as a user without Bun and with nothing else in the environment. */
export function asUser(home: string, program: string, args: string[], env: Record<string, string> = {}, cwd = home): Promise<ExecResult> {
  return exec(program, args, { cwd, env: { HOME: home, PATH: systemPath(), ...env }, timeoutMs: 60_000 });
}
