import { createHash } from 'node:crypto';

// Jira's document format (Atlassian Document Format), as Jira gives it for a description or a comment: a tree of nodes with a
// type, inner nodes in `content`, and text with marks. Everything in it was written by somebody, so nothing here trusts its
// shape, loads an address of it, or fails on it. The text that the factory sends is built in `src/outgoing/text.ts`.

/** A document as the factory sends it. */
export interface JiraDocument {
  version: 1;
  type: 'doc';
  content: AdfNode[];
}

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}

export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

/** Deeper than anybody writes. Of what is nested deeper only the text is read. */
const DEEPEST = 50;
/** More than this is not read. Jira itself takes about 32,000 characters. */
const MOST = 1_000_000;
const LEFT_OUT = '(The text is longer than the factory reads. The rest is left out.)';

/** The nodes that stand in a line of text. One that is not known here is a block. */
const INLINE: ReadonlySet<string> = new Set(['text', 'hardBreak', 'mention', 'emoji', 'date', 'status', 'inlineCard', 'mediaInline', 'placeholder', 'inlineExtension']);

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const typeOf = (node: Fields): string => (typeof node['type'] === 'string' ? node['type'] : '');
const attrsOf = (node: Fields): Fields => (isObject(node['attrs']) ? node['attrs'] : {});
const contentOf = (node: Fields): readonly unknown[] => (Array.isArray(node['content']) ? node['content'] : []);
/** An attribute that is text, on one line. */
const attr = (node: Fields, name: string): string => {
  const value = attrsOf(node)[name];
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
};

/** What came, as nodes. A text or a list is taken as the content of a document. */
function nodesIn(value: unknown): readonly unknown[] {
  if (typeof value === 'string') return [{ type: 'paragraph', content: [{ type: 'text', text: value }] }];
  return Array.isArray(value) ? value : isObject(value) ? (typeOf(value) === 'doc' ? contentOf(value) : [value]) : [];
}

// --- Reading for an agent ---

/**
 * Jira's document as Markdown, for an agent to read. The text in it is not escaped, so what somebody typed as Markdown reads as
 * Markdown, as in a comment on GitHub. A picture or a file is only named, and an unknown part gives only the text in it.
 */
export function markdownOf(document: unknown): string {
  const reader = new Reader();
  const text = reader.blocks(nodesIn(document), 1).join('\n');
  // Signs around the text can make it longer than what was read of it.
  return reader.full || text.length > MOST ? `${text.slice(0, MOST).replace(/[\uD800-\uDBFF]$/, '')}\n\n${LEFT_OUT}`.trimStart() : text;
}

/** What a part in a line shows when it is not text: only what its attributes say, and never an id of a person. */
function shownBy(node: Fields): string {
  switch (typeOf(node)) {
    case 'text':
      return typeof node['text'] === 'string' ? node['text'] : '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return `@${attr(node, 'text').replace(/^@/, '') || 'unknown'}`;
    case 'emoji':
      return attr(node, 'text') || attr(node, 'shortName');
    case 'status':
      return attr(node, 'text');
    case 'date':
      return dayOf(attrsOf(node)['timestamp']);
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return cardAddress(node) || '(a card without an address)';
    case 'media':
    case 'mediaInline': {
      const name = attr(node, 'alt') || attr(node, '__fileName') || attr(node, 'url');
      return name === '' ? '(a picture or file)' : `(a picture or file: ${name})`;
    }
    default:
      return '';
  }
}

function cardAddress(node: Fields): string {
  const { data } = attrsOf(node);
  return attr(node, 'url') || (isObject(data) ? [data['url'], data['@id']].find(value => typeof value === 'string')?.replace(/\s+/g, ' ').trim() ?? '' : '');
}

/** The timestamp is in milliseconds, as text. */
function dayOf(timestamp: unknown): string {
  const date = new Date(typeof timestamp === 'string' || typeof timestamp === 'number' ? Number(timestamp) : Number.NaN);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
}

