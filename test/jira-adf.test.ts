import { describe, expect, test } from 'bun:test';
import { type AdfNode, adfFingerprint, canonicalOf, markdownOf } from '../src/jira/adf.ts';
import { Outgoing } from '../src/outgoing/text.ts';

const text = (text: string, ...marks: (string | { type: string; attrs: Record<string, unknown> })[]): AdfNode => ({
  type: 'text', text, ...(marks.length > 0 && { marks: marks.map(mark => (typeof mark === 'string' ? { type: mark } : mark)) }),
});
const link = (href: unknown) => ({ type: 'link', attrs: { href } });
const node = (type: string, content: unknown[] = [], attrs?: Record<string, unknown>) => ({ type, ...(attrs && { attrs }), content: content as AdfNode[] });
const p = (...content: (string | object)[]) => node('paragraph', content.map(inner => (typeof inner === 'string' ? text(inner) : inner)));
const doc = (...content: unknown[]) => ({ version: 1, type: 'doc', content });
const read = (...content: unknown[]) => markdownOf(doc(...content));

describe('reading as Markdown', () => {
  test.each([
    ['paragraphs', [p('one'), p(), p('two')], 'one\n\ntwo'],
    ['a line break', [p('one', { type: 'hardBreak' }, 'two', { type: 'hardBreak' })], 'one\ntwo'],
    ['headings', [node('heading', [text('A')], { level: 1 }), node('heading', [text('B')], { level: 6 }), node('heading', [text('C')], { level: 'x' })], '# A\n\n###### B\n\n# C'],
    ['a list', [node('bulletList', [node('listItem', [p('a'), node('bulletList', [node('listItem', [p('b'), p('c')])])]), node('listItem', [p('d')])])], '- a\n  - b\n\n    c\n- d'],
    ['a list with numbers', [node('orderedList', [node('listItem', [p('a')]), node('listItem', [p('b')])], { order: 9 })], '9. a\n10. b'],
    ['tasks', [node('taskList', [node('taskItem', [text('a')], { state: 'DONE' }), node('taskItem', [text('b')], { state: 'TODO' }), node('taskList', [node('taskItem', [text('c')])])])], '- [x] a\n- [ ] b\n  - [ ] c'],
    ['decisions', [node('decisionList', [node('decisionItem', [text('a')], { state: 'DECIDED' })])], '- Decision: a'],
    ['a quote', [node('blockquote', [p('a'), p('b')])], '> a\n>\n> b'],
    ['code', [node('codeBlock', [text('a *b*\n\n```\n')], { language: 'ts' }), node('codeBlock', [text('c')])], '````ts\na *b*\n\n```\n\n````\n\n```\nc\n```'],
    ['a rule', [p('a'), { type: 'rule' }, p('b')], 'a\n\n---\n\nb'],
    ['a panel', [node('panel', [p('a')], { panelType: 'warning' })], '> **Warning**\n>\n> a'],
    ['an expand', [node('expand', [p('a')], { title: 'More' }), node('nestedExpand', [p('b')])], '**More**\n\na\n\nb'],
    ['columns', [node('layoutSection', [node('layoutColumn', [p('a')]), node('layoutColumn', [p('b')])])], 'a\n\nb'],
    ['a table', [node('table', [
      node('tableRow', [node('tableHeader', [p('a')]), node('tableHeader', [p('b')])]),
      node('tableRow', [node('tableCell', [p('1|2'), p('3')]), node('tableCell', [p()])]),
      node('tableRow', [node('tableCell', [p('4')])]),
    ])], '| a | b |\n| --- | --- |\n| 1\\|2<br>3 |  |\n| 4 |'],
    ['marks', [p(text('a', 'strong'), ' ', text('b ', 'em'), text('c', 'strike'), ' ', text('d`e', 'code'), text('f', 'underline'))], '**a** *b* ~~c~~ ``d`e``f'],
    ['marks on a text in pieces', [p(text('a', 'strong'), text('b', 'strong'))], '**ab**'],
    ['links', [p(text('a', link('https://acme.example/x y')), ' ', text('https://acme.example', link('https://acme.example')), ' ', text('b', link(7)))], '[a](<https://acme.example/x%20y>) https://acme.example b'],
    ['an emoji, a date and a status', [p({ type: 'emoji', attrs: { shortName: ':x:', text: '❌' } }, ' ', { type: 'emoji', attrs: { shortName: ':acme:' } }, ' ', { type: 'date', attrs: { timestamp: '1767600000000' } }, ' ', { type: 'status', attrs: { text: 'OPEN', color: 'red' } })], '❌ :acme: 2026-01-05 OPEN'],
  ])('%s', (_, content, markdown) => {
    expect(read(...content)).toBe(markdown);
  });

  test('a mention is `@` and the name, never the id', () => {
    const mention = (attrs: object) => ({ type: 'mention', attrs });
    expect(read(p('Ask ', mention({ id: 'made-up-id', text: '@Ana Lima' }), ' or ', mention({ id: 'made-up-id', text: 'Rui' }), mention({ id: 'made-up-id' })))).toBe('Ask @Ana Lima or @Rui@unknown');
  });

  test('a card is its address', () => {
    expect(read(p('See ', { type: 'inlineCard', attrs: { url: 'https://acme.example/a' } }), { type: 'blockCard', attrs: { data: { '@id': 'https://acme.example/b' } } }, { type: 'embedCard', attrs: { url: 'https://acme.example/c', layout: 'wide' } }, { type: 'blockCard' }))
      .toBe('See https://acme.example/a\n\nhttps://acme.example/b\n\nhttps://acme.example/c\n\n(a card without an address)');
  });

  test('a picture or a file is a note with its name, and nothing is fetched', async () => {
    let asked = 0;
    using server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => (asked++, new Response('x')) });
    const url = `http://127.0.0.1:${server.port}/a.png`;
    expect(read(
      node('mediaSingle', [{ type: 'media', attrs: { type: 'file', id: 'x', collection: '', alt: 'cart.png' } }, node('caption', [text('The cart')])]),
      node('mediaGroup', [{ type: 'media', attrs: { type: 'file', id: 'x' } }]),
      node('mediaSingle', [{ type: 'media', attrs: { type: 'external', url } }]),
      p('in ', { type: 'mediaInline', attrs: { alt: 'log.txt' } }),
    )).toBe(`(a picture or file: cart.png)\n\nThe cart\n\n(a picture or file)\n\n(a picture or file: ${url})\n\nin (a picture or file: log.txt)`);
    await Bun.sleep(20);
    expect(asked).toBe(0);
    // Control: the address answers to one who asks.
    await fetch(url);
    expect(asked).toBe(1);
  });

  test('of an unknown part only the text is read', () => {
    expect(read(node('hologram', [node('heading', [text('A', 'strong')], { level: 2 }), p('b', { type: 'hardBreak' }, 'c')], { title: 'not shown' }))).toBe('A\nb\nc');
    expect(read(p('a ', node('sparkle', [text('b')], { text: 'not shown' }), ' c', { type: 'placeholder', attrs: { text: 'not shown' } }))).toBe('a b c');
    expect(read({ type: 'extension', attrs: { text: 'not shown', parameters: { secret: 'x' } } })).toBe('');
  });

  test('deeper than the limit, only the text is read', () => {
    const quotes = (depth: number) => Array.from({ length: depth }).reduce<object>(inner => node('blockquote', [inner]), p(text('deep', 'strong')));
    expect(read(quotes(49))).toBe(`${'> '.repeat(49)}**deep**`);
    expect(read(quotes(50))).toBe(`${'> '.repeat(50)}deep`);
    expect(read(quotes(200_000))).toBe(`${'> '.repeat(50)}deep`);
    const lists = Array.from({ length: 100_000 }).reduce<object>(inner => node('bulletList', [node('listItem', [inner])]), p('deep'));
    expect(read(lists)).toEndWith('deep');
    expect(canonicalOf(doc(quotes(200_000)))).toEndWith('\nparagraph: deep');
  });

  test('nothing makes it fail', () => {
    for (const odd of [null, undefined, 7, true, {}, [], [null, 7, 'x'], { type: 7 }, { type: 'doc' }, { type: 'doc', content: 'x' }, { type: '__proto__', content: [{ type: 'constructor' }] }]) {
      expect(markdownOf(odd)).toBe('');
      expect(typeof canonicalOf(odd)).toBe('string');
    }
    expect(markdownOf('plain\ntext')).toBe('plain\ntext');
    expect(markdownOf([p('a'), p('b')])).toBe('a\n\nb');
    const VALUES = [null, 7, -1, 1e300, '', 'x', '\uD800', [], {}, [[]], { type: 'text' }, { type: 'text', text: 7 }, { url: 7 }, true];
    const TYPES = ['paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem', 'decisionList', 'table', 'tableRow', 'tableCell', 'blockquote', 'codeBlock', 'panel', 'expand', 'rule', 'media', 'mediaSingle', 'inlineCard', 'mention', 'emoji', 'date', 'status', 'hardBreak', 'text', 'toString', 7, null];
    const NAMES = ['level', 'order', 'state', 'language', 'panelType', 'title', 'text', 'url', 'data', 'timestamp', 'alt', 'shortName', 'href'];
    let state = 5;
    const next = (below: number) => (state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff, (state >> 8) % below);
    const pick = <T>(from: readonly T[]) => from[next(from.length)]!;
    const made = (depth: number): unknown => depth === 0 || next(5) === 0 ? pick<unknown>(VALUES) : {
      type: pick<unknown>(TYPES), text: pick<unknown>(VALUES), attrs: next(4) === 0 ? pick<unknown>(VALUES) : { [pick(NAMES)]: pick<unknown>(VALUES), [pick(NAMES)]: pick<unknown>(VALUES) },
      marks: next(3) === 0 ? pick<unknown>(VALUES) : [{ type: pick(['strong', 'code', 'link', 'x', 'constructor']), attrs: { href: pick<unknown>(VALUES) } }, pick<unknown>(VALUES)],
      content: next(6) === 0 ? pick<unknown>(VALUES) : Array.from({ length: next(4) }, () => made(depth - 1)),
    };
    for (let i = 0; i < 20_000; i++) {
      const odd = made(5);
      expect(typeof markdownOf(odd)).toBe('string');
      expect(adfFingerprint(odd)).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('a large one takes no time, and says that it was cut', () => {
    const NOTE = '(The text is longer than the factory reads. The rest is left out.)';
    const many = doc(...Array.from({ length: 200_000 }, () => p('some text', text('bold', 'strong'))));
    const cell = node('tableRow', [node('tableCell', [p('|'.repeat(50))])]);
    for (const large of [many, doc(p('x'.repeat(5_000_000))), doc(p(...Array.from({ length: 400_000 }, () => text('`', 'code')))), doc(node('table', Array.from({ length: 50_000 }, () => cell)))]) {
      const started = performance.now();
      const markdown = markdownOf(large);
      canonicalOf(large);
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(markdown.length).toBeLessThan(1_000_100);
      expect(markdown).toEndWith(NOTE);
    }
    expect(read(p('x'.repeat(32_000)))).toBe('x'.repeat(32_000));
  });
});

describe('knowing a comment again', () => {
  const SENT = Outgoing.jiraComment('# Done ✅\n\nSee **the *cart*** and https://acme.example/a.\nA second line\n\n- one\n  - two\n\n| a | b |\n|---|---|\n| 1 |   |\n\n> quote\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n---').document;
  /** The document with each node changed. */
  const changed = (change: (inner: AdfNode) => AdfNode | AdfNode[]): unknown => {
    const all = (nodes: readonly AdfNode[]): AdfNode[] => nodes.flatMap(inner => change({ ...inner, ...(inner.content && { content: all(inner.content) }) }));
    return { type: 'doc', content: all(SENT.content), version: 1 };
  };
  const onText = (change: (text: string) => string) => changed(inner => (inner.type === 'text' ? { ...inner, text: change(inner.text!) } : inner));

  test.each<[string, unknown]>([
    ['the same in another object', JSON.parse(JSON.stringify(SENT))],
    ['attributes that Jira adds', changed(inner => (inner.type === 'text' ? inner : { ...inner, attrs: { ...inner.attrs, localId: 'x', layout: 'default' } }))],
    ['attributes and marks that are gone', changed(({ attrs: _, marks: __, ...inner }) => inner)],
    ['fields in another order', changed(({ type, ...inner }) => ({ ...inner, type }))],
    ['a text in pieces', changed(inner => (inner.type === 'text' ? [...inner.text!].map(letter => ({ ...inner, text: letter })) : inner))],
    ['white space around a text', changed(inner => (inner.type === 'paragraph' ? { ...inner, content: [text('  '), ...inner.content!, text(' \n')] } : inner))],
    ['other white space', onText(text => text.replaceAll('\n', '\r\n').replaceAll(' ', '\u00A0 '))],
    ['a line break at the end', changed(inner => (inner.type === 'paragraph' ? { ...inner, content: [...inner.content!, { type: 'hardBreak' }] } : inner))],
    ['a paragraph without text that is gone', changed(inner => (inner.type === 'paragraph' && inner.content!.length === 0 ? [] : inner))],
    ['a paragraph without text that is new', { ...SENT, content: [...SENT.content, { type: 'paragraph' }] }],
    ['an emoji as its own part', changed(inner => (inner.text === 'Done ✅' ? [text('Done '), { type: 'emoji', attrs: { shortName: ':check:', text: '✅' } }] : inner))],
    ['an address as a card', changed(inner => (inner.text === 'https://acme.example/a' ? { type: 'inlineCard', attrs: { url: inner.text } } : inner))],
  ])('%s', (_, back) => {
    expect(canonicalOf(back)).toBe(canonicalOf(SENT));
    expect(adfFingerprint(back)).toBe(adfFingerprint(SENT));
  });

  test('characters that nobody sees, and a letter with its accent in one or two', () => {
    expect(canonicalOf(doc(p('cafe\u0301 a\u200Bb')))).toBe(canonicalOf(doc(p('caf\u00E9 ab'))));
  });

  test('another text, or the same in another block, is another one', () => {
    const others = [
      onText(text => text.replace('cart', 'card')), { ...SENT, content: SENT.content.slice(1) }, { ...SENT, content: [...SENT.content, p('More')] },
      changed(inner => (inner.type === 'heading' ? { ...inner, type: 'paragraph' } : inner)), changed(inner => (inner.type === 'rule' ? [] : inner)), null,
    ];
    expect(new Set([SENT, ...others].map(adfFingerprint)).size).toBe(others.length + 1);
  });

  test('a text cannot look like the mark of a block', () => {
    expect(canonicalOf(doc(p('a\nparagraph: b')))).not.toBe(canonicalOf(doc(p('a'), p('b'))));
    expect(canonicalOf(doc(node('x\nparagraph', [text('b')])))).not.toBe(canonicalOf(doc(node('x'), p('b'))));
  });
});
