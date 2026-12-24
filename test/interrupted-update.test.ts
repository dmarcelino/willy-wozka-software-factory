// An update that is killed or stopped on its way: the next one completes it or goes back. The rest of `wozka update` is in
// test/update.test.ts, and installing in test/install.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataOf, drive, expectStateKept, release, updateTo, userWithV1, versionOf, withReleases, withState } from './install-at.ts';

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
});