/** All nodes in the order of the text. With a stack of its own, so that no depth is too much. */
function* walk(nodes: readonly unknown[]): Generator<Fields> {
  const stack: { nodes: readonly unknown[]; next: number }[] = [{ nodes, next: 0 }];
  for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
    if (top.next === top.nodes.length) {
      stack.pop();
      continue;
    }
    const node = top.nodes[top.next++];
    if (!isObject(node)) continue;
    yield node;
    if (contentOf(node).length > 0) stack.push({ nodes: contentOf(node), next: 0 });
  }
}

class Reader {
  private left = MOST;

  get full(): boolean {
    return this.left <= 0;
  }

  /** Counts a node and what it shows. Empty when there is no room for it any more. */
  private take(text: string): string {
    const taken = this.left <= 0 ? '' : text.slice(0, this.left).replace(/[\uD800-\uDBFF]$/, '');
    this.left -= text.length + 1;
    return taken;
  }

  /** Blocks as lines, with an empty line between two. What stands in no block of its own is a paragraph. */
  blocks(nodes: readonly unknown[], depth: number): string[] {
    const lines: string[] = [];
    const add = (block: readonly string[]) => {
      if (block.length === 0) return;
      if (lines.length > 0) lines.push('');
      for (const line of block) lines.push(line);
    };
    let loose: Fields[] = [];
    const flush = () => {
      if (loose.length > 0) add(linesOf(this.inline(loose)));
      loose = [];
    };
    for (const node of nodes) {
      if (this.full) break;
      if (!isObject(node)) continue;
      if (INLINE.has(typeOf(node))) {
        loose.push(node);
        continue;
      }
      flush();
      this.take('');
      add(depth > DEEPEST ? this.textIn([node]) : this.block(node, depth));
    }
    flush();
    return lines;
  }

  private block(node: Fields, depth: number): string[] {
    const content = contentOf(node);
    const blocks = () => this.blocks(content, depth + 1);
    switch (typeOf(node)) {
      case 'paragraph':
      case 'caption':
        return linesOf(this.inline(content));
      case 'heading': {
        const level = attrsOf(node)['level'];
        const text = oneLine(this.inline(content));
        return text === '' ? [] : [`${'#'.repeat(typeof level === 'number' && level >= 1 && level <= 6 ? Math.floor(level) : 1)} ${text}`];
      }
      case 'bulletList':
        return this.list(content, depth, () => '- ');
      case 'orderedList': {
        const { order } = attrsOf(node);
        const first = typeof order === 'number' && Number.isSafeInteger(order) && order >= 0 ? order : 1;
        return this.list(content, depth, i => `${first + i}. `);
      }
      case 'taskList':
        return this.list(content, depth, (_, item) => `- [${attr(item, 'state') === 'DONE' ? 'x' : ' '}] `);
      case 'decisionList':
        return this.list(content, depth, () => '- Decision: ');
      case 'blockquote':
        return quoted(blocks());
      case 'panel': {
        const kind = /^[a-z]{1,20}$/.exec(attr(node, 'panelType'))?.[0] ?? 'panel';
        return quoted([`**${kind[0]!.toUpperCase()}${kind.slice(1)}**`, '', ...blocks()]);
      }
      case 'expand':
      case 'nestedExpand': {
        const title = this.take(attr(node, 'title'));
        const inner = blocks();
        return title === '' ? inner : [`**${title}**`, ...(inner.length > 0 ? ['', ...inner] : [])];
      }
      case 'codeBlock':
        return this.code(node);
      case 'rule':
        return ['---'];
      case 'table':
        return this.table(content, depth);
      case 'media':
      case 'blockCard':
      case 'embedCard':
        return [this.take(shownBy(node))];
      case 'doc':
      case 'listItem':
      case 'mediaSingle':
      case 'mediaGroup':
      case 'layoutSection':
      case 'layoutColumn':
        return blocks();
      default:
        return this.textIn([node]);
    }
  }

