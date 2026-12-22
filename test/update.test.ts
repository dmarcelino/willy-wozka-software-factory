// `wozka update` as it goes, with the checks it makes and what it refuses. An update that is killed or stopped on its way
// is in test/install-and-interrupted-update.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckSandbox } from '../src/check-sandbox.ts';
import { TicketPlace } from '../src/sandbox/smoke-checks.ts';
import { takeLock } from '../src/lock.ts';
import { layoutOf } from '../src/layout.ts';
import { runSbx } from '../src/sbx.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { recordRunIn } from '../src/state/runs.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { HOLD_REASON } from '../src/transition.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { dataOf, drive, expectStateKept, release, stateOf, updateTo, userWithV1, versionOf, withReleases, withState, wozka } from './install-at.ts';
import { asUser } from './releases.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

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
});
