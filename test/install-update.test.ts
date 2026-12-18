import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeChecksums } from '../scripts/build-release.ts';
import { CheckSandbox } from '../src/check-sandbox.ts';
import { TicketPlace } from '../src/sandbox/smoke-checks.ts';
import { exec } from '../src/exec.ts';
import { takeLock } from '../src/lock.ts';
import { layoutOf } from '../src/layout.ts';
import { runSbx } from '../src/sbx.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { openTickets, recordTicket } from '../src/state/tickets.ts';
import { HOLD_REASON } from '../src/transition.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { asUser, type StandIn, standInRelease } from './releases.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(60_000);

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
let installedTemplate: string;

beforeAll(async () => {
  for (const [name, [version, options]] of Object.entries(RELEASES)) releases.set(name, await standInRelease(version, options));
  installedTemplate = tempDir();
  const result = await installer(installedTemplate, release('v1'));
  if (result.code !== 0) throw new Error(result.stdout + result.stderr);
});

const release = (name: string): string => releases.get(name)!;

function installer(user: string, from: string, env: Record<string, string> = {}) {
  return asUser(user, '/bin/bash', [join(import.meta.dir, '..', 'install.sh')], { WOZKA_RELEASE_URL: from, ...env });
}

/** A user folder with version 1 installed and some data in it. */
function userWithV1(data: string[] = ['run=7|example|completed']) {
  const user = join(tempDir(), 'user');
  cpSync(installedTemplate, user, { recursive: true, verbatimSymlinks: true });
  const home = join(user, '.wozka');
  appendFileSync(join(home, 'archon-home', 'archon.db'), data.map(line => `${line}\n`).join(''));
  writeFileSync(join(home, 'archon-home', 'config.yaml'), 'written by the user\n');
  return { user, home };
}

/** Gives the factory a state store with a ticket in it. Returns its bytes. */
function withState(home: string): Buffer {
  const store = openStore(layoutOf(home));
  recordTicket(store, { tracker: 'github.com/acme/webshop', key: '12' });
  store.close();
  return readFileSync(join(home, 'state.db'));
}

/** Expects the state store to be as `withState` left it, and no copy of it anywhere. */
function expectStateKept(home: string, before: Buffer): void {
  expect(readFileSync(join(home, 'state.db')).equals(before)).toBe(true);
  const store = openStore(layoutOf(home));
  expect(openTickets(store)).toMatchObject([{ key: '12', stage: 'triage' }]);
  store.close();
  expect(readdirSync(join(home, 'tmp'))).toEqual([]);
}

const wozka = (user: string, ...args: string[]) => asUser(user, join(user, '.wozka', 'bin', 'wozka'), args);
const updateTo = (user: string, name: string) => wozka(user, 'update', '--from', release(name));
const dataOf = (home: string) => readFileSync(join(home, 'archon-home', 'archon.db'), 'utf8');

/** Both versions, as reported by the programs themselves. They always have to be of one release. */
async function versionOf(user: string): Promise<string> {
  const home = join(user, '.wozka');
  const { stdout } = await wozka(user, 'version', '--json');
  const factory = JSON.parse(stdout).manifest.factory as string;
  const archon = await asUser(user, join(home, 'current', 'archon', 'archon'), ['version'], { ARCHON_HOME: join(user, 'unused') });
  expect(archon.stdout).toContain(`Archon CLI v0.20.0-wozka.${factory}\n`);
  expect(readFileSync(join(home, 'archon-home', 'plugins', 'provider-version'), 'utf8')).toBe(`0.20.0-wozka.${factory}`);
  return factory;
}

