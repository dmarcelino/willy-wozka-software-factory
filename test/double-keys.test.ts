// The search for a key that a map holds twice (spec machine-configuration, "A key that is there twice is refused" and the two after it).
import { describe, expect, test } from 'bun:test';
import { keyMistake } from '../src/config/double-keys.ts';

const mistake = (text: string) => keyMistake(text, Bun.YAML.parse(text));

describe('a key that is there twice is found, with its lines', () => {
  const cases: [string, string, string, [number, number]][] = [
    ['at the top', 'interval: 30\n# more\ninterval: 60\n', 'interval', [1, 3]],
    ['in a project', 'projects:\n  - repo: x\n    people: [a]\n    status: { review: QA }\n    people: [b]\n', 'people', [3, 5]],
    ['in a list entry', 'projects:\n  - repo: x\n    repo: y\n', 'repo', [2, 3]],
    ['in an entry of a list in a list', '- - a: 1\n    a: 2\n', 'a', [1, 2]],
    ['with a dash alone', 'projects:\n  -\n    repo: x\n    repo: y\n', 'repo', [3, 4]],
    ['in braces', 'limits: { runs: { hour: 5 }, runs: { hour: 9 } }\n', 'runs', [1, 1]],
    ['in braces over lines', 'limits: {\n  runs: 1,\n  runs: 2\n}\n', 'runs', [2, 3]],
    ['in braces in a list', 'a: [{ b: 1 }, { c: 1, d: 2, c: 3 }]\n', 'c', [1, 1]],
    ['in JSON on one line', '{"projects":[{"repo":"x"}],"limits":{"runs":{"hour":1},"runs":{"hour":2}}}', 'runs', [1, 1]],
    ['in JSON over lines', '{\n  "a": {\n    "b": 1,\n    "b": 2\n  }\n}\n', 'b', [3, 4]],
    ['with Windows line ends', 'a: 1\r\nb:\r\n  c: 1\r\n  c: 2\r\n', 'c', [3, 4]],
    ['with old line ends', 'a: 1\rb: 2\ra: 3\r', 'a', [1, 3]],
    ['after a byte order mark', '\uFEFFa: 1\na: 2\n', 'a', [1, 2]],
    ['after a byte order mark, in quotes', '\uFEFF"a": 1\na: 2\n', 'a', [1, 2]],
    ['with and without double quotes', 'interval: 30\n"interval": 60\n', 'interval', [1, 2]],
    ['with and without single quotes', "'interval': 30\ninterval: 60\n", 'interval', [1, 2]],
    ['with an escape in quotes', '"\\u0061": 1\na: 2\n', 'a', [1, 2]],
    ['a merge', 'x: &x { a: 1 }\ny: &y { b: 2 }\nz:\n  <<: *x\n  <<: *y\n', '<<', [4, 5]],
    ['with a space before the colon', 'a : 1\na: 2\n', 'a', [1, 2]],
    ['a number in two forms', '1: a\n0x1: b\n', '1', [1, 2]],
    ['a name that objects have', '__proto__: 1\n__proto__: 2\n', '__proto__', [1, 2]],
    ['with a tag', '!!str a: 1\na: 2\n', 'a', [1, 2]],
    ['with an anchor', '&k a: 1\na: 2\n', 'a', [1, 2]],
    ['with a colon in it', '"a: b": 1\n"a: b": 2\n', 'a: b', [1, 2]],
    ['with an apostrophe in it', "it's: 1\nit's: 2\n", "it's", [1, 2]],
    ['with a comma and brackets in it', 'x:\n  Points (a, b): 1\n  "Points (a, b)": 2\n', 'Points (a, b)', [2, 3]],
    ['in a list entry, with a bracket in it', '- a[b: 1\n  a[b: 2\n', 'a[b', [1, 2]],
    ['beside a key with a comma', 'a, b: 1\nb: 2\nb: 3\n', 'b', [2, 3]],
    ['in a second document', 'a: 1\n---\nb: 1\nb: 2\n', 'b', [3, 4]],
    ['beside comments with quotes', "# don't\na: 1 # it's 'b': 2\na: 2\n", 'a', [2, 3]],
    ['three times', 'a: 1\na: 2\na: 3\n', 'a', [1, 2]],
    // What the first one held is nowhere in what the parser gives.
    ['a map with keys of its own', 'apps:\n  acme: { id: 1 }\napps:\n  other: 2\n', 'apps', [1, 3]],
  ];
  for (const [name, text, key, lines] of cases) test(name, () => expect(mistake(text)).toMatchObject({ key, lines }));
});

