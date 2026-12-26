// What the texts say of the machine: the factory runs on macOS and on Linux, so a text that is true for both says "your
// machine". And the README names the sbx that the factory was tested with.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';

const root = join(import.meta.dir, '..');
const read = (name: string) => readFileSync(join(root, name), 'utf8');
const inFolder = (folder: string, end: string) =>
  readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith(end)).map(name => `${folder}/${name}`);

/** The words with which a text is about a Mac only, also as a link to a heading writes them. */
const MAC = /\b(?:your|this)[ -]Mac\b/i;
const macLines = (text: string) => text.split('\n').filter(line => MAC.test(line));

/** Where they may stand, with the start of the line. A line that is gone has to leave this list too. */
const ALLOWED: readonly (readonly [file: string, start: string])[] = [
];

test('"your Mac" and "this Mac" stand only where a text is about macOS alone', () => {
  const files = ['README.md', ...inFolder('docs', '.md'), ...inFolder('src', '.ts')];
  const allowed = (file: string, line: string) => ALLOWED.find(([name, start]) => name === file && line.startsWith(start));
  const found = files.flatMap(file => macLines(read(file)).map(line => ({ file, line, entry: allowed(file, line) })));
  expect(found.filter(({ entry }) => entry === undefined).map(({ file, line }) => `${file}: ${line}`)).toEqual([]);
  expect(ALLOWED.filter(entry => !found.some(one => one.entry === entry))).toEqual([]);
});

test('control: they are found in a sentence, at its start and in a link', () => {
  const lines = ['on your Mac:', 'This Mac is', '(sandboxes.md#what-a-repo-may-do-on-your-mac)'];
  expect(macLines([...lines, 'on your machine', 'on a Mac with Apple silicon', 'your macros'].join('\n'))).toEqual(lines);
});

test('the README installs a version of sbx that the factory was tested with', () => {
  const version = /apt-get install docker-sbx=(\d+\.\d+\.\d+)-/.exec(read('README.md'))?.[1];
  expect(pins.sbxTested).toContain(version!);
});