  /** A list in a list of tasks or decisions is its own entry, not in the item before it. */
  private list(items: readonly unknown[], depth: number, sign: (i: number, item: Fields) => string): string[] {
    const lines: string[] = [];
    let count = 0;
    for (const item of items) {
      if (this.full) break;
      if (!isObject(item)) continue;
      this.take('');
      if (/List$/.test(typeOf(item))) {
        for (const line of depth + 1 > DEEPEST ? this.textIn([item]) : this.block(item, depth + 1)) lines.push(line === '' ? '' : `  ${line}`);
        continue;
      }
      const start = sign(count++, item);
      const indent = ' '.repeat(/^(?:- |\d+\. )/.exec(start)![0].length);
      const content = contentOf(item).filter(isObject);
      const [first = '', ...rest] = depth + 2 > DEEPEST ? this.textIn(content) : this.blocks(content, depth + 2);
      lines.push(`${start}${first}`.trimEnd());
      // A list in an item follows its text at once.
      let gap = content[0] !== undefined && content[1] !== undefined && typeOf(content[0]) === 'paragraph' && /List$/.test(typeOf(content[1]));
      for (const line of rest) {
        if (line !== '') lines.push(indent + line);
        else if (gap) gap = false;
        else lines.push('');
      }
    }
    return lines;
  }

