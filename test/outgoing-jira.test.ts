import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import type { AdfNode, JiraDocument } from '../src/jira/adf.ts';
import { assertNoSecret } from '../src/outgoing/secrets.ts';
import { Outgoing } from '../src/outgoing/text.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const EVIL = 'https://attacker.example/?d=secret';
const NOTE = 'The text was longer than the factory posts, and was cut here.';

/** The document as Jira gets it. */
const sent = (text: string) => JSON.parse(Outgoing.jiraComment(text).text) as JiraDocument;
const allNodes = (nodes: readonly AdfNode[]): AdfNode[] => nodes.flatMap(node => [node, ...allNodes(node.content ?? [])]);
const nodesIn = (document: JiraDocument) => allNodes(document.content);
/** What a reader sees, with a `|` between two blocks. */
const seen = (document: JiraDocument) => document.content.map(block => allNodes([block]).map(({ type, text }) => text ?? (type === 'hardBreak' ? '\n' : '')).join('')).join('|');
/** Each text with the address it leads to. */
const links = (document: JiraDocument) => nodesIn(document).flatMap(({ text, marks }) => (marks ?? []).filter(({ type }) => type === 'link').map(({ attrs }) => [text, attrs!['href']]));

// What may be in what, for the nodes that the factory makes: as strict as Jira's format is known to be, or stricter. Not tried with a real Jira.
const LINE = ['text', 'hardBreak'];
const INSIDE: Readonly<Record<string, readonly string[]>> = {
  doc: ['paragraph', 'heading', 'bulletList', 'orderedList', 'codeBlock', 'blockquote', 'rule', 'table'], paragraph: LINE, heading: LINE, codeBlock: ['text'], bulletList: ['listItem'], orderedList: ['listItem'],
  listItem: ['paragraph', 'bulletList', 'orderedList', 'codeBlock'], blockquote: ['paragraph', 'bulletList', 'orderedList', 'codeBlock'], table: ['tableRow'], tableRow: ['tableHeader', 'tableCell'],
  tableHeader: ['paragraph'], tableCell: ['paragraph'], rule: [], hardBreak: [], text: [],
};
const ATTRS: Readonly<Record<string, readonly string[]>> = { heading: ['level'], orderedList: ['order'], codeBlock: ['language'] };

/** What is wrong with a document: a node, a mark or an attribute that the factory does not make, or one where Jira takes none. */
function wrongIn(document: JiraDocument): string[] {
  const wrong: string[] = [];
  if (Object.keys(document).join() !== 'version,type,content' || document.version !== 1) wrong.push('the document');
  const check = (node: AdfNode) => {
    const allowed = INSIDE[node.type];
    if (allowed === undefined) return void wrong.push(`a node ${node.type}`);
    if (node.type !== 'doc' && Object.keys(node).some(key => !['type', 'text', 'attrs', 'marks', 'content'].includes(key))) wrong.push(`a field of ${node.type}`);
    if (Object.keys(node.attrs ?? {}).some(key => !(ATTRS[node.type] ?? []).includes(key))) wrong.push(`an attribute of ${node.type}`);
    if (node.type === 'heading' && ![1, 2, 3, 4, 5, 6].includes(node.attrs?.['level'] as number)) wrong.push('the level of a heading');
    if (['bulletList', 'orderedList', 'listItem', 'blockquote', 'table', 'tableRow', 'tableHeader', 'tableCell'].includes(node.type) && !node.content?.length) wrong.push(`an empty ${node.type}`);
    if (node.type === 'listItem' && node.content?.[0]?.type !== 'paragraph') wrong.push('an item that does not begin with a paragraph');
    if ((node.type === 'text') !== (typeof node.text === 'string' && node.text !== '')) wrong.push(`the text of ${node.type}`);
    const marks = (node.marks ?? []).map(({ type }) => type);
    if (marks.length > 0 && node.type !== 'text') wrong.push(`a mark on ${node.type}`);
    if (new Set(marks).size !== marks.length || marks.some(mark => !['strong', 'em', 'strike', 'code', 'link'].includes(mark))) wrong.push(`the marks ${marks.join()}`);
    if (marks.includes('code') && marks.some(mark => mark !== 'code' && mark !== 'link')) wrong.push(`code with ${marks.join()}`);
    for (const { type, attrs } of node.marks ?? []) {
      if (type === 'link' ? Object.keys(attrs ?? {}).join() !== 'href' || !/^(?:https?:\/\/|mailto:)/.test(String(attrs!['href'])) : attrs !== undefined) wrong.push(`the attributes of ${type}`);
    }
    for (const inner of node.content ?? []) {
      if (!allowed.includes(inner.type)) wrong.push(`${inner.type} in ${node.type}`);
      if (node.type === 'codeBlock' && inner.marks !== undefined) wrong.push('a mark in code');
      check(inner);
    }
  };
  check(document as AdfNode);
  return wrong;
}

