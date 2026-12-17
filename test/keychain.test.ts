import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { macKeychain } from '../src/keychain.ts';
import { tempDir, writeProgram } from './helpers.ts';

/** A program in the place of `security` that answers as it does: the value on standard error, in one of two forms. */
function standIn(answer: string, code = 0) {
  const dir = tempDir();
  writeFileSync(join(dir, 'answer'), answer);
  const program = writeProgram(join(dir, 'security'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${dir}/calls'\necho 'keychain: "/made/up"'\ncat '${dir}/answer' >&2\nexit ${code}\n`);
  return { read: macKeychain(program), calls: () => readFileSync(join(dir, 'calls'), 'utf8') };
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

test('a missing one is named, with the command that adds it', async () => {
  const { read } = standIn('security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n', 44);
  expect(await messageOf(read('npm-token'))).toBe(
    'The keychain has no secret npm-token. Add it, and type the value when asked: security add-generic-password -s wozka -a npm-token -w'
  );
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

test('the real keychain says that a name does not exist', async () => {
  expect(await messageOf(macKeychain()(`not-there-${crypto.randomUUID()}`))).toContain('The keychain has no secret not-there-');
});