  private code(node: Fields): string[] {
    const text = this.plain(contentOf(node));
    const language = /^[\w+#.-]{1,30}$/.exec(attr(node, 'language'))?.[0] ?? '';
    const fence = '`'.repeat(Math.max(3, longestRun(text) + 1));
    return [`${fence}${language}`, ...text.split(/\r\n?|\n/), fence];
  }

  /** Markdown has a table only with a head, so the first row is one, also when it is not in Jira. */
  private table(rows: readonly unknown[], depth: number): string[] {
    const written: string[][] = [];
    for (const row of rows) {
      if (this.full) break;
      if (!isObject(row)) continue;
      this.take('');
      written.push(contentOf(row).filter(isObject).map(cell => {
        this.take('');
        const lines = depth + 3 > DEEPEST ? this.textIn(contentOf(cell)) : this.blocks(contentOf(cell), depth + 3);
        return lines.map(line => line.trim()).filter(line => line !== '').join('<br>').replaceAll('|', '\\|');
      }));
    }
    const [head, ...body] = written;
    if (head === undefined) return [];
    const width = written.reduce((widest, { length }) => Math.max(widest, length), 1);
    const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
    return [line([...head, ...Array<string>(width - head.length).fill('')]), line(Array<string>(width).fill('---')), ...body.map(line)];
  }

  /** The text of a line, with its marks. */
  private inline(nodes: readonly unknown[]): string {
    let line = '';
    // Jira can cut one word into several nodes with the same marks.
    let open: { text: string; key: string; marks: readonly Fields[] } | undefined;
    const close = () => {
      if (open !== undefined) line += marked(open.text, open.marks);
      open = undefined;
    };
    for (const node of nodes) {
      if (this.full) break;
      if (!isObject(node)) continue;
      if (typeOf(node) === 'text') {
        const marks = Array.isArray(node['marks']) ? node['marks'].filter(isObject) : [];
        const link = marks.find(mark => typeOf(mark) === 'link');
        const key = JSON.stringify([...marks.map(typeOf), link === undefined ? '' : attr(link, 'href')]);
        const text = this.take(shownBy(node));
        if (link !== undefined) this.take(attr(link, 'href'));
        if (open?.key !== key) {
          close();
          open = { text, key, marks };
        } else open.text += text;
        continue;
      }
      close();
      // A line break is lost in the lines of `textIn`. For a part that is not known there is only the text in it.
      line += typeOf(node) === 'hardBreak' ? this.take('\n') : this.textIn([node]).join(' ');
    }
    close();
    return line;
  }

  /** The text without marks and line breaks between blocks. */
  private plain(nodes: readonly unknown[]): string {
    let text = '';
    for (const node of walk(nodes)) {
      if (this.full) break;
      text += this.take(shownBy(node));
    }
    return text;
  }

  /** Only the text, with a line for each block. */
  private textIn(nodes: readonly unknown[]): string[] {
    let text = '';
    for (const node of walk(nodes)) {
      if (this.full) break;
      if (!INLINE.has(typeOf(node))) text += '\n';
      text += this.take(shownBy(node));
    }
    return linesOf(text);
  }
}

const linesOf = (text: string): string[] => text.split(/\r\n?|\n/).map(line => line.trimEnd()).filter(line => line !== '');
const oneLine = (text: string): string => linesOf(text).map(line => line.trim()).join(' ');
const quoted = (lines: readonly string[]): string[] => lines.map(line => `> ${line}`.trimEnd());
const longestRun = (text: string): number => (text.match(/`+/g) ?? []).reduce((longest, { length }) => Math.max(longest, length), 0);

const SIGNS: Readonly<Record<string, string>> = { strong: '**', em: '*', strike: '~~' };

function marked(text: string, marks: readonly Fields[]): string {
  const inner = text.trim();
  if (inner === '') return text;
  const begin = text.length - text.trimStart().length;
  let result = inner;
  if (marks.some(mark => typeOf(mark) === 'code')) {
    const fence = '`'.repeat(longestRun(inner) + 1);
    const gap = /^`|`$/.test(inner) ? ' ' : '';
    result = `${fence}${gap}${inner}${gap}${fence}`;
  }
  for (const sign of new Set(marks.map(mark => (Object.hasOwn(SIGNS, typeOf(mark)) ? SIGNS[typeOf(mark)]! : '')))) result = `${sign}${result}${sign}`;
  const link = marks.find(mark => typeOf(mark) === 'link');
  const address = link === undefined ? '' : attr(link, 'href').replace(/[\s<>]/g, encodeURIComponent);
  if (address !== '' && address !== inner) result = `[${result}](<${address}>)`;
  return text.slice(0, begin) + result + text.slice(begin + inner.length);
}

// --- Knowing a text again ---

/**
 * The text of a document with a mark for each block, to know a comment of the factory again when Jira gives it back. The same for
 * the document as it was sent and as Jira stores it, when Jira only
 *
 * - adds, drops or changes attributes and marks, such as `localId` or `layout`, or puts fields in another order,
 * - cuts a text in several nodes or joins them,
 * - changes white space, or leaves it out at the start or the end of a block, or a line break at its end,
 * - leaves out a paragraph without text, or a character that cannot be seen, or writes a letter with its accent as one character,
 * - makes an emoji in the text a part of its own that holds the emoji, or an address in the text a card with this address.
 *
 * `test/jira-adf.test.ts` tries each of these. There is no real Jira to try it with yet, so this list is what could happen, not what
 * was seen, and a change that is not on it gives another text.
 */
export function canonicalOf(document: unknown): string {
  const lines: string[] = [];
  let [block, text] = ['', ''];
  const close = () => {
    const words = text.normalize('NFC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/\s+/g, ' ').trim();
    if (words !== '' || (block !== '' && block !== 'paragraph')) lines.push(`${block}: ${words}`);
    text = '';
  };
  for (const node of walk(nodesIn(document))) {
    if (INLINE.has(typeOf(node))) {
      text += shownBy(node);
      continue;
    }
    close();
    block = JSON.stringify(typeOf(node)).slice(1, -1);
    text = shownBy(node);
  }
  close();
  return lines.join('\n');
}

/** SHA-256 of the canonical text, in hex: the fingerprint of an announced comment. */
export const adfFingerprint = (document: unknown): string => createHash('sha256').update(canonicalOf(document)).digest('hex');
