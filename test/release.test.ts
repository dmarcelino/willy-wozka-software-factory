import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { completeRelease, writeChecksums } from '../scripts/build-release.ts';
import { archonPackageFile, factoryFile, PLATFORM_NAMES, PLATFORMS, thisPlatform } from '../src/platform.ts';
import { parseChecksums, releaseSource, sha256 } from '../src/release.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { asUser, standInRelease, systemPath } from './releases.ts';

setDefaultTimeout(60_000);
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('without --from, the version is the latest published one and files come from that version', async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    return new Response(url.endsWith('version.txt') ? '1.2.3\n' : 'content');
  }) as unknown as typeof fetch;
  const source = releaseSource(undefined);
  expect(await source.latest()).toBe('1.2.3');
  const target = join(tempDir(), 'file');
  await source.fetch('1.2.3', 'file', target);
  expect(readFileSync(target, 'utf8')).toBe('content');
  const releases = 'https://github.com/dmarcelino/willy-wozka-software-factory/releases';
  expect(asked).toEqual([`${releases}/latest/download/version.txt`, `${releases}/download/v1.2.3/file`]);
});

test('an error page is not taken for a release', async () => {
  globalThis.fetch = (async () => new Response('Not Found', { status: 404 })) as unknown as typeof fetch;
  await expect(releaseSource(undefined).latest()).rejects.toThrow('404');
  globalThis.fetch = (async () => new Response('<html>Sign in</html>')) as unknown as typeof fetch;
  await expect(releaseSource(undefined).latest()).rejects.toThrow('version like 1.2.3');
});

test('checksums are read strictly', () => {
  const sum = 'a'.repeat(64);
  expect(parseChecksums(`${sum}  one.txt\n`)).toEqual(new Map([['one.txt', sum]]));
  for (const text of [`${sum} one.txt`, `${sum}  ../one.txt`, 'abc  one.txt', `${sum}  a\n${sum}  a`]) {
    expect(() => parseChecksums(text)).toThrow('malformed');
  }
});

describe('a release for every platform', () => {
  const others = PLATFORM_NAMES.filter(name => name !== thisPlatform());
  const PAIRS = PLATFORM_NAMES.flatMap(name => [factoryFile(name), archonPackageFile(name)]);

  /** What the jobs of the workflow leave: the real files of this platform, and made-up ones that name each other for the rest. */
  async function pairs(version: string): Promise<string> {
    const [one, out] = [await standInRelease(version), tempDir()];
    for (const file of [factoryFile(), archonPackageFile()]) copyFileSync(join(one, file), join(out, file));
    for (const name of others) {
      writeFileSync(join(out, archonPackageFile(name)), `made-up package for ${name}`);
      writeFileSync(join(out, factoryFile(name)), `made-up program: ${await sha256(join(out, archonPackageFile(name)))}`);
    }
    return out;
  }

  test('holds the files of all three, and a checksum for each file', async () => {
    const out = await pairs('1.0.0');
    await completeRelease(out, '1.0.0');
    const files = [
      'archon-package-darwin-arm64.tar.gz', 'archon-package-linux-arm64.tar.gz', 'archon-package-linux-x64.tar.gz',
      'checksums.txt', 'install.sh', 'version.txt', 'wozka-darwin-arm64', 'wozka-linux-arm64', 'wozka-linux-x64',
    ];
    expect(readdirSync(out).sort()).toEqual(files);
    const sums = parseChecksums(readFileSync(join(out, 'checksums.txt'), 'utf8'));
    expect([...sums.keys()].sort()).toEqual(files.filter(file => file !== 'checksums.txt'));
    for (const [file, sum] of sums) expect(await sha256(join(out, file))).toBe(sum);
    expect(readFileSync(join(out, 'version.txt'), 'utf8')).toBe('1.0.0\n');
  });

  test('is refused when a file is missing, belongs to none, or does not go with its pair', async () => {
    const good = await pairs('1.0.0');
    const refused = async (change: (folder: string) => void, message: string) => {
      const out = join(tempDir(), 'release');
      cpSync(good, out, { recursive: true });
      change(out);
      const before = readdirSync(out);
      await expect(completeRelease(out, '1.0.0')).rejects.toThrow(message);
      expect(readdirSync(out)).toEqual(before);
    };
    for (const file of PAIRS) await refused(out => rmSync(join(out, file)), `has no ${file}`);
    await refused(out => writeFileSync(join(out, 'notes.txt'), 'x'), 'belong to no platform: notes.txt');
    // For the platform of this machine that is a real program, built with the hash of its package.
    for (const name of PLATFORM_NAMES) {
      await refused(out => appendFileSync(join(out, archonPackageFile(name)), 'x'), `${factoryFile(name)} does not name the ${archonPackageFile(name)}`);
    }
    await expect(completeRelease(good, 'latest')).rejects.toThrow('not a version');
  });

  test('the factory asks for the files of its own platform only, and refuses the package of another one', async () => {
    const [first, second] = [await pairs('1.0.0'), await pairs('2.0.0')];
    await completeRelease(first, '1.0.0');
    await completeRelease(second, '2.0.0');
    const user = tempDir();
    const installed = await asUser(user, '/bin/bash', [join(first, 'install.sh')], { WOZKA_RELEASE_URL: first });
    expect(installed.code).toBe(0);
    const program = join(user, '.wozka', 'bin', 'wozka');

    const mixed = join(tempDir(), 'release');
    cpSync(second, mixed, { recursive: true });
    copyFileSync(join(second, archonPackageFile(others[0])), join(mixed, archonPackageFile()));
    await writeChecksums(mixed);
    const refused = await asUser(user, program, ['update', '--from', mixed]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`${archonPackageFile()} is damaged or not the expected file`);
    expect((await asUser(user, program, ['version'])).stdout).toContain('1.0.0');

    const asked: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        const { pathname } = new URL(request.url);
        asked.push(pathname.slice(1));
        return new Response(Bun.file(join(second, pathname)));
      },
    });
    try {
      expect((await asUser(user, program, ['update', '--from', `http://127.0.0.1:${server.port}`])).code).toBe(0);
    } finally {
      await server.stop(true);
    }
    expect([...new Set(asked)].sort()).toEqual([archonPackageFile(), 'checksums.txt', 'version.txt', factoryFile()].sort());
  });
});

