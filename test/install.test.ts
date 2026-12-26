// Installing the factory with install.sh, and the checks of the release files. An update that is killed or stopped on its way is in
// test/interrupted-update.test.ts, the rest of `wozka update` in test/update.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeChecksums } from '../scripts/build-release.ts';
import { archonPackageFile, factoryFile, type Platform, PLATFORM_NAMES, PLATFORMS } from '../src/platform.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { dataOf, drive, INSTALLER, installer, release, stateOf, userWithV1, versionOf, withReleases } from './install-at.ts';
import { asUser, systemPath, withSbxOfTheSystem } from './releases.ts';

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
    const result = await installer(user, release('v1'), { PATH: `${systemPath()}:${user}/.wozka/bin` });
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

/** A copy of a release with one thing changed. */
async function changed(change: (folder: string) => void | Promise<void>, name = 'v1'): Promise<string> {
  const folder = join(tempDir(), 'release');
  cpSync(release(name), folder, { recursive: true });
  await change(folder);
  return folder;
}

test('an sbx in the folders of the system is not started to ask the new program for its version', async () => {
  let asked: () => string[] = () => [];
  const from = await changed(async folder => {
    asked = withSbxOfTheSystem(join(folder, factoryFile()));
    await writeChecksums(folder);
  });
  const home = join(tempDir(), '.wozka');
  await drive('install', home, from, 'fetched');
  expect(asked()).toEqual([]);
  // The release it is about to test, and nothing else.
  expect(readdirSync(join(home, 'tmp'))).toEqual([]);
  // Control: with the PATH of the system it is started, and leaves something behind.
  const own = tempDir();
  expect((await asUser(own, join(from, factoryFile()), ['version', '--json'])).code).toBe(0);
  expect(asked()).not.toEqual([]);
  expect(readdirSync(own)).toEqual(['.sbx']);
});

