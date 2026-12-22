// Installing the factory with install.sh, the checks of the release files, and an update that is killed or stopped on its
// way: the next one completes it or goes back. The rest of `wozka update` is in test/update.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeChecksums } from '../scripts/build-release.ts';
import { tempDir } from './helpers.ts';
import { dataOf, drive, expectStateKept, installer, release, stateOf, updateTo, userWithV1, versionOf, withReleases, withState } from './install-at.ts';
import { asUser } from './releases.ts';

setDefaultTimeout(60_000);
withReleases();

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