describe('what is no double key passes', () => {
  const cases: [string, string][] = [
    ['the same key in two maps', 'projects:\n  - repo: x\n    people: [a]\n  - repo: y\n    people: [b]\nlimits:\n  runs: { hour: 1 }\n  comments: { hour: 1 }\n'],
    ['a map in a map with its name', 'a: { a: { a: 1 } }\n'],
    ['in a comment', 'interval: 30 # interval: 60\n# interval: 90\n'],
    ['an apostrophe in a comment', "# don't\na: it's\nb: it's\n# 'a': 1\n"],
    ['in quotes', 'a: "x: 1, x: 2"\nb: \'{ y: 1, y: 2 }\'\nc: ["a: 1", "a: 1"]\n'],
    ['quotes in quotes', `{"a":"\\", 'b\\": c","b":"say \\"hi\\": now","c":'"a": 1'}`],
    ['in a text over several lines', 'a: |\n  interval: 1\n  interval: 2\nb: >-\n  a: 1\n  a: 2\ninterval: 30\n'],
    ['in quotes over several lines', 'a: "one,\n  b: two,\n  b: three"\n'],
    ['in a list', 'a:\n  - "a: 1"\n  - "a: 1"\n'],
    ['an address', 'a: http://x\nb: http://x\n'],
    ['a merged value that is overridden', 'a: &a { x: 1 }\nb:\n  <<: *a\n  x: 2\n'],
    ['a merge of two maps with the same key', 'a: &a { x: 1 }\nb: &b { x: 2 }\nc:\n  <<: [*a, *b]\n'],
    ['a map that is written in the merge, and overridden', 'a:\n  <<: { x: { y: 1 } }\n  x: 2\n'],
    ['an anchor that is used twice', 'a: &a { x: 1 }\nb: *a\nc: [*a, *a]\n'],
    ['an anchor on a key', 'a:\n  - &k b: 1\n    c: *k\n'],
    ['a map that holds itself', 'a: &a\n  b: *a\n'],
    ['a star in a text', 'a: "see *x"\nb: 2 *x\n'],
    ['a quoted key with a colon, a comma and a hash', '"a: b, c # d": 1\nc: 2\n'],
    ['keys without quotes that hold a comma, brackets or a last quote', 'Points (a, b): 1\na[b: 1\na]b: 1\na{b}: 1\n5": 1\nit\'s \'x\': 1\nl:\n  - c, d: 1\n    d: 2\n'],
    ['quotes in a value beside keys', '{ a: 5 " , b: 1, c: 2 }\n'],
    ['text that looks like a mark', 'k0z: 1\nkq: "kqk0z"\nk1z: 2\n'],
    ['tabs before values', 'a:\t1\nb:\t2\n'],
    ['the markers of a document', '---\na: 1\n...\n'],
    ['an empty file', ''],
    ['only comments', '# a: 1\n# a: 2\n'],
  ];
  for (const [name, text] of cases) test(name, () => expect(mistake(text)).toBeUndefined());
});

describe('a form in which a key cannot be checked is said', () => {
  const cases: [string, string, string | undefined][] = [
    ['a question mark', 'people: [a]\n? people\n: [b]\n', 'people'],
    ['a question mark alone', '? people\n: [b]\n', 'people'],
    ['an alias', 'x: &name people\ny:\n  people: [a]\n  *name : [b]\n', '*name'],
    // Without its own name for an alias, the mark of the first `people` would be the key of both, and one would be lost.
    ['escape: an alias of the key beside it', 'x:\n  &name people: [a]\n  *name : [b]\n', '*name'],
    ['escape: the same in braces, with the anchor in another line', 'x: {&name\n  people: [a], *name : [b]}\n', '*name'],
    ['escape: the same after a question mark', 'x:\n  &name people: [a]\n  ? *name\n  : [b]\n', '*name'],
    ['a key without a value', '{people}', 'people'],
    // `x, k` is a key elsewhere. Here it is two, and the second `k` must not be taken for a part of it.
    ['escape: two keys in braces that look like one with a comma', 'x, k: 1\ny: { k: 1,\n  x, k: 2 }\n', undefined],
    ['escape: the end of a text in quotes that looks like a key', '5": 1\ny: {"k\n  5": 1, k: 2}\n', undefined],
    ['a key over two lines', '{ a\n  b: 1 }\n', 'a b'],
    ['a map as a key', '? { a: 1 }\n: 2\n', undefined],
    // The part in quotes looks like one key, and two are in it.
    ['escape: keys between two quotes that belong to nothing', '{ a: 1, 5 " , k: 1, k: 2, b": 3 }\n', undefined],
  ];
  for (const [name, text, key] of cases) {
    test(name, () => {
      const found = mistake(text);
      expect(found).toHaveProperty('unclear');
      if (key !== undefined) expect(found).toEqual({ unclear: key });
    });
  }

  test('control: the parser accepts each of them, and keeps the last of two', () => {
    for (const [, text] of cases) expect(() => Bun.YAML.parse(text)).not.toThrow();
    expect(Bun.YAML.parse(cases[3]![1])).toEqual({ x: { people: ['b'] } });
  });
});

