// `wozka update` as it goes, with the checks it makes and what it refuses. An update that is killed or stopped on its way
// is in test/interrupted-update.test.ts, and one with checks in a sandbox in test/update-sandbox.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeChecksums } from '../scripts/build-release.ts';
import { takeLock } from '../src/lock.ts';
import { layoutOf, releaseDir } from '../src/layout.ts';
import { factoryFile } from '../src/platform.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { HOLD_REASON } from '../src/transition.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { dataOf, drive, expectStateKept, release, stateOf, updateTo, userWithV1, versionOf, withReleases, withState, wozka } from './install-at.ts';
import { asUser, systemPath, withSbxOfTheSystem } from './releases.ts';

setDefaultTimeout(60_000);
withReleases();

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
      asUser(user, join(user, '.wozka', 'bin', 'wozka'), ['update', '--from', release('v2')], { PATH: `${systemPath()}:${dir}` });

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

  test('an sbx in the folders of the system is not started to ask the two programs for their version', async () => {
    const { home } = userWithV1();
    const next = join(tempDir(), 'release');
    cpSync(release('v2'), next, { recursive: true });
    const asked = [withSbxOfTheSystem(join(releaseDir(layoutOf(home), '1.0.0'), 'wozka')), withSbxOfTheSystem(join(next, factoryFile()))];
    await writeChecksums(next);
    await drive('update', home, next, 'fetched');
    expect(asked.map(of => of())).toEqual([[], []]);
    expect(readdirSync(join(home, 'tmp'))).toEqual([]);
    // Control: with the PATH of the system, both start it, and it leaves something behind.
    for (const [i, program] of [join(home, 'bin', 'wozka'), join(next, factoryFile())].entries()) {
      const own = tempDir();
      expect((await asUser(own, program, ['version', '--json'])).code).toBe(0);
      expect(asked[i]!()).not.toEqual([]);
      expect(readdirSync(own)).toEqual(['.sbx']);
    }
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
});
