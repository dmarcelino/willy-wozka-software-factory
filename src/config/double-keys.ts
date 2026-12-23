// Finds a key that one map of a YAML text holds twice: design decisions 1 and 2 of refuse-duplicate-config-keys. `Bun.YAML`
// keeps the last of two equal keys and says nothing. So each key gets a name of its own, a mark, and the text is parsed once
// more: then none is lost. What a key is, is for the parser to say. The search here only proposes, and what it did not
// understand shows as a key without a mark.

/** What is wrong with the keys of a text. */
export type KeyMistake =
  /** The key is there twice in one map, in these lines, counted from 1. `within`: the keys that lead to that map. */
  | { key: string; lines: [number, number]; within: string[] }
  /** A key is written in a form in which it cannot be checked. The key as far as it is known. */
  | { unclear: string | undefined };

/** A part of the text that can be a key: from where to where, with its quotes. */
interface Part {
  from: number;
  to: number;
  /** The commas, brackets and quotes in a key without quotes. */
  signs?: string;
}

/** A colon that can end a key: before white space, a bracket or a comma, or after a quote. */
const COLON = /:(?=[ \t\r\n,[\]{}]|$)|(?<=["'][ \t]*):/g;
/** A key in quotes at the end of a part of a line. */
const QUOTED = /(?<=^|[ \t\uFEFF,[{])(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]*$/;
/** What can stand before a key in its line: the start of a document or an entry, a question mark, a tag, an anchor. */
const BEFORE = /^[ \t\uFEFF]*(?:(?:---|[-?]|[&!][^ \t]*)[ \t]+)*/;
/** `*name`, where it can stand for a value or a key. */
const ALIAS = /(?<=^|[\s,[\]{}:])\*[^\s,[\]{}"]*[^\s,[\]{}":]/g;

/** The first mistake in the keys of a text, or undefined. `content` is what `Bun.YAML.parse` made of the text. */
export function keyMistake(text: string, content: unknown): KeyMistake | undefined {
  let prefix = 'k';
  while (text.includes(prefix)) prefix += 'q';
  const known = keysOf(content);
  const parts = possibleKeys(text, known);
  /** Each mark as the parser reads it, with what it stands for. */
  const marks = new Map<string, Part>();
  let marked = '';
  let at = 0;
  for (const [index, part] of parts.entries()) {
    const { from, to, signs = '' } = part;
    const quote = /["']/.exec(text[from]!)?.[0] ?? '';
    // With its signs: where they are no part of a key, they still part the text as before, and the mark is no key then.
    const mark = `${prefix}${index}${signs}z`;
    marks.set(mark, part);
    marked += `${text.slice(at, from)}${quote}${mark}${quote}`;
    at = to;
  }
  marked += text.slice(at);
  // An alias can bring back the name of another key, which would be its mark. So each one becomes a text that is no mark.
  const aliases: string[] = [];
  marked = marked.replace(ALIAS, alias => `${prefix}a${aliases.push(alias) - 1}z`);

  let tree: unknown;
  try {
    tree = Bun.YAML.parse(marked);
  } catch {
    return { unclear: undefined };
  }
  const lineOf = ({ from }: Part): number => text.slice(0, from).split(/\r\n|\r|\n/).length;
  const mark = new RegExp(`${prefix}(a?)(\\d+)[,[\\]{}"']*z`, 'g');
  const asWritten = (key: string): string => key.replace(mark, (_, alias, index) => (alias === '' ? text.slice(parts[index]!.from, parts[index]!.to) : aliases[index]!));

  /** `merged`: inside a merge, where another key can have taken the place of what is written. */
  const mistakeIn = (value: unknown, within: string[] = [], merged = false): KeyMistake | undefined => {
    if (typeof value !== 'object' || value === null) return undefined;
    if (Array.isArray(value)) return first(value, its => mistakeIn(its, within, merged));
    const here = new Map<string, Part>();
    // This map first: what is in a map that is there twice is not in the content.
    const own = first(Object.keys(value), key => {
      const part = marks.get(key);
      const name = part && nameOf(text.slice(part.from, part.to));
      // A name that is nowhere in the content was no key: the search took too much for one, and another can be in it.
      if (part === undefined || name === undefined || !(known.has(name) || name === '<<' || merged)) return { unclear: key === '[object Object]' ? undefined : asWritten(key) };
      const other = here.get(name);
      if (other !== undefined) return { key: name, lines: [lineOf(other), lineOf(part)], within };
      here.set(name, part);
      return undefined;
    });
    const names = [...here.keys()];
    return own ?? first(Object.values(value), (its, index) => mistakeIn(its, [...within, names[index]!], merged || names[index] === '<<'));
  };
  return mistakeIn(tree);
}

function first<T>(values: readonly T[], mistake: (value: T, index: number) => KeyMistake | undefined): KeyMistake | undefined {
  for (const [index, value] of values.entries()) {
    const found = mistake(value, index);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What can be a key, in the order of the text. In a comment or a value it does no harm: a mark there never becomes a key. */
function possibleKeys(text: string, known: ReadonlySet<string>): Part[] {
  const parts: Part[] = [];
  let after = 0;
  for (const { index: colon } of text.matchAll(COLON)) {
    const line = colon === 0 ? 0 : Math.max(text.lastIndexOf('\n', colon - 1), text.lastIndexOf('\r', colon - 1)) + 1;
    const quoted = QUOTED.exec(text.slice(line, colon));
    const whole = after > line ? undefined : wholeKey(text, line, colon, known);
    if (whole !== undefined) parts.push(whole);
    else if (quoted !== null) {
      const from = line + quoted.index;
      // A key in quotes can hold a colon itself.
      while (parts.length > 0 && parts.at(-1)!.from >= from) parts.pop();
      if (parts.length === 0 || parts.at(-1)!.to <= from) parts.push({ from, to: from + quoted[0].trimEnd().length });
    } else {
      const part = plainKey(text, Math.max(line, after), colon);
      if (part !== undefined) parts.push(part);
    }
    after = colon + 1;
  }
  return parts;
}

/**
 * The key without quotes that takes a line from its start to the colon, when it holds commas, brackets or quotes. Outside braces
 * they are a part of the key. Only the name of a key of the file is taken for one.
 */
function wholeKey(text: string, line: number, colon: number, known: ReadonlySet<string>): Part | undefined {
  const from = line + BEFORE.exec(text.slice(line, colon))![0].length;
  const key = text.slice(from, colon).replace(/[ \t]+$/, '');
  const signs = key.replace(/[^,[\]{}"']/g, '');
  if (signs === '' || /^[*&!"'[{]|[ \t]#/.test(key)) return undefined;
  const name = nameOf(key);
  return name !== undefined && known.has(name) ? { from, to: from + key.length, signs } : undefined;
}

/** The key without quotes that ends at a colon, in braces or not. Undefined when a quote or a bracket that means something could be in it. */
function plainKey(text: string, start: number, colon: number): Part | undefined {
  let from = start;
  for (const { index, 0: { length } } of text.slice(start, colon).matchAll(/[,[{]|(?<=^|[ \t])#/g)) from = start + index + length;
  from += BEFORE.exec(text.slice(from, colon))![0].length;
  // The text of a value in quotes that is still open here.
  if (/["']/.test(text[from]!)) from++;
  const key = text.slice(from, colon).replace(/[ \t]+$/, '');
  return key === '' || /^[*&!]|["'\]}]$|[\]}]/.test(key) ? undefined : { from, to: from + key.length };
}

/** The name that the parser reads from a key as it is written. */
function nameOf(written: string): string | undefined {
  try {
    const names = Object.keys(Bun.YAML.parse(`${written}: 0`) as object);
    return names.length === 1 ? names[0] : undefined;
  } catch {
    return undefined;
  }
}

/** Every key of every map. An anchor can make a map a part of itself. */
function keysOf(content: unknown): Set<string> {
  const keys = new Set<string>();
  const seen = new Set<unknown>();
  const waiting = [content];
  while (waiting.length > 0) {
    const value = waiting.pop();
    if (typeof value !== 'object' || value === null || seen.has(value)) continue;
    seen.add(value);
    if (!Array.isArray(value)) for (const key of Object.keys(value)) keys.add(key);
    waiting.push(...Object.values(value));
  }
  return keys;
}