describe('on Linux', () => {
  /**
   * Runs the installer where `uname` names `platform` and /etc/os-release holds `about`, or is missing. /proc/cpuinfo
   * holds `cpu`, and is missing when that is empty. It installs the
   * release `name`. Without one it gets a program that only says it was started, because an installation takes seconds.
   */
  async function installOn(platform: Platform, about: string | undefined, name?: string, cpu: string | undefined = 'flags\t\t: fpu avx avx2 bmi1\n') {
    const [user, bin, etc] = [tempDir(), tempDir(), tempDir()];
    const [system, machine] = PLATFORMS[platform].uname;
    writeProgram(join(bin, 'uname'), `#!/bin/sh\n[ "$1" = -s ] && echo ${system} || echo ${machine}\n`);
    if (about !== undefined) writeFileSync(join(etc, 'os-release'), about);
    // The installer has no way to give it another file, so a copy of it names the made-up one.
    const parts = readFileSync(INSTALLER, 'utf8').split('"/etc/os-release"');
    expect(parts).toHaveLength(2);
    if (cpu !== '') writeFileSync(join(etc, 'cpuinfo'), cpu);
    const withCpu = parts.join(`"${join(etc, 'os-release')}"`).split('"/proc/cpuinfo"');
    expect(withCpu).toHaveLength(2);
    writeFileSync(join(bin, 'install.sh'), withCpu.join(`"${join(etc, 'cpuinfo')}"`));
    let from = tempDir();
    if (name === undefined) {
      writeFileSync(join(from, factoryFile(platform)), '#!/bin/sh\necho "started: $1"\n');
      await writeChecksums(from);
    } else {
      // The program of the machine that runs this test, also under the name that belongs to the made-up one.
      from = await changed(async folder => {
        if (factoryFile(platform) !== factoryFile()) copyFileSync(join(folder, factoryFile()), join(folder, factoryFile(platform)));
        await writeChecksums(folder);
      }, name);
    }
    const result = await installer(user, from, { PATH: `${bin}:${systemPath()}` }, join(bin, 'install.sh'));
    return { user, result, warning: /^Warning: this is .*/m.exec(result.stderr)?.[0] };
  }
  const LINUX = PLATFORM_NAMES.filter(name => PLATFORMS[name].os === 'linux');
  const UBUNTU = 'PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n';
  const tested = 'The factory was tested on Ubuntu 24.04, not on this system.';

  test.each(LINUX)('%s: installs on Ubuntu 24.04 without a warning', async platform => {
    const { user, result, warning } = await installOn(platform, UBUNTU, 'v1');
    expect(result.code).toBe(0);
    expect(warning).toBeUndefined();
    expect(await versionOf(user)).toBe('1.0.0');
  });

  test.each([
    ['a later Ubuntu', 'PRETTY_NAME="Ubuntu 26.04 LTS"\nVERSION_ID="26.04"\nID=ubuntu\n', undefined],
    ['an Ubuntu before 24.04', 'PRETTY_NAME="Ubuntu 22.04.5 LTS"\nVERSION_ID="22.04"\nID=ubuntu\n', 'Ubuntu 22.04.5 LTS'],
    ['another distribution', "ID=debian\nVERSION_ID='13'\nPRETTY_NAME='Debian GNU/Linux 13 (trixie)'\n", 'Debian GNU/Linux 13 (trixie)'],
    ['one that is like Ubuntu', 'ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID="24.04"\nPRETTY_NAME="Linux Mint 24.04"\n', 'Linux Mint 24.04'],
    ['one without a name for people', 'ID=arch\n', 'arch'],
    ['no such file', undefined, 'a Linux without a name'],
  ])('%s', async (_, about, named) => {
    const { result, warning } = await installOn(LINUX[0]!, about);
    expect(warning).toBe(named === undefined ? undefined : `Warning: this is ${named}. ${tested}`);
    expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining('started: install') });
  });

  test('another distribution gets the factory after the warning', async () => {
    const { user, result, warning } = await installOn(LINUX[0]!, 'ID=debian\nVERSION_ID="13"\n', 'v1');
    expect(warning).toContain('this is debian 13');
    expect(result.code).toBe(0);
    expect(await versionOf(user)).toBe('1.0.0');
  });

  test('escape: nothing in the file of the distribution is run, and it cannot steer the terminal', async () => {
    const marker = join(tempDir(), 'ran');
    const about = `touch '${marker}'\nID=$(touch '${marker}')\nVERSION_ID="\`touch '${marker}'\`"\nPRETTY_NAME="\u001b[2JExample $(touch '${marker}')"; touch '${marker}'\n`;
    const { user, result, warning } = await installOn(LINUX[0]!, about);
    expect(existsSync(marker)).toBe(false);
    expect(warning).toContain(`this is [2JExample $(touch '${marker}')`);
    expect(result.stderr).not.toContain('\u001b');
    expect(result.stdout).toContain('started: install');
    // Control: a shell that runs the file runs those commands.
    writeFileSync(join(user, 'os-release'), about);
    await asUser(user, '/bin/bash', ['-c', '. ./os-release']);
    expect(existsSync(marker)).toBe(true);
  });

  test('a processor of x64 without AVX2 is refused before the download; control: with it, on arm64, or when it is not known, it goes on', async () => {
    const [x64, arm64] = (['x64', 'arm64'] as const).map(arch => LINUX.find(name => PLATFORMS[name].arch === arch)!) as [Platform, Platform];
    // "avx" alone, and a longer name, are not it.
    const without = await installOn(x64, UBUNTU, undefined, 'processor\t: 0\nflags\t\t: fpu avx avx2_made_up bmi1\n');
    expect(without.result.code).toBe(1);
    expect(without.result.stderr).toContain('this processor has no AVX2');
    expect(without.result.stdout).not.toContain('Getting the factory');
    for (const [platform, cpu] of [[x64, 'flags\t\t: fpu avx avx2\n'], [arm64, 'Features\t: fp asimd\n'], [x64, '']] as const) {
      expect((await installOn(platform, UBUNTU, undefined, cpu)).result).toMatchObject({ code: 0, stdout: expect.stringContaining('started: install') });
    }
  });

  test('when the smoke test fails on another distribution, no version is active', async () => {
    const { user, result, warning } = await installOn(LINUX[0]!, 'ID=debian\n', 'v1, step breaks');
    expect(warning).toContain('this is debian');
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Check "host step" failed');
    expect(existsSync(join(user, '.wozka', 'bin', 'wozka'))).toBe(false);
  });
});

describe('release files are checked before use', () => {
  const PROGRAM = factoryFile();
  const PACKAGE = archonPackageFile();
  const dropLine = (file: string) => (folder: string) => {
    const path = join(folder, 'checksums.txt');
    writeFileSync(path, readFileSync(path, 'utf8').split('\n').filter(line => !line.endsWith(file)).join('\n'));
  };

  test.each([
    ['a damaged factory', (f: string) => appendFileSync(join(f, PROGRAM), 'x'), `${PROGRAM} is damaged`],
    ['a damaged package', (f: string) => appendFileSync(join(f, PACKAGE), 'x'), `${PACKAGE} is damaged`],
    ['no checksum for the factory', dropLine(PROGRAM), `no checksum for ${PROGRAM}`],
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