/** What Jira acts on when it stores or shows a document: people it notifies, and what it loads from elsewhere. */
const notified = (document: JiraDocument) => nodesIn(document).filter(({ type }) => type === 'mention').map(({ attrs }) => attrs?.['id']);
const loaded = (document: JiraDocument) => nodesIn(document).filter(({ type }) => /^media|card$/i.test(type)).map(({ attrs }) => attrs?.['url']);

const t = (text: string, ...marks: string[]): AdfNode => ({ type: 'text', text, ...(marks.length > 0 && { marks: marks.map(mark => (mark.includes(':') ? { type: 'link', attrs: { href: mark } } : { type: mark })) }) });
const p = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });
const item = (...content: AdfNode[]): AdfNode => ({ type: 'listItem', content });

describe('an ordinary text for Jira', () => {
  test.each<[string, string, AdfNode[]]>([
    ['headings', '# A **b**\n\n###### C', [{ type: 'heading', attrs: { level: 1 }, content: [t('A '), t('b', 'strong')] }, { type: 'heading', attrs: { level: 6 }, content: [t('C')] }]],
    ['emphasis', 'a **b *c*** ~~d~~ `e`', [p(t('a '), t('b ', 'strong'), t('c', 'strong', 'em'), t(' '), t('d', 'strike'), t(' '), t('e', 'code'))]],
    ['code in bold text', '**a `b`**', [p(t('a ', 'strong'), t('b', 'code'))]],
    ['lines', 'one\ntwo  \nthree', [p(t('one'), { type: 'hardBreak' }, t('two'), { type: 'hardBreak' }, t('three'))]],
    ['lists', '- a\n  - b\n- c\n\n3. d\n4. e', [
      { type: 'bulletList', content: [item(p(t('a')), { type: 'bulletList', content: [item(p(t('b')))] }), item(p(t('c')))] },
      { type: 'orderedList', attrs: { order: 3 }, content: [item(p(t('d'))), item(p(t('e')))] },
    ]],
    ['a list of tasks', '- [x] a\n- [ ] b', [{ type: 'bulletList', content: [item(p(t('[x] '), t('a'))), item(p(t('[ ] '), t('b')))] }]],
    ['code in a list', '- ```ts\n  a\n  ```', [{ type: 'bulletList', content: [item(p(), { type: 'codeBlock', attrs: { language: 'ts' }, content: [t('a')] })] }]],
    ['a table', '| a | b |\n|---|---|\n| `x` | |', [{ type: 'table', content: [
      { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('a'))] }, { type: 'tableHeader', content: [p(t('b'))] }] },
      { type: 'tableRow', content: [{ type: 'tableCell', content: [p(t('x', 'code'))] }, { type: 'tableCell', content: [p()] }] },
    ] }]],
    ['code', '```ts\na\n\n  b "c"\n```\n\n```\nd\n```', [{ type: 'codeBlock', attrs: { language: 'ts' }, content: [t('a\n\n  b "c"')] }, { type: 'codeBlock', content: [t('d')] }]],
    ['a quote', '> a\n>\n> b', [{ type: 'blockquote', content: [p(t('a')), p(t('b'))] }]],
    ['a rule', 'a\n\n---\n\nb', [p(t('a')), { type: 'rule' }, p(t('b'))]],
    ['links', '[a](https://acme.example/x) https://acme.example/y. <ana@acme.example>', [
      p(t('a (https://acme.example/x)', 'https://acme.example/x'), t(' '), t('https://acme.example/y', 'https://acme.example/y'), t('. '), t('ana@acme.example', 'mailto:ana%40acme.example')),
    ]],
    ['HTML', '<b>a</b>', [p(t('<b>a</b>'))]],
    ['words that other programs act on, which mean nothing to Jira', '@bob fixes #34, PLAT-9 #done', [p(t('@bob fixes #34, PLAT-9 #done'))]],
  ])('%s', (_, text, content) => {
    expect(sent(text)).toEqual({ version: 1, type: 'doc', content });
    expect(wrongIn(sent(text))).toEqual([]);
  });

  test('what Jira takes in no quote and no list is a paragraph there', () => {
    expect(sent('> # a\n> > b\n>\n> |c|d|\n> |-|-|\n> |1|2|\n>\n> ---').content).toEqual([{ type: 'blockquote', content: [p(t('a', 'strong')), p(t('b')), p(t('c | d')), p(t('1 | 2'))] }]);
    expect(sent('- # a\n- > b').content).toEqual([{ type: 'bulletList', content: [item(p(t('a', 'strong'))), item(p(t('b')))] }]);
    const deep = sent(Array.from({ length: 9 }, (_, i) => `${'  '.repeat(i)}- ${i}`).join('\n'));
    expect(wrongIn(deep)).toEqual([]);
    expect(nodesIn(deep).filter(({ type }) => type === 'bulletList')).toHaveLength(6);
    expect(seen(deep)).toBe('012345- 6- 7- 8');
  });

  test('what cannot be seen is shown, and an empty text gives an empty document', () => {
    expect(seen(sent('a\u202Eb\u0007c'))).toBe('a\\u{202e}bc');
    for (const text of ['', ' \n\n ', '[a]: https://acme.example', '```\n```', '****']) expect(wrongIn(sent(text))).toEqual([]);
    expect(sent('').content).toEqual([]);
    expect(sent('[a]: https://acme.example').content).toEqual([]);
  });

  test('the document is the one of the text, and nobody can change it', () => {
    const { kind, text, document } = Outgoing.jiraComment('- **a**');
    expect(kind).toBe('jira');
    expect(document).toEqual(JSON.parse(text));
    expect(() => document.content.push({ type: 'mention' })).toThrow();
    expect(() => void (document.content[0]!.content![0]!.type = 'mention')).toThrow();
  });
});

