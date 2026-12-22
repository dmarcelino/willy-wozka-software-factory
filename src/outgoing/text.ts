import type { Ref } from '../state/tickets.ts';
import { visible } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { firstOf, isInline, type Part, partsOf, textPart } from './parts.ts';

// What happens to each part of a text, and why: docs/github.md, and decision 5 in the design of the OpenSpec change
// host-steps. In short: a text is taken apart and written anew in a simple form, and nothing of it is copied through.

const TITLE_LIMIT = 200;
/** GitHub does not say what it takes. Its known limit is 65,536 characters. */
const TEXT_LIMIT = 60_000;
/** More than this of a text is not even read. */
const READ_LIMIT = 1_000_000;
const CUT = 'The text was longer than the factory posts, and was cut here.';
const MARK = 'This pull request was opened by the Willy Wozka software factory.';

/** Cannot be seen, and keeps two characters apart. */
const APART = '\u200B';

/**
 * A text that can be posted. Only the functions here make one, so a function that takes this type cannot be given
 * the text of an agent as it is.
 */
export class Outgoing<Kind extends 'text' | 'title' | 'message' = 'text' | 'title' | 'message'> {
  /** Without a private part, any object with the same fields would do. */
  declare private readonly cleaned: true;

  private constructor(
    readonly kind: Kind,
    readonly text: string,
    /** Every form in which a secret could be in it: as it came, as a reader sees it, and as it is sent. */
    readonly forms: readonly string[]
  ) {}

