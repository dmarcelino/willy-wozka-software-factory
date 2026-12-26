// The keychain of macOS: src/credentials/mac.ts, with a program in the place of `security`, and once with the real one.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { macStore } from '../src/credentials/mac.ts';
import { storedSecrets } from '../src/credentials/secrets.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { standInSecurity } from './stand-in-security.ts';

/** A program in the place of `security` that answers as it does: the value on standard error, in one of two forms. */
function standIn(answer: string, code = 0) {
  const dir = tempDir();
  writeFileSync(join(dir, 'answer'), answer);
  const program = writeProgram(join(dir, 'security'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/calls'\necho 'keychain: "/made/up"'\ncat '${dir}/answer' >&2\nexit ${code}\n`);
  return { read: storedSecrets(macStore(program)), calls: () => readFileSync(join(dir, 'calls'), 'utf8') };
}
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

test.each([
  ['a usual value', 'password: "made-up-value"\n', 'made-up-value'],
  ['one with quotes and spaces', 'password: "made "up" value"\n', 'made "up" value'],
  ['one that looks like the other form', 'password: "0x41"\n', '0x41'],
  ['one with other letters', 'password: 0x62C3BC6368  "b\\303\\274ch"\n', 'büch'],
])('reads %s', async (_, answer, value) => {
  const { read, calls } = standIn(answer);
  expect(await read('npm-token')).toBe(value);
  expect(calls()).toBe('find-generic-password -g -s wozka -a npm-token\n');
});

test('a missing one is named, with the command that stores it', async () => {
  const { read } = standIn('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n', 44);
  expect(await messageOf(read('npm-token'))).toBe('There is no secret npm-token. Store it, and type the value when asked: wozka credential set secret npm-token');
});

test.each([
  ['a line break', 'password: 0x6D6164652D75700A73656372  "made-up\\012secr"\n', 0],
  ['nothing in it', 'password: ""\n', 0],
  ['an answer in another form', 'pass: made-up\n', 0],
  ['an error that repeats the value', 'password: "made-up"\n', 1],
])('refuses %s, and shows only the name', async (_, answer, code) => {
  const message = await messageOf(standIn(answer, code).read('npm-token'));
  expect(message).toContain('npm-token');
  expect(message).not.toContain('made-up');
});

test.each(['', '-w', 'a b', 'a;b', 'a\nb', 'ä'])('does not ask for %j', async name => {
  const { read, calls } = standIn('password: "x"\n');
  expect(await messageOf(read(name))).toContain('cannot be the name of a secret');
  expect(calls).toThrow();
});

test('whatever a value holds, it is no part of a command, and comes back as it was', async () => {
  const security = standInSecurity();
  const store = macStore(security.program);
  // The third is longer than the program's own question takes.
  const values = ['AA AA', '"AAAA" -A', `ATATT${'x-_='.repeat(48)}`, "it's $HOME `id` \\ ü", 'made-up'];
  for (const value of values) {
    expect(await store.store('wozka', 'npm-token', value, 'secret npm-token')).toEqual({ in: 'keychain' });
    expect(await store.read('wozka', 'npm-token', 'secret npm-token')).toBe(value);
  }
  expect(security.items()).toEqual(['wozka npm-token']);
  for (const line of security.input().trim().split('\n')) expect(line).toMatch(/^add-generic-password -U -s wozka -a npm-token (-X [0-9a-f]+|-w [A-Za-z0-9+/]+=*)$/);
  for (const value of values) expect(security.args()).not.toContain(value);
});

test('what could become another command, or is too long for one, is not stored', async () => {
  const security = standInSecurity();
  const store = macStore(security.program);
  for (const [account, value] of [['1 -A', 'AAAA'], ['-A', 'AAAA'], ['', 'AAAA'], ['a\nb', 'AAAA'], ['a', 'AAAA\ndelete-generic-password -s wozka'], ['a', ''], ['a', 'x-'.repeat(1_000)], ['a', 'x'.repeat(4_000)]]) {
    expect(await messageOf(store.store('wozka', account!, value!, 'made-up thing'))).toStartWith('The made-up thing ');
  }
  expect(security.args()).toBe('');
});

test('removed: every one of that name is gone, and one that is not there is fine; a refusal says that it may still be there', async () => {
  const security = standInSecurity();
  const store = macStore(security.program);
  security.set('wozka', 'npm-token', 'made-up');
  security.set('wozka', 'other', 'made-up');
  await store.remove('wozka', 'npm-token', 'secret npm-token');
  await store.remove('wozka', 'npm-token', 'secret npm-token');
  expect(security.items()).toEqual(['wozka other']);
  writeFileSync(join(security.program, '..', 'code'), '1');
  expect(await messageOf(store.remove('wozka', 'other', 'secret other'))).toContain('It may still be there');
});

test.if(process.platform === 'darwin')('the real keychain says that a name does not exist', async () => {
  expect(await messageOf(storedSecrets(macStore())(`not-there-${crypto.randomUUID()}`))).toContain('There is no secret not-there-');
});
