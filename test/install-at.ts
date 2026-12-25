// Stand-in releases of the factory, installed by install.sh in a user folder of their own: for test/install.test.ts,
// test/update.test.ts and test/update-sandbox.test.ts.
import { beforeAll, expect } from 'bun:test';
import { appendFileSync, cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { openTickets, recordTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { asUser, type StandIn, standInRelease, systemPath } from './releases.ts';

const releases = new Map<string, string>();
/** Release folders by a short name. Built once, never changed by a test. */
const RELEASES: Record<string, [version: string, options: StandIn]> = {
  v1: ['1.0.0', {}],
  v2: ['2.0.0', { schema: 2 }],
  v3: ['3.0.0', { schema: 3 }],
  'v2, live data breaks': ['2.0.0', { schema: 2, break: 'live' }],
  'v2, copy breaks': ['2.0.0', { schema: 2, break: 'copy' }],
  'v2, step breaks': ['2.0.0', { schema: 2, break: 'step' }],
  'v2, telemetry on': ['2.0.0', { schema: 2, telemetry: 'enabled' }],
  'v2, other provider': ['2.0.0', { schema: 2, provider: '0.0.1' }],
  'v1, step breaks': ['1.0.0', { break: 'step' }],
  'v1, live data breaks': ['1.0.0', { break: 'live' }],
};
let installedTemplate: string | undefined;

/** Builds the releases and installs version 1 once, before the tests of the file that calls it. */
export function withReleases(): void {
  beforeAll(async () => {
    if (installedTemplate !== undefined) return;
    for (const [name, [version, options]] of Object.entries(RELEASES)) releases.set(name, await standInRelease(version, options));
    const installed = tempDir();
    const result = await installer(installed, release('v1'));
    if (result.code !== 0) throw new Error(result.stdout + result.stderr);
    installedTemplate = installed;
  });
}

/** The folder of a release of `RELEASES`. */
export const release = (name: string): string => releases.get(name)!;

export const INSTALLER = join(import.meta.dir, '..', 'install.sh');

/** Runs install.sh, or the copy of it at `script`, as `user`, with the release at `from`. */
export function installer(user: string, from: string, env: Record<string, string> = {}, script = INSTALLER) {
  return asUser(user, '/bin/bash', [script], { WOZKA_RELEASE_URL: from, ...env });
}

/** A user folder with version 1 installed and some data in it. */
export function userWithV1(data: string[] = ['run=7|example|completed']) {
  const user = join(tempDir(), 'user');
  cpSync(installedTemplate!, user, { recursive: true, verbatimSymlinks: true });
  const home = join(user, '.wozka');
  appendFileSync(join(home, 'archon-home', 'archon.db'), data.map(line => `${line}\n`).join(''));
  writeFileSync(join(home, 'archon-home', 'config.yaml'), 'written by the user\n');
  return { user, home };
}

/** Gives the factory a state store with a ticket in it. Returns its bytes. */
export function withState(home: string): Buffer {
  const store = openStore(layoutOf(home));
  recordTicket(store, { tracker: 'github.com/acme/webshop', key: '12' });
  store.close();
  return readFileSync(join(home, 'state.db'));
}

/** Expects the state store to be as `withState` left it, and no copy of it anywhere. */
export function expectStateKept(home: string, before: Buffer): void {
  expect(readFileSync(join(home, 'state.db')).equals(before)).toBe(true);
  const store = openStore(layoutOf(home));
  expect(openTickets(store)).toMatchObject([{ key: '12', stage: 'triage' }]);
  store.close();
  expect(readdirSync(join(home, 'tmp'))).toEqual([]);
}

/** Runs the installed `wozka` of `user`. */
export const wozka = (user: string, ...args: string[]) => asUser(user, join(user, '.wozka', 'bin', 'wozka'), args);
/** Updates the factory of `user` to the release `name` of `RELEASES`. */
export const updateTo = (user: string, name: string) => wozka(user, 'update', '--from', release(name));
/** The stand-in Archon's data. */
export const dataOf = (home: string) => readFileSync(join(home, 'archon-home', 'archon.db'), 'utf8');

/** Both versions, as reported by the programs themselves. They always have to be of one release. */
export async function versionOf(user: string): Promise<string> {
  const home = join(user, '.wozka');
  const { stdout } = await wozka(user, 'version', '--json');
  const factory = JSON.parse(stdout).manifest.factory as string;
  const archon = await asUser(user, join(home, 'current', 'archon', 'archon'), ['version'], { ARCHON_HOME: join(user, 'unused') });
  expect(archon.stdout).toContain(`Archon CLI v0.20.0-wozka.${factory}\n`);
  expect(readFileSync(join(home, 'archon-home', 'plugins', 'provider-version'), 'utf8')).toBe(`0.20.0-wozka.${factory}`);
  return factory;
}

/** What has to be the same after an update that did not go through. */
export function stateOf(home: string) {
  return {
    data: dataOf(home),
    config: readFileSync(join(home, 'archon-home', 'config.yaml'), 'utf8'),
    home: readdirSync(home).sort(),
    archonHome: readdirSync(join(home, 'archon-home')).sort(),
    releases: readdirSync(join(home, 'releases')),
    backups: readdirSync(join(home, 'backups')),
    tmp: readdirSync(join(home, 'tmp')),
  };
}

/** Runs the command and expects it to be killed at `step`. */
export async function drive(command: 'install' | 'update', home: string, from: string, step: string, PATH = systemPath()): Promise<void> {
  const args = ['--no-env-file', join(import.meta.dir, 'driver.ts'), command, home, from, step];
  const result = await exec(process.execPath, args, { cwd: '/', env: { HOME: join(home, '..'), PATH }, timeoutMs: 60_000 });
  if (result.code !== null) throw new Error(`Not killed at "${step}":\n${result.stdout}${result.stderr}`);
}
