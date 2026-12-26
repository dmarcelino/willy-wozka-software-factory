// docs/poller.md says what the code does with a text that was changed after the trigger: its comments, lines and limits.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_TEXT_EDITS } from '../src/github/api.ts';
import { APPROVED_IS_NO_CONFIRMATION, PERHAPS_CHANGED_COMMENT, TEXT_CHANGED_COMMENT } from '../src/triage/notices.ts';

const root = join(import.meta.dir, '..');
const read = (...path: string[]): string => readFileSync(join(root, ...path), 'utf8');
const doc = read('docs', 'poller.md');

/** The text under a heading, up to the next one of any level. */
function under(heading: string): string {
  const [, text] = doc.split(`\n${heading}\n`);
  expect({ heading, isThere: text !== undefined }).toEqual({ heading, isThere: true });
  return text!.split(/\n#{2,} /)[0]!;
}

test('the comments on a ticket that waits for a confirmation are those of the code', () => {
  const shown = [...under('### A text that waits for a confirmation').matchAll(/```text\n([\s\S]*?)\n```/g)].map(([, text]) => text!);
  expect(shown).toEqual([TEXT_CHANGED_COMMENT, PERHAPS_CHANGED_COMMENT, APPROVED_IS_NO_CONFIRMATION]);
});

test('what wozka status and wozka watch say of it is what the code says', () => {
  const [, status] = /`(a comment of someone who can start work, because [^`]+)`/.exec(under('### A text that waits for a confirmation'))!;
  expect(read('src', 'control', 'status.ts')).toContain(`'${status!}'`);
  const [, first, last, other] = /#12: waits\. (Its title or text [^.]+\.) (Nothing starts until [^.]+\.)` \(or `(It was changed [^`]+)`\)/.exec(under('## Runs'))!;
  const dispatcher = read('src', 'dispatch', 'dispatch.ts');
  for (const line of [first!, last!, other!]) expect(dispatcher).toContain(line);
});

test('the lines of wozka watch about a first record that is not taken yet are those of the code', () => {
  const reader = read('src', 'poller', 'read.ts');
  for (const line of ['was changed just after it was handed over. Its text is taken once GitHub shows no change of it for a minute.', 'before it says who edited a text. The first record of a ticket waits for that.']) {
    expect(under('## Runs')).toContain(line);
    expect(reader).toContain(line);
  }
});

test('the tests it names for this are there', () => {
  const parts = under('### A text that waits for a confirmation') + under('### The gap of the first record');
  const named = [...parts.matchAll(/`(test\/[\w.-]+\.ts)`(?:, "([^"]+)")?/g)];
  expect(named.length).toBeGreaterThan(0);
  for (const [, file, name] of named) {
    const source = read(file!);
    if (name !== undefined) expect({ file, name, isThere: source.includes(name) }).toEqual({ file, name, isThere: true });
  }
});

test('it names how many edits are read', () => {
  expect(under('### The gap of the first record')).toContain(`which is ${MAX_TEXT_EDITS} entries of GitHub's list`);
});

test('no doc says that the first record takes the text as read', () => {
  const docs = ['README.md', ...readdirSync(join(root, 'docs')).filter(name => name.endsWith('.md')).map(name => join('docs', name))];
  expect(docs).toContain(join('docs', 'poller.md'));
  for (const name of docs) {
    const text = read(name).replace(/\s+/g, ' ');
    const said = [/takes the (?:title and )?text as read/i, /change between the trigger and that reading/i, /does not say who changed an issue's text/i].filter(form => form.test(text)).map(String);
    expect({ name, said }).toEqual({ name, said: [] });
  }
});

test('every link to a part of docs/poller.md finds its heading', () => {
  const anchors = new Set([...doc.matchAll(/^#{2,} (.+)$/gm)].map(([, heading]) => heading!.toLowerCase().replaceAll('`', '').replace(/[^\w -]/g, '').replaceAll(' ', '-')));
  const links = [...doc.matchAll(/\]\(#([\w-]+)\)/g)].map(([, anchor]) => anchor!);
  expect(links).toContain('the-gap-of-the-first-record');
  expect(links.filter(anchor => !anchors.has(anchor))).toEqual([]);
});