/** What has to be the same after an update that did not go through. */
function stateOf(home: string) {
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

describe('wozka install', () => {
  test('sets up everything in the factory folder, for the user only', async () => {
    const user = tempDir();
    const result = await installer(user, release('v1'));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Installed wozka 1.0.0 with Archon 0.20.0-wozka.1.0.0');
    expect(result.stdout).toContain(`export PATH="${user}/.wozka/bin:$PATH"`);
    expect(result.stderr).toContain('sbx not installed');
    expect(result.stdout).not.toContain('sbx');
    expect(readdirSync(user)).toEqual(['.wozka']);
    const home = join(user, '.wozka');
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(await versionOf(user)).toBe('1.0.0');
    expect(dataOf(home)).toBe('schema=1\n');
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    expect(existsSync(join(home, 'update.json'))).toBe(false);
  });

  test('uses WOZKA_HOME, and finds it again without the variable', async () => {
    const user = tempDir();
    const place = join(user, 'another place', 'factory');
    expect((await installer(user, release('v1'), { WOZKA_HOME: place })).code).toBe(0);
    expect(readdirSync(user)).toEqual(['another place']);
    const result = await asUser(user, join(place, 'bin', 'wozka'), ['update', '--from', release('v2')]);
    expect(result.code).toBe(0);
    expect(readdirSync(user)).toEqual(['another place']);
  });

  test('refuses a folder that holds something else, and a relative one', async () => {
    const user = tempDir();
    writeFileSync(join(user, 'notes.txt'), 'mine');
    const taken = await installer(user, release('v1'), { WOZKA_HOME: user });
    expect(taken.code).toBe(1);
    expect(taken.stderr).toContain('is not a factory folder');
    expect(readdirSync(user)).toEqual(['notes.txt']);
    expect((await installer(user, release('v1'), { WOZKA_HOME: 'factory' })).stderr).toContain('absolute path');
    expect(readdirSync(user)).toEqual(['notes.txt']);
  });

  test('does not print the PATH line when it is not needed', async () => {
    const user = tempDir();
    mkdirSync(join(user, '.wozka', 'bin'), { recursive: true });
    mkdirSync(join(user, '.wozka', 'releases'));
    const result = await installer(user, release('v1'), { PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${user}/.wozka/bin` });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('export PATH');
  });

  test('leaves a working installation as it is', async () => {
    const { user, home } = userWithV1();
    const before = stateOf(home);
    const result = await installer(user, release('v2'));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('wozka 1.0.0 is already installed');
    expect(result.stdout).toContain('wozka update');
    expect(stateOf(home)).toEqual(before);
    expect(await versionOf(user)).toBe('1.0.0');
  });

  test.each([
    ['v1, step breaks', 'Check "host step" failed'],
    ['v1, live data breaks', "could not open the factory's data"],
  ])('%s: leaves no active version, and a good release installs afterwards', async (name, message) => {
    const user = tempDir();
    const result = await installer(user, release(name));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(user, '.wozka', 'bin', 'wozka'))).toBe(false);
    expect(readdirSync(join(user, '.wozka', 'releases'))).toEqual([]);
    expect((await installer(user, release('v1'))).code).toBe(0);
    expect(await versionOf(user)).toBe('1.0.0');
  });

  const steps = ['recorded', 'fetched', 'tested', 'release in place', 'switching', 'switched', 'confirmed', 'hold lifted', 'cleaned up'];
  test.each(steps)('killed at "%s": installing again completes it', async step => {
    const user = tempDir();
    await drive('install', join(user, '.wozka'), release('v1'), step);
    const again = await installer(user, release('v1'));
    expect(again.stderr).not.toContain('Error');
    expect(again.code).toBe(0);
    expect(await versionOf(user)).toBe('1.0.0');
    expect(readdirSync(join(user, '.wozka', 'releases'))).toEqual(['1.0.0']);
    expect(existsSync(join(user, '.wozka', 'update.json'))).toBe(false);
  });
});

describe('release files are checked before use', () => {
  /** A copy of release 1 with one thing changed. */
  async function changed(change: (folder: string) => void | Promise<void>): Promise<string> {
    const folder = join(tempDir(), 'release');
    cpSync(release('v1'), folder, { recursive: true });
    await change(folder);
    return folder;
  }
  const PACKAGE = 'archon-package-darwin-arm64.tar.gz';
  const dropLine = (file: string) => (folder: string) => {
    const path = join(folder, 'checksums.txt');
    writeFileSync(path, readFileSync(path, 'utf8').split('\n').filter(line => !line.endsWith(file)).join('\n'));
  };

  test.each([
    ['a damaged factory', (f: string) => appendFileSync(join(f, 'wozka-darwin-arm64'), 'x'), 'wozka-darwin-arm64 is damaged'],
    ['a damaged package', (f: string) => appendFileSync(join(f, PACKAGE), 'x'), `${PACKAGE} is damaged`],
    ['no checksum for the factory', dropLine('wozka-darwin-arm64'), 'no checksum for wozka-darwin-arm64'],
    ['no checksum for the package', dropLine(PACKAGE), `no checksum for ${PACKAGE}`],
    ['a package with a checksum, but not the one in the factory', async (f: string) => {
      appendFileSync(join(f, PACKAGE), 'x');
      await writeChecksums(f);
    }, `${PACKAGE} is damaged or not the expected file`],
    ['a missing package', (f: string) => rmSync(join(f, PACKAGE)), 'does not exist'],
  ] as [string, (f: string) => void, string][])('%s: installs nothing', async (_name, change, message) => {
    const user = tempDir();
    const result = await installer(user, await changed(change));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(existsSync(join(user, '.wozka', 'bin', 'wozka'))).toBe(false);
    if (existsSync(join(user, '.wozka'))) expect(readdirSync(join(user, '.wozka', 'releases'))).toEqual([]);
  });

  test('a download that breaks off installs nothing, and a complete one installs', async () => {
    let breakOff = true;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const path = join(release('v1'), new URL(request.url).pathname);
        if (!breakOff || !path.endsWith(PACKAGE)) return new Response(Bun.file(path));
        const part = readFileSync(path).subarray(0, 500);
        return new Response(part);
      },
    });
    try {
      const from = `http://127.0.0.1:${server.port}`;
      const user = tempDir();
      const result = await installer(user, from);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(PACKAGE);
      expect(existsSync(join(user, '.wozka', 'bin', 'wozka'))).toBe(false);
      breakOff = false;
      expect((await installer(user, from)).code).toBe(0);
      expect(await versionOf(user)).toBe('1.0.0');
    } finally {
      await server.stop(true);
    }
  });
});

describe('wozka update', () => {
  test('moves the factory and Archon together and keeps the data', async () => {
    const { user, home } = userWithV1();
    const result = await updateTo(user, 'v2');
    expect(result.stderr).not.toContain('Error');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Updated wozka 1.0.0 to 2.0.0');
    expect(result.stdout).toContain('Updated Archon 0.20.0-wozka.1.0.0 to 0.20.0-wozka.2.0.0');
    expect(await versionOf(user)).toBe('2.0.0');
    expect(dataOf(home)).toBe('schema=2\nrun=7|example|completed\n');
  });

  test('does nothing when it is up to date, refuses an older release, and says when it cannot look', async () => {
    const { user, home } = userWithV1();
    expect((await updateTo(user, 'v2')).code).toBe(0);
    const before = stateOf(home);
    const same = await updateTo(user, 'v2');
    expect(same).toMatchObject({ code: 0 });
    expect(same.stdout).toContain('2.0.0 is the latest version');
    const older = await updateTo(user, 'v1');
    expect(older.code).toBe(1);
    expect(older.stderr).toContain('Version 1.0.0 is older than the installed 2.0.0');
    const unreachable = await wozka(user, 'update', '--from', 'http://127.0.0.1:9');
    expect(unreachable.code).toBe(1);
    expect(unreachable.stderr).toContain('could not be reached');
    expect((await wozka(user, 'update', '--from', 'http://releases.example')).stderr).toContain('not an https address');
    expect(stateOf(home)).toEqual(before);
  });

  test('two in a row leave the last two releases and one copy of the data', async () => {
    const { user, home } = userWithV1();
    expect((await updateTo(user, 'v2')).code).toBe(0);
    expect((await updateTo(user, 'v3')).code).toBe(0);
    expect(readdirSync(join(home, 'releases')).sort()).toEqual(['2.0.0', '3.0.0']);
    const backups = readdirSync(join(home, 'backups'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(home, 'backups', backups[0]!, 'archon.db'), 'utf8')).toContain('schema=2');
  });

  test.each(['running', 'pending'])('refuses while a run is %s, and names it', async status => {
    const { user, home } = userWithV1([`run=42|example|${status}`]);
    const before = stateOf(home);
    const result = await updateTo(user, 'v2');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`42  example  ${status}`);
    expect(stateOf(home)).toEqual(before);
  });

  test('refuses while a run of the engine is held, also before it has reached Archon', async () => {
    const { user, home } = userWithV1();
    const ticket = { tracker: 'github.com/acme/webshop', key: '12' };
    const store = openStore(layoutOf(home));
    recordTicket(store, ticket);
    store.transaction(db => recordRunIn(db, ticket, null, 'build'));
    store.close();
    // As the engine holds it while it makes the sandbox.
    const end = (await new SandboxLocks(layoutOf(home), ticket, 'work').tryRun())!;
    try {
      const before = stateOf(home);
      const result = await updateTo(user, 'v2');
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('These runs are active');
      expect(result.stderr).toContain('github.com/acme/webshop/12  build  starting');
      expect(stateOf(home)).toEqual(before);
    } finally {
      end();
    }
  });

  test('goes on past a run that was left behind: recorded as running, but no process holds it', async () => {
    const { user, home } = userWithV1();
    const ticket = { tracker: 'github.com/acme/webshop', key: '12' };
    const store = openStore(layoutOf(home));
    recordTicket(store, ticket);
    store.transaction(db => recordRunIn(db, ticket, null, 'build'));
    store.close();
    const result = await updateTo(user, 'v2');
    expect(result.stderr).not.toContain('Error');
    expect(result.code).toBe(0);
  });

  test('refuses when it cannot find out whether a run is active', async () => {
    const { user, home } = userWithV1();
    writeFileSync(join(home, 'archon-home', 'unreadable-runs'), '');
    const before = stateOf(home);
    const result = await updateTo(user, 'v2');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Cannot find out whether a run is active');
    expect(stateOf(home)).toEqual(before);
  });

  test.each(['v2', 'v2, live data breaks', 'v2, step breaks'])('a hold that was already there stays (%s)', async name => {
    const { user, home } = userWithV1(['hold=set by a person']);
    await updateTo(user, name);
    expect(dataOf(home)).toContain('hold=set by a person\n');
    expect(dataOf(home)).not.toContain(HOLD_REASON);
  });

  test.each([
    ['v2, copy breaks', 'Check "existing data" failed'],
    ['v2, step breaks', 'Check "host step" failed'],
    ['v2, telemetry on', 'Check "telemetry is off" failed'],
    ['v2, other provider', 'Check "Claude provider" failed'],
    ['v2, live data breaks', 'Version 1.0.0 is active again with its data as it was before the update'],
  ])('%s: version 1 stays with its data, and no hold is left', async (name, message) => {
    const { user, home } = userWithV1();
    const before = stateOf(home);
    const result = await updateTo(user, name);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(stateOf(home)).toEqual(before);
    expect(await versionOf(user)).toBe('1.0.0');
    expect((await updateTo(user, 'v2')).code).toBe(0);
  });

  test("a settings file in Archon's data that overrides the factory: nothing is begun, and the message names it", async () => {
    const { user, home } = userWithV1();
    const settings = join(home, 'archon-home', '.env');
    writeFileSync(settings, 'HOST=0.0.0.0\n');
    const before = stateOf(home);
    const result = await updateTo(user, 'v2');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${settings} sets HOST`);
    expect(result.stderr).not.toMatch(/hold|undone/);
    expect(result.stdout).not.toContain('Getting version');
    expect(stateOf(home)).toEqual(before);
    rmSync(settings);
    expect((await updateTo(user, 'v2')).code).toBe(0);
  });

  describe('with Git LFS', () => {
    const updateWith = (user: string, dir: string) =>
      asUser(user, join(user, '.wozka', 'bin', 'wozka'), ['update', '--from', release('v2')], { PATH: `/usr/bin:/bin:${dir}` });

    test('the git-lfs on the PATH of the user is tested, and stops the update when it does not work', async () => {
      const { user, home } = userWithV1();
      const before = stateOf(home);
      const dir = tempDir();
      writeProgram(join(dir, 'git-lfs'), '#!/bin/sh\necho "this is not the real one" >&2\nexit 1\n');
      const result = await updateWith(user, dir);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Check "Git LFS" failed');
      expect(result.stderr).toContain('this is not the real one');
      expect(stateOf(home)).toEqual(before);
    });

    test('nothing is said about it on a machine without', async () => {
      const { user } = userWithV1();
      const result = await updateWith(user, tempDir());
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toContain('LFS');
    });
  });

  describe('with checks in a sandbox', () => {
    const updateWith = (user: string, sbx: { dir: string }) =>
      asUser(user, join(user, '.wozka', 'bin', 'wozka'), ['update', '--from', release('v2')], { PATH: `/usr/bin:/bin:${sbx.dir}` });

    test('they run with the sbx on the PATH of the user, and no warning is shown', async () => {
      const { user } = userWithV1();
      const sbx = standInSbx();
      const result = await updateWith(user, sbx);
      expect(result).toMatchObject({ code: 0, stderr: '' });
      expect(await sbx.sandboxes()).toEqual([]);
    });

    test('a file that can be read from the sandbox stops the update', async () => {
      const { user, home } = userWithV1();
      const before = stateOf(home);
      const result = await updateWith(user, standInSbx({ leaks: 'files' }));
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('Check "sandbox isolation" failed');
      expect(stateOf(home)).toEqual(before);
    });

    test.each([
      ['the telemetry of the service is on', { settings: { 'telemetry.disabled': false } }, ['will not start on this machine', 'sbx settings set telemetry.disabled true'], true],
      ['every site is allowed', { rules: [machineRule(['**'])] }, ['will not start on this machine', 'sbx policy rm network --id 0000-example'], true],
      ['names with a wildcard are allowed', { rules: [machineRule(['*.example.com'])] }, ['*.example.com', 'Nothing has to be changed'], false],
    ] as [string, SbxStandIn, string[], boolean][])('when %s, the update goes on with one warning about it', async (_, options, shown, stops) => {
      const { user } = userWithV1();
      const result = await updateWith(user, standInSbx(options));
      expect(result.code).toBe(0);
      for (const text of shown) expect(result.stderr).toContain(text);
      const warnings = result.stderr.match(/^Warning: .*/gm) ?? [];
      const skipped = warnings.filter(line => line.includes('did not run'));
      // No sandbox for a ticket can be made there, so the two checks with one name themselves.
      expect(skipped.map(line => /the check "(.*?)"/.exec(line)?.[1])).toEqual(stops ? ['agent step', 'ticket sandbox'] : []);
      expect(warnings).toHaveLength(skipped.length + 1);
      expect(await versionOf(user)).toBe('2.0.0');
    });

    test('when sbx is not ready, nothing is said about its settings', async () => {
      const { user } = userWithV1();
      const sbx = standInSbx({ service: 'unavailable', settings: { 'telemetry.disabled': false } });
      const result = await updateWith(user, sbx);
      expect(result.code).toBe(0);
      expect(result.stderr).not.toContain('will not start');
      expect(sbx.calls().filter(call => /^(policy|settings)/.test(call))).toEqual([]);
    });

    test.each([
      ['its service is stopped', { service: 'unavailable' }, 'sbx is not ready. Daemon: not reachable.'],
      ['no sandbox can be made', { break: 'create' }, 'the image could not be downloaded'],
    ] as [string, SbxStandIn, string][])('when %s, the update goes on and names what did not run', async (_, options, reason) => {
      const { user } = userWithV1();
      const result = await updateWith(user, standInSbx(options));
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('Warning: the check "sandbox isolation" did not run. ');
      expect(result.stderr).toContain(reason);
      expect(await versionOf(user)).toBe('2.0.0');
    });

    test('without sbx too', async () => {
      const { user } = userWithV1();
      const result = await updateTo(user, 'v2');
      expect(result.code).toBe(0);
      expect(result.stderr).toContain('Warning: the check "sandbox isolation" did not run. sbx was not found.');
    });

    describe('when the update is killed while its sandbox exists', () => {
      /** Kills an update during its smoke test, and makes the sandbox that the test would have had by then. */
      async function killedWith(sbx: { dir: string; program: string }, kind: 'plain' | 'ticket' = 'plain') {
        const { user, home } = userWithV1();
        await drive('update', home, release('v2'), 'testing', `/usr/bin:/bin:${sbx.dir}`);
        const { sandbox } = JSON.parse(readFileSync(join(home, 'update.json'), 'utf8')) as { sandbox: string };
        if (kind === 'plain') await CheckSandbox.make(sbx.program, join(tempDir(), 'folder'), sandbox);
        else await TicketPlace.make({ sbx: sbx.program, scratch: tempDir(), release: tempDir(), name: sandbox, signal: new AbortController().signal });
        await runSbx(sbx.program, ['create', 'shell', tempDir(), '--name', 'of-the-developer']);
        return { user, sandbox };
      }

      test.each(['plain', 'ticket'] as const)('the next update removes it, and no other: %s', async kind => {
        const sbx = standInSbx();
        const { user, sandbox } = await killedWith(sbx, kind);
        expect(await sbx.sandboxes()).toEqual(['of-the-developer', sandbox]);
        expect(await updateWith(user, sbx)).toMatchObject({ code: 0, stderr: '' });
        expect(await sbx.sandboxes()).toEqual(['of-the-developer']);
      });

      test('the next update names it when sbx is not ready, and goes on', async () => {
        const { user, sandbox } = await killedWith(standInSbx());
        const next = await updateWith(user, standInSbx({ service: 'unavailable' }));
        expect(next.code).toBe(0);
        expect(next.stderr).toContain(`Remove it with: sbx rm --force ${sandbox}`);
        expect(await versionOf(user)).toBe('2.0.0');
      });
    });

    test('a smoke test started by an older factory, which names no sbx, can pass', async () => {
      const { user } = userWithV1();
      const result = await wozka(user, 'smoke-test', '--scratch', tempDir());
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout).checks.at(-1)).toMatchObject({ name: 'ticket sandbox', skipped: 'sbx was not found.' });
    });
  });

  test('only one at a time', async () => {
    const { user, home } = userWithV1();
    const unlock = takeLock(join(home, 'lock'));
    try {
      const before = stateOf(home);
      const second = await updateTo(user, 'v2');
      expect(second.code).toBe(1);
      expect(second.stderr).toContain('Another installation or update is running');
      expect(stateOf(home)).toEqual(before);
    } finally {
      unlock();
    }
    expect((await updateTo(user, 'v2')).code).toBe(0);
  });

  describe('with a state store', () => {
    test('the new version tests a copy, the store stays as it was, and no copy is left', async () => {
      const { user, home } = userWithV1();
      const before = withState(home);
      expect((await updateTo(user, 'v2')).code).toBe(0);
      expect(await versionOf(user)).toBe('2.0.0');
      expectStateKept(home, before);
    });

    test('a new version that cannot use the copy does not become active', async () => {
      const { user, home } = userWithV1();
      openStore(layoutOf(home), { steps: [...STEPS, 'CREATE TABLE extra (id INTEGER) STRICT'] }).close();
      const before = readFileSync(join(home, 'state.db'));
      const state = stateOf(home);
      const result = await updateTo(user, 'v2');
      expect(result.code).toBe(1);
      // The copy has its own name, so this shows that the new version was given one.
      expect(result.stderr).toMatch(/Check "state store" failed: \S+\/tmp\/smoke-\w+-state\.db was changed by a newer version/);
      expect(stateOf(home)).toEqual(state);
      expect(readFileSync(join(home, 'state.db')).equals(before)).toBe(true);
    });

    test('a damaged one stops the update, which names it', async () => {
      const { user, home } = userWithV1();
      writeFileSync(join(home, 'state.db'), 'This is not a database. '.repeat(500));
      const state = stateOf(home);
      const result = await updateTo(user, 'v2');
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(`${join(home, 'state.db')} is damaged`);
      expect(await versionOf(user)).toBe('1.0.0');
      expect(stateOf(home)).toEqual(state);
    });

    test('without one, none is made', async () => {
      const { user, home } = userWithV1();
      expect((await updateTo(user, 'v2')).code).toBe(0);
      expect(existsSync(join(home, 'state.db'))).toBe(false);
    });
  });

  const steps = [
    'recorded', 'fetched', 'held', 'quiet', 'backed up', 'testing', 'tested', 'release in place', 'switching', 'switched', 'confirmed',
    'hold lifted', 'cleaned up',
  ];
  test.each(steps)('killed at "%s": the factory works, and the next update completes', async step => {
    const { user, home } = userWithV1();
    const state = withState(home);
    await drive('update', home, release('v2'), step);
    expect(['1.0.0', '2.0.0']).toContain(await versionOf(user));
    const next = await updateTo(user, 'v2');
    expect(next.stderr).not.toContain('Error');
    expect(next.code).toBe(0);
    expect(await versionOf(user)).toBe('2.0.0');
    expect(dataOf(home)).toBe('schema=2\nrun=7|example|completed\n');
    expect(existsSync(join(home, 'update.json'))).toBe(false);
    expect(readdirSync(join(home, 'releases')).sort()).toEqual(['1.0.0', '2.0.0']);
    expect(readdirSync(join(home, 'backups'))).toHaveLength(1);
    expectStateKept(home, state);
  });

  test.each(['switched', 'returning', 'data restored', 'switched back'])(
    'killed at "%s" with a release that cannot open the data: the next update goes back to version 1',
    async step => {
      const { user, home } = userWithV1();
      const state = withState(home);
      const before = stateOf(home);
      await drive('update', home, release('v2, live data breaks'), step);
      const next = await updateTo(user, 'v2, live data breaks');
      expect(next.code).toBe(1);
      expect(await versionOf(user)).toBe('1.0.0');
      expect(stateOf(home)).toEqual(before);
      expectStateKept(home, state);
      expect((await updateTo(user, 'v2')).code).toBe(0);
    }
  );

  test.each([
    ['held', 'v2', '1.0.0'],
    ['switched', 'v2', '2.0.0'],
    ['confirmed', 'v2', '2.0.0'],
    ['returning', 'v2, live data breaks', '2.0.0'],
  ])('killed at "%s", and then a settings file overrides the factory: nothing changes until it is gone', async (step, name, active) => {
    const { user, home } = userWithV1();
    await drive('update', home, release(name), step);
    const settings = join(home, 'archon-home', '.env');
    writeFileSync(settings, 'HOST=0.0.0.0\n');
    // What the killed process left of its lock goes when the next one takes the lock.
    const files = () => readdirSync(home).filter(file => file !== 'lock-journal').sort();
    const state = () => ({ ...stateOf(home), home: files(), journal: readFileSync(join(home, 'update.json'), 'utf8') });
    const before = state();
    const refused = await updateTo(user, 'v2');
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`${settings} sets HOST`);
    expect(refused.stderr).not.toContain('could not be undone');
    expect(state()).toEqual(before);
    expect(await versionOf(user)).toBe(active);
    rmSync(settings);
    expect((await updateTo(user, 'v2')).code).toBe(0);
    expect(await versionOf(user)).toBe('2.0.0');
  });

  test('work done after going back is not undone by a later recovery', async () => {
    const { user, home } = userWithV1();
    await drive('update', home, release('v2, live data breaks'), 'switched back');
    appendFileSync(join(home, 'archon-home', 'archon.db'), 'run=8|later|completed\n');
    expect((await updateTo(user, 'v2')).code).toBe(0);
    expect(dataOf(home)).toContain('run=8|later|completed');
  });

  test('stopped by the user before the switch: nothing has changed', async () => {
    const { user, home } = userWithV1();
    const before = stateOf(home);
    const program = join(home, 'bin', 'wozka');
    const child = Bun.spawn([program, 'update', '--from', release('v2')], { env: { HOME: user, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe' });
    for await (const chunk of child.stdout) {
      if (new TextDecoder().decode(chunk).includes('Getting version')) break;
    }
    child.kill('SIGINT');
    expect(await child.exited).toBe(1);
    expect(await new Response(child.stderr).text()).toContain('Stopped on request');
    expect(stateOf(home)).toEqual(before);
  });
});

/** Runs the command and expects it to be killed at `step`. */
async function drive(command: 'install' | 'update', home: string, from: string, step: string, PATH = '/usr/bin:/bin'): Promise<void> {
  const args = ['--no-env-file', join(import.meta.dir, 'driver.ts'), command, home, from, step];
  const result = await exec(process.execPath, args, { cwd: '/', env: { HOME: join(home, '..'), PATH }, timeoutMs: 60_000 });
  if (result.code !== null) throw new Error(`Not killed at "${step}":\n${result.stdout}${result.stderr}`);
}
