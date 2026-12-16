import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseChecksums, releaseSource } from '../src/release.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { asUser } from './releases.ts';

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

describe('installer script', () => {
  const script = join(import.meta.dir, '..', 'install.sh');

  test.each([
    ['Linux', 'x86_64'],
    ['Darwin', 'x86_64'],
    ['Linux', 'arm64'],
  ])('stops on %s %s before downloading anything', async (system, machine) => {
    const [user, bin] = [tempDir(), tempDir()];
    writeProgram(join(bin, 'uname'), `#!/bin/sh\n[ "$1" = -s ] && echo ${system} || echo ${machine}\n`);
    writeProgram(join(bin, 'curl'), `#!/bin/sh\necho "$*" >> '${join(bin, 'downloads')}'\nexit 1\n`);
    const result = await asUser(user, '/bin/bash', [script], { PATH: `${bin}:/usr/bin:/bin` });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`this is ${system} on ${machine}`);
    expect(result.stderr).toContain('macOS on Apple silicon');
    expect(await Bun.file(join(bin, 'downloads')).exists()).toBe(false);
  });

  test('takes every file from the version it read first, over https only', async () => {
    const [user, bin] = [tempDir(), tempDir()];
    writeProgram(join(bin, 'uname'), '#!/bin/sh\n[ "$1" = -s ] && echo Darwin || echo arm64\n');
    writeProgram(
      join(bin, 'curl'),
      `#!/bin/bash\necho "$*" >> '${join(bin, 'downloads')}'\nwhile [ $# -gt 1 ]; do [ "$1" = --output ] && out="$2"; shift; done\necho 1.2.3 > "$out"\n`
    );
    const result = await asUser(user, '/bin/bash', [script], { PATH: `${bin}:/usr/bin:/bin` });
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