  /** A comment. `repo` is where it is posted. */
  static comment(text: string, repo: string): Outgoing<'text'> {
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT);
    return new Outgoing('text', written, [text, shown, written]);
  }

  /**
   * The description of a pull request, with what the factory itself says below it. `spec` is the number of the ticket's
   * spec pull request in the same repo, which it links.
   */
  static pullRequest(text: string, repo: string, ticket: Ref, spec?: string | undefined): Outgoing<'text'> {
    if (spec !== undefined && !/^[1-9]\d*$/.test(spec)) throw new Error(`"${spec}" is not the number of a pull request`);
    const own = `\n\n---\n\n${MARK}\n\n${linkTo(ticket, repo)}${spec === undefined ? '' : `\n\nSpec: #${spec}`}`;
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The description of the code pull request of a developer's spec: below it the factory's mark and, for a spec pull
   * request, `Spec: #n`, which links it without closing it. No closing words: the ticket is no issue, and the agent's are
   * broken as in every text.
   */
  static developerPullRequest(text: string, repo: string, spec?: string | undefined): Outgoing<'text'> {
    if (spec !== undefined && !/^[1-9]\d*$/.test(spec)) throw new Error(`"${spec}" is not the number of a pull request`);
    const own = `\n\n---\n\n${MARK}${spec === undefined ? '' : `\n\nSpec: #${spec}`}`;
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The description of a story's spec pull request: what the factory says below it links the ticket without closing
   * it, and says how to approve. `label` is the approval label of the machine configuration.
   */
  static specPullRequest(text: string, repo: string, ticket: Ref, label: string): Outgoing<'text'> {
    const own =
      `\n\n---\n\n${MARK}\n\n${forTicket(ticket, repo)}. This pull request holds only the spec. ` +
      `To start the build, add the label \`${visible(label).replace(/`/g, '')}\` or comment \`approved\`. To ask for changes, comment here. ` +
      'The factory closes it without a merge once the code pull request is open.';
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  static title(text: string): Outgoing<'title'> {
    const line = readable(text.slice(0, READ_LIMIT)).replace(/\s+/g, ' ').trim();
    const harmless = apart(line);
    const written = harmless.length <= TITLE_LIMIT ? harmless : `${whole(harmless.slice(0, TITLE_LIMIT - 1))}…`;
    return new Outgoing('title', written, [text, line, written]);
  }

  /** The message of a commit. It is no Markdown. The first line is the subject. */
  static message(text: string): Outgoing<'message'> {
    const [first = '', ...rest] = readable(text.slice(0, READ_LIMIT)).trim().split('\n');
    const subject = Outgoing.title(first).text;
    const lines = [subject, '', ...rest.filter(line => !NAMES_SOMEBODY.test(line))].map(line => line.trimEnd());
    // All lines at once, because a closing word and its issue can be on two.
    let written = apart(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
    if (written.length > TEXT_LIMIT || text.length > READ_LIMIT) written = `${whole(written.slice(0, TEXT_LIMIT - CUT.length - 2)).trimEnd()}\n\n${CUT}`;
    return new Outgoing('message', written, [text, readable(text.slice(0, READ_LIMIT)), written]);
  }
}

/** Lines with which a commit names another author or somebody who agreed. */
const NAMES_SOMEBODY = /^[\s>*-]*(?:[a-z]+(?:-[a-z]+)*-by|on-behalf-of)\s*:/i;

/** For an issue on GitHub, this closes it when the pull request is merged into the default branch. */
function linkTo({ tracker, key }: Ref, repo: string): string {
  if (!tracker.includes('/')) return `Ticket: ${escaped(key)}`;
  const [, owner, name] = checkedRepo(tracker).split('/');
  if (!/^[1-9]\d*$/.test(key)) throw new Error(`"${key}" is not the number of an issue`);
  return `Closes ${tracker.toLowerCase() === repo.toLowerCase() ? '' : `${owner}/${name}`}#${key}`;
}

/** Names the ticket without a closing word, so that merging the pull request closes nothing. */
function forTicket({ tracker, key }: Ref, repo: string): string {
  if (!tracker.includes('/')) return `For ticket ${escaped(key)}`;
  const [, owner, name] = checkedRepo(tracker).split('/');
  if (!/^[1-9]\d*$/.test(key)) throw new Error(`"${key}" is not the number of an issue`);
  return `For ${tracker.toLowerCase() === repo.toLowerCase() ? '' : `${owner}/${name}`}#${key}`;
}

function rewrite(text: string, repo: string, limit: number): { written: string; shown: string } {
  const parts = withLinks(partsOf(text.slice(0, READ_LIMIT)));
  const writer = new Writer(checkedRepo(repo));
  let result = writer.write(firstOf(parts, limit + 1));
  if (text.length <= READ_LIMIT && result.written.length <= limit && sizeOf(parts) <= limit + 1) return result;
  // The most of it that fits. Whatever is open at that point is closed, because it is written from its parts.
  const room = limit - CUT.length - 4;
  let [fits, tooMuch] = [0, limit + 2];
  while (tooMuch - fits > 1) {
    const size = Math.floor((fits + tooMuch) / 2);
    const tried = writer.write(firstOf(parts, size));
    if (tried.written.length <= room) [fits, result] = [size, tried];
    else tooMuch = size;
  }
  if (fits === 0) result = { written: '', shown: '' };
  return { written: `${result.written}\n\n*${CUT}*`.trimStart(), shown: result.shown };
}

const sizeOf = (parts: readonly Part[]): number => parts.reduce((sum, { kind, text, parts }) => sum + (kind === 'text' ? Math.max(text.length, 1) : 1 + sizeOf(parts)), 0);

// --- Characters ---

/** Without what cannot be shown, and with what could mislead as its code. Emoji stay, also those of several characters. */
function readable(text: string): string {
  const plain = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}--[\n\t]]/gv, '')
    .replace(/\p{Zs}/gu, ' ');
  return plain
    .split(/(\p{RGI_Emoji}|(?<=[@\/#\[sS\-])\u200B)/v)
    .map((piece, i) => (i % 2 === 1 ? piece : visible(piece)))
    .join('');
}

/** A text that was cut can end in the middle of a character. */
const whole = (text: string): string => text.replace(/[\uD800-\uDBFF]$/, '');

/** Also at the end of a longer word: what is before it can be a sign that is only there once the text is written. */
const CLOSING = String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|duplicate\s{1,20}of)[^\p{L}\p{N}]{0,50}?`;
const ISSUE_PAGE = String.raw`https?:\/\/(?:www\.)?github\.com\/[\w.\-]{1,100}\/[\w.\-]{1,100}\/(?:issues|pull|discussions)\/`;

/** Each matches up to the place where something is put in between. */
const ADDRESSES: readonly RegExp[] = [
  // A person, a team or a bot.
  /@(?=[\p{L}\p{N}])/gu,
  // A command for a bot.
  /^[ \t>*_~+\-]*\/(?=\p{L})/gmu,
  // An issue that would be closed, or marked as a duplicate.
  new RegExp(String.raw`${CLOSING}(?:#|GH-|[\w.\-]{1,100}\/[\w.\-]{1,100}#|${ISSUE_PAGE})(?=\d)`, 'giu'),
  // What makes CI leave out a commit.
  /\[(?=(?:skip ci|ci skip|no ci|skip actions|actions skip)\])/gi,
  /skip-checks(?=\s*:)/gi,
];

/** The places in a text where a word that other programs act on has to be broken. */
function placesIn(text: string): number[] {
  const places = ADDRESSES.flatMap(pattern => [...text.matchAll(pattern)].map(match => match.index + match[0].length));
  return [...new Set(places)].sort((a, b) => a - b);
}

/** The same text for a reader. Other programs do not find what they act on, also when they read it as it was sent. */
function apart(text: string, places = placesIn(text)): string {
  let [result, from] = ['', 0];
  for (const place of places) {
    result += text.slice(from, place) + APART;
    from = place;
  }
  return result + text.slice(from);
}

/** Every character with a meaning in Markdown or HTML. At the start of a line there are more: see `lineStart`. */
const escaped = (text: string): string => text.replace(/[\\`*_[\]<>&|~$#]/g, '\\$&');

/** A line of text that cannot begin a list, a rule or a block of code. */
const lineStart = (line: string): string => line.trimStart().replace(/^[-+=]/, '\\$&').replace(/^(\d+)([.)])/, '$1\\$2');

// --- Addresses ---

const CLOSING_INSIDE = new RegExp(`(${CLOSING}#)(\\d)`, 'giu');
const encoded = (address: string): string =>
  address.replace(/[@`|$<>\\*\p{C}\p{Z}]/gu, character => encodeURIComponent(character).replace('*', '%2A')).replace(CLOSING_INSIDE, '$1%3$2');

/** An address for a link as it can be written, or undefined for one that is not for the web or for mail. */
function linkAddress(address: string): string | undefined {
  const wanted = /^www\./i.test(address) ? `http://${address}` : /^[^\s:\/@]+@[^\s:\/@]+$/.test(address) ? `mailto:${address}` : address;
  const url = URL.canParse(wanted) ? new URL(wanted) : undefined;
  // `//example.com` and the like have no meaning of their own.
  if (url === undefined || !/^(?:https?|mailto):/i.test(wanted)) return undefined;
  if (!['https:', 'http:', 'mailto:'].includes(url.protocol) || url.username !== '' || url.password !== '') return undefined;
  return encoded(url.href);
}

const BARE = /(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)[^\s<>"]+/giu;

/**
 * Makes links of the addresses that the parser leaves in a sentence, such as those with a port or an `@`. GitHub finds
 * them by itself, but in the text as it is sent, and there some of their characters are escaped.
 */
function withLinks(parts: readonly Part[]): Part[] {
  return parts.flatMap(part => {
    if (['link', 'image', 'code', 'codespan', 'html'].includes(part.kind)) return [part];
    if (part.kind !== 'text') return [{ ...part, parts: withLinks(part.parts) }];
    const found: Part[] = [];
    let from = 0;
    for (const { 0: match, index } of part.text.matchAll(BARE)) {
      const address = withoutEnd(match);
      if (linkAddress(address) === undefined) continue;
      if (index > from) found.push(textPart(part.text.slice(from, index)));
      found.push({ kind: 'link', text: '', parts: [textPart(address)], address });
      from = index + address.length;
    }
    return from === 0 ? [part] : [...found, ...(from < part.text.length ? [textPart(part.text.slice(from))] : [])];
  });
}

/** Without what belongs to the sentence around it: a full stop, or a bracket that was opened before the address. */
function withoutEnd(address: string): string {
  let [end, extra] = [address.length, address.split(')').length - address.split('(').length];
  for (; end > 0; end--) {
    const last = address[end - 1]!;
    if (last === ')' && extra > 0) extra--;
    else if (!/[?!.,:;*_~'`|\]}]/.test(last)) break;
  }
  return address.slice(0, end);
}

/** The address of an image when it is in the repo, as it can be written. */
function ownImage(address: string, repo: string): string | undefined {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (url === undefined || !/^https:\/\//i.test(address) || url.port !== '' || url.username !== '' || url.password !== '') return undefined;
  // After this, no server can read a way out of the repo from it.
  if (!/^[\w.\/%+~,=@()-]+$/.test(url.pathname) || /%2e|%2f|%5c|\/\//i.test(url.pathname)) return undefined;
  const path = url.pathname.toLowerCase();
  const own = `/${repo.slice(repo.indexOf('/') + 1).toLowerCase()}/`;
  if (url.hostname === 'raw.githubusercontent.com' && path.startsWith(own)) return encoded(url.origin + url.pathname);
  if (url.hostname !== 'github.com') return undefined;
  if (path.startsWith(`${own}raw/`)) return encoded(url.origin + url.pathname);
  return path.startsWith(`${own}blob/`) && url.searchParams.get('raw') === 'true' ? `${encoded(url.origin + url.pathname)}?raw=true` : undefined;
}

const AFTER_CLOSING = new RegExp(`${CLOSING}$`, 'iu');
const ISSUE_ADDRESS = new RegExp(`^(${ISSUE_PAGE})(\\d)`, 'i');

// --- Blocks that GitHub draws ---

/** The languages of blocks that GitHub does not show as code. Where it lists them: docs/github.md. */
export const DRAWN: readonly string[] = ['mermaid', 'geojson', 'topojson', 'stl', 'math'];

/** Whether a diagram has nothing with which Mermaid could load something or write HTML. Rather one too many than one too few. */
function drawsOnlyItself(diagram: string): boolean {
  return !/\/\/|@\{|@import|img|url|%%\{|^\s*---|data:|\\|&|#\w+;|<(?!br\s*\/?>)[a-z\/!?]/i.test(diagram);
}

/** The language as it is written behind a fence. Empty for one that is left out, so that the block is shown as code. */
function languageOf(part: Part): string {
  const named = part.language?.toLowerCase() ?? '';
  if (!/^[a-z][a-z0-9+._-]{0,29}#?$/.test(named)) return '';
  return !DRAWN.includes(named) || (named === 'mermaid' && drawsOnlyItself(readable(textIn(part)))) ? named : '';
}

// --- Writing ---

class Writer {
  private shown = '';
  private places: number[] = [];

  constructor(private readonly repo: string) {}

  write(parts: readonly Part[]): { written: string; shown: string } {
    this.shown = '';
    const ready = parts.map(part => this.prepare(part));
    this.places = placesIn(this.shown);
    const addresses = [...this.addressesIn(parts)].join('\n');
    return { written: this.blocks(ready).join('\n'), shown: `${this.shown}\n${addresses}` };
  }

  /** Cleans the characters, and lays all text behind each other. What other programs act on can be spread over several parts. */
  private prepare(part: Part): Part {
    const text = part.kind === 'text' ? readable(part.text) : '';
    const language = languageOf(part);
    if (language !== '') this.shown += `${language}\n`;
    const ready: Part = { ...part, text, language, begin: this.shown.length };
    this.shown += text;
    ready.parts = part.parts.map(inner => this.prepare(inner));
    if (part.address !== undefined) {
      // The parser leaves this one in an address as it is written.
      ready.address = linkAddress(part.address.replaceAll('&amp;', '&'));
      // One that cannot be a link is a part of the text.
      if (ready.address === undefined) ready.parts.push(this.prepare(textPart(` (${part.address})`)));
    }
    if (!isInline(part)) this.shown += '\n';
    return ready;
  }

  private *addressesIn(parts: readonly Part[]): Generator<string> {
    for (const { address, parts: inner } of parts) {
      if (address !== undefined) yield address;
      yield* this.addressesIn(inner);
    }
  }

  /** The text of a part or of all in it, broken where it has to be. */
  private plain(part: Part): string {
    if (part.kind !== 'text') return part.parts.map(inner => this.plain(inner)).join('');
    const { begin } = part;
    if (begin === undefined) return part.text;
    const mine: number[] = [];
    for (let i = firstAbove(this.places, begin); i < this.places.length && this.places[i]! <= begin + part.text.length; i++) mine.push(this.places[i]! - begin);
    return apart(part.text, mine);
  }

  /** Blocks as lines. What is in no block of its own, as in a short list, is a paragraph. */
  private blocks(parts: readonly Part[], inItem = false): string[] {
    const lines: string[] = [];
    const add = (block: string[], close = false) => {
      if (block.length === 0) return;
      if (lines.length > 0 && !close) lines.push('');
      lines.push(...block);
    };
    let loose: Part[] = [];
    const flush = () => {
      if (loose.length > 0) add(this.paragraph(loose));
      loose = [];
    };
    for (const part of parts) {
      if (isInline(part)) {
        loose.push(part);
        continue;
      }
      // A list in a short list follows its line at once.
      const close = inItem && part.kind === 'list' && loose.length > 0;
      flush();
      add(this.block(part), close);
    }
    flush();
    return lines;
  }

  private block(part: Part): string[] {
    switch (part.kind) {
      case 'heading':
        return [`${'#'.repeat(part.level ?? 1)} ${this.line(part.parts)}`];
      case 'blockquote':
        return this.blocks(part.parts).map(line => `> ${line}`.trimEnd());
      case 'code':
        return this.code(part);
      case 'hr':
        return ['---'];
      case 'list':
        return part.parts.flatMap((item, i) => this.item(item, part.ordered ? `${(part.start ?? 1) + i}.` : '-'));
      case 'listItem':
        return this.item(part, '-');
      case 'table':
        return this.table(part);
      default:
        return this.paragraph(part.parts);
    }
  }

  private paragraph(parts: readonly Part[]): string[] {
    return this.inline(parts).split('\n').map(lineStart).filter(line => line !== '');
  }

  private item({ parts, checked }: Part, sign: string): string[] {
    const box = checked === undefined ? '' : `[${checked ? 'x' : ' '}] `;
    const indent = ' '.repeat(sign.length + 1);
    const [first = '', ...rest] = this.blocks(parts, true);
    return [`${sign} ${box}${first}`.trimEnd(), ...rest.map(line => (line === '' ? '' : indent + line))];
  }

  private code(part: Part): string[] {
    const text = this.plain(part).replace(/\n$/, '');
    const fence = '`'.repeat(Math.max(3, longestRun(text) + 1));
    return [`${fence}${part.language}`, ...text.split('\n'), fence];
  }

  private table(table: Part): string[] {
    const rows = [...rowsIn(table)];
    const width = rows.reduce((widest, { parts }) => Math.max(widest, parts.length), 0);
    if (width === 0) return [];
    const signs = { left: ':--', center: ':-:', right: '--:' };
    const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    const [head, ...body] = rows.map(({ parts }) => line(parts.map(cell => this.line(cell.parts, true))));
    return [head!, line(Array.from({ length: width }, (_, i) => signs[rows[0]!.parts[i]?.align ?? 'left'] ?? '---')), ...body];
  }

  private line(parts: readonly Part[], inTable = false): string {
    return inOneLine(this.inline(parts, { inTable })).trim();
  }

  private inline(parts: readonly Part[], where: { inTable?: boolean; inLink?: boolean } = {}): string {
    let line = '';
    for (const part of parts) {
      const next = this.one(part, where);
      // Together they would be an image, or other code.
      if (next.startsWith('[')) line = line.replace(/!$/, '\\!');
      if (next.startsWith('`') && line.endsWith('`')) line += APART;
      line += next;
    }
    return line;
  }

  private one(part: Part, where: { inTable?: boolean; inLink?: boolean }): string {
    const inner = () => this.inline(part.parts, where);
    switch (part.kind) {
      case 'text':
        return escaped(this.plain(part));
      case 'strong':
        return around('**', inner());
      case 'emphasis':
        return around('*', inner());
      case 'strikethrough':
        return around('~~', inner());
      case 'codespan':
        return codeSpan(this.plain(part), where.inTable ?? false);
      case 'link':
        return where.inLink ? inner() : this.link(part, where);
      case 'image':
        return where.inLink ? inner() : this.image(part, where);
      default:
        // A block in a line, which the parser never gives.
        return inner();
    }
  }

  private link(part: Part, where: { inTable?: boolean }): string {
    const { address } = part;
    if (address === undefined) return this.inline(part.parts, where);
    const text = this.linkText(part, where);
    // An image cannot be in a link and be a link itself.
    const images = [...imagesIn(part.parts)].filter(image => image.address !== undefined).map(image => ` (${this.image(image, where)})`).join('');
    const begin = part.begin ?? 0;
    const closes = AFTER_CLOSING.test(this.shown.slice(Math.max(0, begin - 100), begin)) || AFTER_CLOSING.test(part.parts.map(inner => this.plain(inner)).join('').slice(-100));
    // The page opens as before, but it is not the address of an issue for a program that looks for one.
    const harmless = closes ? address.replace(ISSUE_ADDRESS, '$1%3$2') : address;
    return `[${text || escaped(harmless)}](<${harmless.replaceAll('&', '&amp;')}>)${images}`;
  }

  private image(part: Part, where: { inTable?: boolean }): string {
    const own = ownImage(part.address ?? '', this.repo);
    return own === undefined ? this.link({ ...part, parts: part.parts.length > 0 ? part.parts : [textPart('image')] }, where) : `![${this.linkText(part, where)}](<${own}>)`;
  }

  private linkText({ parts }: Part, where: { inTable?: boolean }): string {
    return inOneLine(this.inline(parts, { ...where, inLink: true })).trim();
  }
}

/** Where the numbers above `limit` begin in a sorted list. */
function firstAbove(sorted: readonly number[], limit: number): number {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! > limit) high = middle;
    else low = middle + 1;
  }
  return low;
}

const textIn = ({ text, parts }: Part): string => text + parts.map(textIn).join('');

function* rowsIn(part: Part): Generator<Part> {
  for (const inner of part.parts) {
    if (inner.kind === 'tr') yield inner;
    else yield* rowsIn(inner);
  }
}

function* imagesIn(parts: readonly Part[]): Generator<Part> {
  for (const part of parts) {
    if (part.kind === 'image') yield part;
    else yield* imagesIn(part.parts);
  }
}

const longestRun = (text: string): number => (text.match(/`+/g) ?? []).reduce((longest, { length }) => Math.max(longest, length), 0);

/** With a space for each line break and the white space around it. Not with one pattern, which takes minutes for many spaces. */
function inOneLine(text: string): string {
  const lines = text.split('\n');
  const last = lines.length - 1;
  return lines
    .map((line, i) => (last === 0 ? line : i === 0 ? line.trimEnd() : i === last ? line.trimStart() : line.trim()))
    .filter((line, i) => line !== '' || i === 0 || i === last)
    .join(' ');
}

/** Signs around nothing, or beside a space, would be shown. */
function around(sign: string, text: string): string {
  const inner = text.trim();
  if (inner === '') return text;
  const begin = text.length - text.trimStart().length;
  return `${text.slice(0, begin)}${sign}${inner}${sign}${text.slice(begin + inner.length)}`;
}

function codeSpan(text: string, inTable: boolean): string {
  const line = inOneLine(text);
  if (line.trim() === '') return escaped(line);
  const fence = '`'.repeat(longestRun(line) + 1);
  const gap = /^[` ]|[` ]$/.test(line) ? ' ' : '';
  return `${fence}${gap}${inTable ? line.replaceAll('|', '\\|') : line}${gap}${fence}`;
}
