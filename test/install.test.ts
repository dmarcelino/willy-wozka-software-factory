// Installing the factory with install.sh, and the checks of the release files. An update that is killed or stopped on its way is in
// test/interrupted-update.test.ts, the rest of `wozka update` in test/update.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeChecksums } from '../scripts/build-release.ts';
import { tempDir } from './helpers.ts';
import { dataOf, drive, installer, release, stateOf, userWithV1, versionOf, withReleases } from './install-at.ts';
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
