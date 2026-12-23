// An update that is killed or stopped on its way: the next one completes it or goes back. The rest of `wozka update` is in
// test/update.test.ts, and installing in test/install.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataOf, drive, expectStateKept, release, stateOf, updateTo, userWithV1, versionOf, withReleases, withState } from './install-at.ts';

setDefaultTimeout(60_000);
withReleases();

describe('wozka update', () => {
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