describe('random files', () => {
  const PLAIN = ['Points (a, b)', 'a[b', 'a{b}', '5"'];
  const KEYS = ['repo', 'people', 'acme', 'acme.atlassian.net', '123', 'null', 'a b', "it's", 'x:y', 'a: b', 'a, b', '# c', '"q"', '{x', '- a', '&a', '*a', 'é', ...PLAIN];
  const VALUES = [
    1, true, null, '', 'a: b', '{x: 1, x: 2}', "don't", '# no', 'line\nb: 1\nb: 2', 'https://x', '- a: 1', '"q": 1', 'k: "v', '*a', '&b c: 1', '[a: 1]', '<<: 1', `'b": c`, `", 'b": c`, 'say "hi": x', "say 'hi': x", '\\": x', 'a # b: c',
  ];
  const lines = (value: unknown): string => Bun.YAML.stringify(value, null, 2)!;
  const FORMS: Record<string, (value: unknown) => string> = {
    lines,
    braces: value => Bun.YAML.stringify(value)!,
    json: value => JSON.stringify(value),
    jsonOverLines: value => JSON.stringify(value, null, 2),
    // Each key without quotes, where YAML allows it.
    plainKeys: value => PLAIN.reduce((text, key) => text.replaceAll(new RegExp(`^( *(?:- )*)(?:"${RegExp.escape(key)}"|'${RegExp.escape(key)}'|${RegExp.escape(JSON.stringify(key))})(?=:)`, 'gm'), (_, before) => `${before}${key}`), lines(value)),
    windows: value => lines(value).replaceAll('\n', '\r\n'),
  };

  /** The same contents for the same seed. */
  function contents(seed: number, count: number) {
    let state = seed;
    const below = (limit: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >> 8) % limit;
    };
    const made = (depth: number): unknown => {
      const kind = depth > 3 ? 0 : below(3);
      if (kind === 0) return VALUES[below(VALUES.length)];
      if (kind === 1) return Array.from({ length: below(4) }, () => made(depth + 1));
      return Object.fromEntries(Array.from({ length: below(5) }, () => [KEYS[below(KEYS.length)], made(depth + 1)]));
    };
    const all = Array.from({ length: count }, () => ({ projects: made(0), limits: made(0), apps: made(0) }));
    return { all, below };
  }

  /** The content with two keys more in one of its maps, and whether that map is the top. */
  function planted(content: object, below: (limit: number) => number): { content: unknown; top: boolean } {
    const copy = structuredClone(content);
    const maps: Record<string, unknown>[] = [];
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if (!Array.isArray(value)) maps.push(value as Record<string, unknown>);
      Object.values(value).forEach(visit);
    };
    visit(copy);
    const at = below(maps.length);
    Object.assign(maps[at]!, { planted_1: 1, planted_2: 2 });
    return { content: copy, top: at === 0 };
  }

  /** How many files a check refuses wrongly, and how many planted keys it misses, with the first of each. */
  function tried(check: (text: string) => ReturnType<typeof mistake>) {
    const { all, below } = contents(23, 1500);
    const [refused, missed]: [string[], string[]] = [[], []];
    let files = 0;
    let deep = 0;
    for (const content of all) {
      const twice = planted(content, below);
      for (const write of Object.values(FORMS)) {
        const text = write(content);
        expect(Bun.YAML.parse(text)).toEqual(content);
        files++;
        if (check(text) !== undefined) refused.push(text);
        const double = write(twice.content).replace('planted_2', 'planted_1');
        const found = check(double);
        const at = (from: number): number => double.slice(0, double.indexOf('planted_1', from)).split('\n').length;
        const first = double.indexOf('planted_1');
        if (!(found !== undefined && 'key' in found && found.key === 'planted_1' && Bun.deepEquals(found.lines, [at(0), at(first + 1)]))) missed.push(double);
        if (!twice.top) deep++;
      }
    }
    return { files, deep, refused, missed };
  }

  test('no valid file is refused, and every double key is found with its lines', () => {
    const { files, deep, refused, missed } = tried(mistake);
    expect(files).toBe(9000);
    expect(deep).toBeGreaterThan(1000);
    expect(refused.slice(0, 1)).toEqual([]);
    expect(missed.slice(0, 1)).toEqual([]);
  });

  test('control: a check of the top level alone misses the others', () => {
    // As it was before: only a key whose map is the whole file.
    const topOnly = (text: string): ReturnType<typeof mistake> => {
      const found = mistake(text);
      const top = Object.keys(Bun.YAML.parse(text) as object);
      return found !== undefined && 'key' in found && !top.includes(found.key) ? undefined : found;
    };
    const { deep, refused, missed } = tried(topOnly);
    expect(refused).toEqual([]);
    expect(missed).toHaveLength(deep);
  });
});
