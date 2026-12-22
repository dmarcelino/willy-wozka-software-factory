// Changes the text of `config.yaml` for a changed value, and leaves everything else as it was: design decision D7 of
// mcp-server-and-commands. Only lines are replaced, and nothing is taken for right until the new text, read again, means
// exactly what was wanted. So this needs no parser that keeps comments: a file in another style only loses more of its
// form, or is refused.

export type Content = Record<string, unknown>;

/** A key of a map at the start of a line, plain or in quotes. */
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"{}[\],&*!|>%@`-][^#]*?|-[^\s#][^#]*?)\s*:(?=\s|$)/;

export const isMap = (value: unknown): value is Content => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A copy in which nothing is there twice: what an anchor names stands at each place by itself. */
export function copyOf<T>(value: T): T {
  if (Array.isArray(value)) return value.map(copyOf) as T;
  return isMap(value) ? (Object.fromEntries(Object.entries(value).map(([key, its]) => [key, copyOf(its)])) as T) : value;
}

const same = (one: unknown, other: unknown): boolean => Bun.deepEquals(one, other, true);
const withoutMark = (text: string): string => text.replace(/^\uFEFF/, '');
/** Empty, or only a comment. */
const saysNothing = (line: string): boolean => /^\s*(?:#.*)?$/.test(line.trimEnd());
const asWritten = (value: unknown): string => Bun.YAML.stringify(value, null, 2)!;

function keyOf(line: string): string | undefined {
  const found = KEY.exec(line);
  return found === null ? undefined : read(found[1]!);
}

function read(key: string): string | undefined {
  try {
    return String(Bun.YAML.parse(key));
  } catch {
    return undefined;
  }
}

/** A key of the file that is there twice. `Bun.YAML` takes the last one and says nothing, so a reader could go by the first. */
export function keyThereTwice(text: string): string | undefined {
  const keys = topKeys(withoutMark(text));
  return keys.find((key, index) => keys.indexOf(key) !== index);
}

function topKeys(text: string): string[] {
  const lines = text.split('\n');
  const first = lines.find(line => !saysNothing(line) && !/^(?:---|%)/.test(line)) ?? '';
  if (!first.trimStart().startsWith('{')) return lines.map(keyOf).filter(key => key !== undefined);
  // A map in braces, such as JSON: the keys between its own commas.
  const keys: string[] = [];
  let [depth, token, before] = [0, '', false];
  for (let at = text.indexOf('{'); at < text.length; at++) {
    const character = text[at]!;
    if (character === '"' || character === "'") {
      let end = at + 1;
      while (end < text.length && text[end] !== character) end += character === '"' && text[end] === '\\' ? 2 : 1;
      token += text.slice(at, end + 1);
      at = end;
    } else if (character === '#' && /\s/.test(text[at - 1] ?? ' ')) {
      while (at < text.length && text[at] !== '\n') at++;
    } else if ('{['.includes(character)) {
      if (++depth === 1) [token, before] = ['', true];
    } else if ('}]'.includes(character)) {
      if (--depth === 0) break;
    } else if (depth === 1 && character === ',') [token, before] = ['', true];
    else if (depth === 1 && character === ':' && before && (/[\s{["']/.test(text[at + 1] ?? ' ') || /["']\s*$/.test(token))) {
      const key = read(token.trim());
      if (key !== undefined) keys.push(key);
      before = false;
    } else if (depth === 1) token += character;
  }
  return keys;
}

/**
 * The text that means `after`, made from the text that means `before`. First only the lines of the changed entry of
 * `projects` or of the changed key are replaced, then the whole key, then everything. Undefined when none of them reads
 * back as wanted.
 */
export function editText(text: string, before: Content, after: Content): string | undefined {
  const means = (made: string): boolean => {
    try {
      return same(Bun.YAML.parse(made), after);
    } catch {
      return false;
    }
  };
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const ways = [() => replaced(withoutMark(text), before, after, true), () => replaced(withoutMark(text), before, after, false), () => `${asWritten(after)}\n`];
  for (const way of ways) {
    const made = `${mark}${way()}`;
    if (means(made)) return made;
  }
  return undefined;
}

function replaced(text: string, before: Content, after: Content, byEntry: boolean): string {
  const lines = text.split('\n');
  const end = lines.filter(line => line.endsWith('\r')).length * 2 > lines.length ? '\r' : '';
  const written = (value: unknown, indent = ''): string[] => asWritten(value).split('\n').map(line => (line === '' ? line : `${indent}${line}`) + end);
  const nextKey = (line: string): boolean => /^[^\s#\-\]}]/.test(line) || line.startsWith('---');
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (same(before[key], after[key])) continue;
    const at = lines.findIndex(line => keyOf(line) === key);
    const value = after[key];
    if (at < 0) {
      if (value === undefined) continue;
      // Before the line that ends a document, when there is one.
      const over = lines.findIndex(line => line.trimEnd() === '...');
      let last = over < 0 ? lines.length : over;
      while (last > 0 && lines[last - 1]!.trim() === '') last--;
      lines.splice(last, 0, ...written({ [key]: value }));
      if (lines.at(-1) !== '') lines.push('');
      continue;
    }
    const to = endOfBlock(lines, at, lines.length, nextKey);
    if (value === undefined) lines.splice(at, to - at);
    else if (!(byEntry && key === 'projects' && replaceEntries(lines, at, to, before[key], value, written))) lines.splice(at, to - at, ...written({ [key]: value }));
  }
  return lines.join('\n');
}

/** Where the block that begins at `from` ends. Comments and empty lines at its end belong to what comes next. */
function endOfBlock(lines: readonly string[], from: number, limit: number, isNext: (line: string) => boolean): number {
  let to = from + 1;
  while (to < limit && !isNext(lines[to]!)) to++;
  while (to > from + 1 && saysNothing(lines[to - 1]!)) to--;
  return to;
}

/** Replaces, adds or removes single entries of a list whose key is at `at`. False when its entries are not found by their lines. */
function replaceEntries(lines: string[], at: number, to: number, before: unknown, after: unknown, written: (value: unknown, indent: string) => string[]): boolean {
  if (!Array.isArray(before) || !Array.isArray(after) || after.length === 0) return false;
  const first = lines.slice(at + 1, to).find(line => !saysNothing(line));
  const indent = /^( *)-(?=\s|$)/.exec(first ?? '')?.[1];
  if (indent === undefined) return false;
  const isEntry = (line: string): boolean => line.startsWith(`${indent}- `) || line.trimEnd() === `${indent}-`;
  const blocks = lines.flatMap((line, index) => (index > at && index < to && isEntry(line) ? [[index, endOfBlock(lines, index, to, isEntry)] as const] : []));
  if (blocks.length !== before.length) return false;
  if (after.length === before.length + 1) lines.splice(blocks.at(-1)![1], 0, ...written([after.at(-1)], indent));
  else if (after.length === before.length - 1) {
    const gone = before.findIndex((entry, index) => !same(entry, after[index]));
    lines.splice(blocks[gone]![0], blocks[gone]![1] - blocks[gone]![0]);
  } else if (after.length === before.length) {
    // From the last on, so that the lines before keep their numbers.
    for (let index = before.length - 1; index >= 0; index--) {
      const [start, end] = blocks[index]!;
      if (!same(before[index], after[index])) lines.splice(start, end - start, ...written([after[index]], indent));
    }
  } else return false;
  return true;
}

/** How many lines around a change are shown. */
const AROUND = 3;

/** The difference of two texts by line, with `-` and `+`, a few lines around each change, and `...` where lines were left out. */
export function lineDifference(before: string, after: string): string[] {
  const [old, now] = [before, after].map(text => (text === '' ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/))) as [string[], string[]];
  // The length of the longest common part from each pair of lines on. The file is small.
  const common = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let j = now.length - 1; j >= 0; j--) common[i]![j] = old[i] === now[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  const all: string[] = [];
  let [i, j] = [0, 0];
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) all.push(` ${old[i++]}`, ...(j++, []));
    else if (i < old.length && (j === now.length || common[i + 1]![j]! >= common[i]![j + 1]!)) all.push(`-${old[i++]}`);
    else all.push(`+${now[j++]}`);
  }
  const near = all.map((_, index) => all.slice(Math.max(0, index - AROUND), index + AROUND + 1).some(line => !line.startsWith(' ')));
  return all.flatMap((line, index) => (near[index] ? [line] : near[index - 1] === true || index === 0 ? [' ...'] : []));
}