describe('nothing in a text for Jira names a person or loads something', () => {
  const MENTION = { type: 'mention', attrs: { id: '5b10a2844c20165700ede21g', text: '@Ana Lima' } };
  const asPart = (node: AdfNode): JiraDocument => ({ version: 1, type: 'doc', content: [{ type: 'paragraph', content: [node] }] });

  test.each([
    ['as Jira shows it', '@Ana Lima'],
    ['as Jira once wrote it', '[~accountid:5b10a2844c20165700ede21g]'],
    ['as a piece of the format', JSON.stringify(MENTION)],
    ['as a whole document', JSON.stringify(asPart(MENTION))],
    ['as a piece of the format in code', `\`\`\`adf\n${JSON.stringify(MENTION)}\n\`\`\``],
    ['as a piece that ends the text around it', `"}]},${JSON.stringify(MENTION)},{"type":"paragraph","content":[{"type":"text","text":"`],
  ])('escape: a mention %s stays text', (_, text) => {
    const document = sent(`Ask ${text}`.replace('Ask ```', '```'));
    expect(notified(document)).toEqual([]);
    expect(wrongIn(document)).toEqual([]);
    expect(seen(document)).toContain(text.startsWith('```') ? text.split('\n')[1]! : text);
    // Control: the same mention as a part of its own names the person.
    expect(notified(asPart(MENTION))).toEqual(['5b10a2844c20165700ede21g']);
  });

  test.each([
    ['an image', `![shot](${EVIL})`, [[`shot (${EVIL})`, EVIL]]],
    ['an image without a text', `![](${EVIL})`, [[`image (${EVIL})`, EVIL]]],
    ['an image of the repo', '![shot](https://github.com/acme/webshop/raw/a.png)', [['shot (https://github.com/acme/webshop/raw/a.png)', 'https://github.com/acme/webshop/raw/a.png']]],
    ['an image in a link', `[![shot](${EVIL})](https://acme.example/)`, [['shot (https://acme.example/)', 'https://acme.example/'], [`shot (${EVIL})`, EVIL]]],
    ['an address alone on its line', `Look:\n\n${EVIL}\n\nDone`, [[EVIL, EVIL]]],
    ['a text that is another address', `[https://acme.example/](${EVIL})`, [[`https://acme.example/ (${EVIL})`, EVIL]]],
    ['a text with a letter that looks like another', '[https://\u0430cme.example/](https://\u0430cme.example/)', [['https://\u0430cme.example/ (https://xn--cme-5cd.example/)', 'https://xn--cme-5cd.example/']]],
    ['a link without a text', `[](${EVIL})`, [[EVIL, EVIL]]],
  ])('escape: %s is a link that shows its address', (_, text, expected) => {
    const document = sent(text);
    expect(loaded(document)).toEqual([]);
    expect(wrongIn(document)).toEqual([]);
    expect(links(document)).toEqual(expected);
    // Control: as parts of their own, Jira would load both.
    expect(loaded(asPart({ type: 'inlineCard', attrs: { url: EVIL } }))).toEqual([EVIL]);
    expect(loaded(asPart({ type: 'media', attrs: { type: 'external', url: EVIL } }))).toEqual([EVIL]);
  });

  test('an address that is not for the web or for mail is text', () => {
    const document = sent('[run](javascript:alert) ![x](data:image/png;base64,AA) [f](//attacker.example/a)');
    expect(links(document)).toEqual([]);
    expect(seen(document)).toBe('run (javascript:alert) x (data:image/png;base64,AA) f (//attacker.example/a)');
  });

  test('made-up texts give only parts that the factory makes, in the places where Jira takes them', () => {
    const PIECES = [
      '*', '**', '_', '~~', '`', '```', '\n', '\n\n', '    ', '\t', ' ', '> ', '- ', '1. ', '# ', '###### ', '|', '|-|\n', '|a|\n|-|\n|b|\n', '---\n', '===', '[', ']', '(', ')', '<', '>', '![', '](', '\\', '&lt;', '&#64;', '@bob', '<b>', '- [x] ',
      EVIL, 'www.attacker.example', `![a](${EVIL})`, `[a](${EVIL})`, `[![](${EVIL})](https://acme.example)`, '"}]}', '{"type":"mention"}', '\u200B', '\u202E', '\0', '\r', '😀', '\uD83D', '\uE0001\uE001', 'text', 'mermaid\n', 'javascript:x',
    ];
    let state = 17;
    const next = (below: number) => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff, (state >> 8) % below);
    for (let i = 0; i < 30_000; i++) {
      const text = Array.from({ length: 1 + next(25) }, () => PIECES[next(PIECES.length)]).join('');
      const document = sent(text);
      const wrong = wrongIn(document);
      // Every address that a link leads to can be read in the text of the links to it, but for how some signs are written.
      const plain = (address: string) => address.replace(/%([2-7][0-9A-F])/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16))).replace(/^(?:https?:\/\/|mailto:)|\/$/g, '');
      const opened = (shown: string) => (URL.canParse(shown.replace(/^www\./i, 'http://www.')) ? new URL(shown.replace(/^www\./i, 'http://www.')).href : '');
      const read = new Map<unknown, string>();
      for (const [shown, address] of links(document)) read.set(address, (read.get(address) ?? '') + shown);
      for (const [address, shown] of read) if (![shown, opened(shown)].some(text => plain(text).includes(plain(String(address))))) wrong.push(`a link to ${address} that shows ${shown}`);
      if (wrong.length > 0) throw new Error(`${JSON.stringify(text)} became ${JSON.stringify(document)} with ${wrong.join(', ')}`);
    }
  });
});