describe('installer script', () => {
  const script = join(import.meta.dir, '..', 'install.sh');

  test.each([
    ['Darwin', 'x86_64'],
    ['Linux', 'riscv64'],
    ['Linux', 'armv7l'],
    ['FreeBSD', 'arm64'],
  ])('stops on %s %s before downloading anything', async (system, machine) => {
    const [user, bin] = [tempDir(), tempDir()];
    writeProgram(join(bin, 'uname'), `#!/bin/sh\n[ "$1" = -s ] && echo ${system} || echo ${machine}\n`);
    writeProgram(join(bin, 'curl'), `#!/bin/sh\necho "$*" >> '${join(bin, 'downloads')}'\nexit 1\n`);
    const result = await asUser(user, '/bin/bash', [script], { PATH: `${bin}:${systemPath()}` });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`this is ${system} on ${machine}`);
    for (const name of PLATFORM_NAMES) expect(result.stderr).toContain(PLATFORMS[name].label);
    expect(await Bun.file(join(bin, 'downloads')).exists()).toBe(false);
  });

  test('names the same platforms as the program', () => {
    const text = readFileSync(script, 'utf8');
    const cases = [...text.matchAll(/^ *"(\S+) (\S+)"\) program="(\S+)" ;;$/gm)].map(([, system, machine, program]) => [system, machine, program]);
    expect(cases).toEqual(PLATFORM_NAMES.map(name => [...PLATFORMS[name].uname, factoryFile(name)]));
    expect(text).toContain(`The factory runs on ${PLATFORM_NAMES.map(name => PLATFORMS[name].label).join(', ')}.`);
  });

  test.each([true, false])('checks the program with sha256sum where there is no shasum (damaged: %p)', async damaged => {
    const [user, bin, from] = [tempDir(), tempDir(), tempDir()];
    for (const name of readdirSync(systemPath())) if (!['shasum', 'sha256sum', 'uname'].includes(name)) symlinkSync(join(systemPath(), name), join(bin, name));
    writeProgram(join(bin, 'uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n');
    const real = existsSync('/usr/bin/shasum') ? '/usr/bin/shasum -a 256' : '/usr/bin/sha256sum';
    writeProgram(join(bin, 'sha256sum'), `#!/bin/sh\necho "$*" >> '${join(user, 'summed')}'\nexec ${real} "$@"\n`);
    writeProgram(join(from, 'wozka-linux-x64'), `#!/bin/sh\necho "$@" > '${join(user, 'started')}'\n`);
    await writeChecksums(from);
    if (damaged) appendFileSync(join(from, 'wozka-linux-x64'), '# more\n');
    const result = await asUser(user, '/bin/bash', [script], { PATH: bin, WOZKA_RELEASE_URL: from });
    expect(readFileSync(join(user, 'summed'), 'utf8')).toEndWith('/wozka-linux-x64\n');
    expect(result.code).toBe(damaged ? 1 : 0);
    expect(existsSync(join(user, 'started'))).toBe(!damaged);
    if (damaged) expect(result.stderr).toContain('wozka-linux-x64 is damaged or not the expected file');
  });

  test('takes every file from the version it read first, over https only', async () => {
    const [user, bin] = [tempDir(), tempDir()];
    writeProgram(join(bin, 'uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Darwin || echo arm64\n');
    writeProgram(
      join(bin, 'curl'),
      `#!/bin/bash\necho "$*" >> '${join(bin, 'downloads')}'\nwhile [ $# -gt 1 ]; do [ "$1" = --output ] && out="$2"; shift; done\necho 1.2.3 > "$out"\n`
    );
    const result = await asUser(user, '/bin/bash', [script], { PATH: `${bin}:${systemPath()}` });
    expect(result.stderr).toContain('no checksum for wozka-darwin-arm64');
    const downloads = readFileSync(join(bin, 'downloads'), 'utf8').trim().split('\n');
    expect(downloads.map(line => line.split(' ').at(-1)!.split('/releases/')[1])).toEqual([
      'latest/download/version.txt',
      'download/v1.2.3/checksums.txt',
    ]);
    for (const line of downloads) expect(line).toContain('--proto =https --proto-redir =https');
  });

  test('a script that breaks off runs nothing', async () => {
    const user = tempDir();
    const text = readFileSync(script, 'utf8');
    const part = join(user, 'part.sh');
    mkdirSync(join(user, 'work'));
    writeFileSync(part, text.slice(0, text.indexOf('main "$@"')));
    const result = await asUser(user, '/bin/bash', [part]);
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });
});
