import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRelease } from '../scripts/build-release.ts';
import { exec, type ExecResult } from '../src/exec.ts';
import { tempDir, writeProgram } from './helpers.ts';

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
  const values: Record<string, string> = {
    VERSION: version,
    COMMIT: commit,
    SCHEMA: String(options.schema ?? 1),
    TELEMETRY: options.telemetry ?? 'disabled',
    BREAK: options.break ?? '',
  };
  const source = readFileSync(join(import.meta.dir, 'stand-in-archon.sh'), 'utf8');
  writeProgram(join(release, 'archon', 'archon'), source.replace(/@([A-Z]+)@/g, (_, key: string) => values[key] ?? ''));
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

/** Runs a program as a user without Bun and with nothing else in the environment. */
export function asUser(home: string, program: string, args: string[], env: Record<string, string> = {}, cwd = home): Promise<ExecResult> {
  return exec(program, args, { cwd, env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...env }, timeoutMs: 60_000 });
}