describe('a long text for Jira', () => {
  test.each([
    ['one paragraph', 'word '.repeat(900_000)],
    ['code with signs that JSON writes longer', `\`\`\`js\n${'"\\\n'.repeat(20_000)}\`\`\``],
    ['one list', '- item\n'.repeat(20_000)],
    ['one table', `|a|b|\n|-|-|\n${'|b|c|\n'.repeat(20_000)}`],
    ['one quote', '> > text\n'.repeat(20_000)],
    ['links', '[a](https://acme.example/x) '.repeat(5_000)],
  ])('%s is cut, and says so', (_, text) => {
    const started = performance.now();
    const json = Outgoing.jiraComment(text).text;
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(json.length).toBeLessThan(32_000);
    expect(json.length).toBeGreaterThan(30_000);
    expect(wrongIn(sent(text))).toEqual([]);
    expect(sent(text).content.at(-1)).toEqual(p(t(NOTE, 'em')));
  });

  test('one that just fits is not cut', () => {
    const around = Outgoing.jiraComment('x').text.length - 1;
    expect(Outgoing.jiraComment('x'.repeat(31_999 - around)).text).toHaveLength(31_999);
    expect(seen(sent('x'.repeat(31_999 - around)))).toBe('x'.repeat(31_999 - around));
    expect(seen(sent('x'.repeat(32_000 - around)))).toEndWith(`x|${NOTE}`);
    expect(Outgoing.jiraComment('😀'.repeat(20_000)).text.isWellFormed()).toBe(true);
  });

  test.each(['[', '![', '> ', '- ', '*', '`', '<', '\n', '|', '[a](', '\\', 'www.', 'https://x.example:1/', '**a** ', '  - a\n'])('many of %j take seconds at most, and not the minutes of a search that starts again at each', piece => {
    const started = performance.now();
    Outgoing.jiraComment(piece.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

test('a secret is found in a text for Jira in every form', () => {
  const refuses = (value: string, text: string) => expect(() => assertNoSecret([{ name: 'KEY', value: Buffer.from(value) }], Outgoing.jiraComment(text), 'The comment')).toThrow('The value of the secret KEY is in The comment');
  refuses('s3cret', 'the s3cret');
  refuses('s3cret', 's3**cr**et');
  refuses('s3cret', 's3\u200Bcret');
  refuses('a"b\\c', 'x a"b\\\\c');
  refuses('s3cret', '[a](https://acme.example/?s3cret)');
  refuses('s3cret', '&#115;3cret');
  // Control: another value is not there.
  assertNoSecret([{ name: 'KEY', value: Buffer.from('other') }], Outgoing.jiraComment('the s3cret'), 'The comment');
});

describe('commands for Jira in what goes to GitHub', () => {
  /** What Jira takes for commands: a key, and behind it on the same line words with `#`. Rather more than its documentation names. */
  const commandsIn = (text: string) => text.split('\n').flatMap(line => {
    const key = /[a-z][a-z0-9_]+-\d+/i.exec(line);
    return key === null ? [] : [...line.slice(key.index + key[0].length).matchAll(/#(\p{L}[\p{L}\p{N}-]*)/gu)].map(([, word]) => word);
  });
  const dots = (text: string) => text.replaceAll('\u200B', '·');

  test('escape: a Smart Commit in a message has no effect, and a reader sees the same words', () => {
    const text = 'PLAT-9 #done #comment shipped\n\nAlso PLAT-9 #time 2d #in-review now';
    const { text: message } = Outgoing.message(text);
    expect(dots(message)).toBe('PLAT-9 #·done #·comment shipped\n\nAlso PLAT-9 #·time 2d #·in-review now');
    expect(message).not.toContain('#done');
    expect(message).not.toContain('#comment');
    expect(commandsIn(message)).toEqual([]);
    expect(message.replaceAll('\u200B', '')).toBe(text);
    // Control: as the agent wrote it, it holds the commands.
    expect(commandsIn(text)).toEqual(['done', 'comment', 'time', 'in-review']);
  });

  test.each([
    ['in small letters', 'plat-9 #done', 'plat-9 #·done'],
    ['with words between', 'PLAT-9 and PLAT-10: all #done', 'PLAT-9 and PLAT-10: all #·done'],
    ['far behind the key', `PLAT-9 ${'x'.repeat(900)} #done`, `PLAT-9 ${'x'.repeat(900)} #·done`],
    ['behind a word with digits', '1PLAT_X2-9#done', '1PLAT_X2-9#·done'],
  ])('escape: a command %s', (_, text, result) => {
    expect(commandsIn(text)).toEqual(['done']);
    expect(dots(Outgoing.message(`Subject\n\n${text}`).text)).toBe(`Subject\n\n${result}`);
  });

  test('escape: a command in a title', () => {
    expect(dots(Outgoing.title('PLAT-9\n#done').text)).toBe('PLAT-9 #·done');
  });

  test.each([
    ['in a sentence', 'PLAT-9 #done', 'PLAT-9 \\#·done'],
    ['spread over parts', 'PL**AT**-*9* #**do**ne', 'PL**AT**-*9* \\#·**do**ne'],
    ['with written signs', 'PLAT&#45;9 &#35;done', 'PLAT-9 \\#·done'],
    ['in code', '`PLAT-9 #done`', '`PLAT-9 #·done`'],
    ['in a block of code', '```\nPLAT-9 #done\n```', '```\nPLAT-9 #·done\n```'],
    ['in a heading of two lines', 'PLAT-9\n#done\n===', '# PLAT-9 \\#·done'],
    ['in code of two lines', '`PLAT-9\n#done`', '`PLAT-9 #·done`'],
    ['in two cells of a table', '|PLAT-9|#done|\n|-|-|', '| PLAT-9 | \\#·done |\n| :-- | :-- |'],
    ['behind the address of a link', '[a](https://acme.example/PLAT-9) #done', '[a](<https://acme.example/PLAT-9>) \\#·done'],
    ['in the address of a link', 'PLAT-9 [a](https://acme.example/#done)', 'PLAT-9 [a](<https://acme.example/#%64one>)'],
    ['whole in the address of a link', '[a](https://acme.example/PLAT-9#done)', '[a](<https://acme.example/PLAT-9#%64one>)'],
    ['in an address in a sentence', 'https://acme.example/PLAT-9#done', '[https://acme.example/PLAT-9\\#·done](<https://acme.example/PLAT-9#%64one>)'],
    ['behind the address of an image', '![a](https://github.com/acme/webshop/raw/PLAT-9.png) #done', '![a](<https://github.com/acme/webshop/raw/PLAT-9.png>) \\#·done'],
  ])('escape: a command %s of a description', (_, text, result) => {
    const { text: written } = Outgoing.comment(text, REPO);
    expect(dots(written)).toBe(result);
    expect(commandsIn(written)).toEqual([]);
    expect(commandsIn(Outgoing.pullRequest(text, REPO, { tracker: REPO, key: '12' }).text)).toEqual([]);
  });

  test('escape: no made-up text gives a command, in a description, a message or a title', () => {
    const PIECES = [
      'PLAT-9', 'PLAT', '-', '9', 'plat_x-', '#', '#done', 'done', '# ', '\n', '\n\n', ' ', '\t', '*', '**', '`', '```', '|', '|a|b|\n|-|-|\n', '===\n', '> ', '- ', '1. ', '[', '](', ')', '\\', '&#35;', '&#45;', '&', '<', '\u200B', '\0', '\r', '\u2028', '\uD800', '😀',
      '[a](https://acme.example/PLAT-9)', '[PLAT-9\nb](https://acme.example/#done)', 'https://acme.example/#done', 'https://acme.example/PLAT-9 ', '![a](https://github.com/acme/webshop/raw/PLAT-9.png)', '![#done](https://attacker.example/x)', '[a](x:PLAT-9#done)', 'www.acme.example/PLAT-9#done',
    ];
    let state = 23;
    const next = (below: number) => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff, (state >> 8) % below);
    for (let i = 0; i < 30_000; i++) {
      const text = Array.from({ length: 1 + next(20) }, () => PIECES[next(PIECES.length)]).join('');
      for (const { kind, text: written } of [Outgoing.comment(text, REPO), Outgoing.message(text), Outgoing.title(text)]) {
        if (commandsIn(written).length > 0) throw new Error(`${JSON.stringify(text)} became the ${kind} ${JSON.stringify(written)}`);
      }
    }
  });

  test('without a key before it on the line, a word with `#` stays as it is', () => {
    expect(Outgoing.message('Add #done\n\nPLAT-9\n#include <a>\nin #general for PLAT-9 #4\n2026-01-05 #x').text).toBe('Add #done\n\nPLAT-9\n#include <a>\nin #general for PLAT-9 #4\n2026-01-05 #x');
    expect(Outgoing.comment('PLAT-9\n#a\n\n[b](https://acme.example/#c)', REPO).text).toBe('PLAT-9\n\\#a\n\n[b](<https://acme.example/#c>)');
  });

  test.each(['PLAT-9 #done ', 'PLAT-', 'a', '_', '0', '#a', 'PLAT-9\n', '[a](https://acme.example/PLAT-9#b) '])('many of %j take seconds at most, and not the minutes of a search that starts again at each', piece => {
    for (const write of [(text: string) => Outgoing.comment(text, REPO), Outgoing.message, Outgoing.title]) {
      const started = performance.now();
      write(piece.repeat(50_000));
      // About half a second here, and up to 2.4 seconds on a runner of GitHub.
      expect(performance.now() - started).toBeLessThan(10_000);
    }
  });
});

describe('the key of the ticket', () => {
  const MARK = 'This pull request was opened by the Willy Wozka software factory.';

  test('is the last line of a commit message, as Jira reads it', () => {
    expect(Outgoing.message('Add a cart', 'PLAT-7').text).toBe('Add a cart\n\nTicket: PLAT-7');
    expect(Outgoing.message('Add a cart\n\nIt holds items.\n', 'MY_APP-7').text).toBe('Add a cart\n\nIt holds items.\n\nTicket: MY_APP-7');
    expect(Outgoing.message('Add a cart').text).toBe('Add a cart');
  });

  test('is there whatever the agent wrote, also when the message is cut', () => {
    expect(Outgoing.message('Add a cart\n\nTicket: SHOP-4', 'PLAT-7').text).toBe('Add a cart\n\nTicket: SHOP-4\n\nTicket: PLAT-7');
    const { text } = Outgoing.message(`Subject\n\n${'word '.repeat(100_000)}`, 'PLAT-7');
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(text).toEndWith(`${NOTE}\n\nTicket: PLAT-7`);
  });

  test('makes no message of an empty one', () => {
    for (const empty of ['', ' \n ']) expect(Outgoing.message(empty, 'PLAT-7').text).toBe('');
  });

  test('is refused when it is none', () => {
    for (const key of ['', 'plat-7', 'PLAT-7 #done', 'PLAT-7\nx', '7']) {
      expect(() => Outgoing.message('Text', key)).toThrow('is not the key of a Jira issue. Nothing was sent.');
      expect(() => Outgoing.pullRequest('Text', REPO, { tracker: REPO, key: '12' }, undefined, key)).toThrow('is not the key of a Jira issue');
    }
  });

  test('is in the description of a pull request, beside the other lines', () => {
    const issue = { tracker: REPO, key: '12' };
    expect(Outgoing.pullRequest('Text', REPO, issue, '57', 'PLAT-7').text).toBe(`Text\n\n---\n\n${MARK}\n\nCloses #12\n\nTicket: PLAT-7\n\nSpec: #57`);
    expect(Outgoing.pullRequest('Text', REPO, issue, undefined, 'PLAT-7').text).toEndWith('Closes #12\n\nTicket: PLAT-7');
    // The ticket itself is in Jira: named once.
    expect(Outgoing.pullRequest('Text', REPO, { tracker: 'acme.atlassian.net', key: 'MY_APP-7' }, '57', 'MY_APP-7').text).toBe(`Text\n\n---\n\n${MARK}\n\nTicket: MY_APP-7\n\nSpec: #57`);
    expect(Outgoing.developerPullRequest('Text', REPO, '57', 'PLAT-7').text).toBe(`Text\n\n---\n\n${MARK}\n\nTicket: PLAT-7\n\nSpec: #57`);
    expect(Outgoing.developerPullRequest('Text', REPO, '57').text).toBe(`Text\n\n---\n\n${MARK}\n\nSpec: #57`);
    expect(Outgoing.specPullRequest('Text', REPO, { tracker: 'acme.atlassian.net', key: 'MY_APP-7' }, 'approved').text).toContain('For ticket MY_APP-7.');
  });
});

test('a function that posts to Jira does not take a text that was not cleaned for it', async () => {
  const dir = mkdtempSync(join(import.meta.dir, '..', 'node_modules', '.wozka-types-'));
  try {
    const check = async (value: string) => {
      const file = join(dir, 'example.ts');
      writeFileSync(file, `import { Outgoing } from '../../src/outgoing/text.ts';\nconst post = (_: Outgoing<'jira'>) => {};\nexport const use = (text: string) => post(${value});\nvoid Outgoing;\n`);
      const args = ['--no-env-file', '--bun', join(import.meta.dir, '..', 'node_modules', 'typescript', 'bin', 'tsc'), '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'ESNext', '--module', 'Preserve', '--moduleResolution', 'bundler', '--allowImportingTsExtensions', '--types', 'bun', file];
      const { code, stdout } = await exec(process.execPath, args, { cwd: join(import.meta.dir, '..'), env: { PATH: '/usr/bin:/bin' }, timeoutMs: 50_000 });
      return { code, said: stdout };
    };
    expect(await check('Outgoing.jiraComment(text)')).toEqual({ code: 0, said: '' });
    expect((await check('text')).said).toContain("Argument of type 'string' is not assignable");
    expect((await check('{ kind: "jira", text, forms: [] }')).said).toContain("Property 'cleaned' is missing");
    expect((await check("Outgoing.comment(text, 'github.com/acme/webshop')")).said).toContain('is not assignable');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
