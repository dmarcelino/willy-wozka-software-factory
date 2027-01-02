import type { AdfNode, JiraDocument } from '../jira/adf.ts';
import { ISSUE_KEY } from '../jira/types.ts';
import type { Ref } from '../state/tickets.ts';
import { isPlainName, visible } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { firstOf, isInline, type Part, partsOf, textPart } from './parts.ts';

// What happens to each part of a text, and why: docs/github.md, and decision 5 in the design of the OpenSpec change
// host-steps. In short: a text is taken apart and written anew in a simple form, and nothing of it is copied through.

const TITLE_LIMIT = 200;
/** GitHub does not say what it takes. Its known limit is 65,536 characters. */
const TEXT_LIMIT = 60_000;
/** Of the JSON of a document for Jira. The smaller of the two limits that Atlassian names is 32,000 characters. */
const JIRA_LIMIT = 31_999;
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
export class Outgoing<Kind extends 'text' | 'title' | 'message' | 'jira' = 'text' | 'title' | 'message' | 'jira'> {
  /** Without a private part, any object with the same fields would do. */
  declare private readonly cleaned: true;

  private constructor(
    readonly kind: Kind,
    /** For Jira the JSON of the document. */
    readonly text: string,
    /** Every form in which a secret could be in it: as it came, as a reader sees it, and as it is sent. */
    readonly forms: readonly string[],
    /** Only for Jira: the document that `text` is the JSON of. Frozen, so that nobody can change what was cleaned. */
    readonly document?: JiraDocument
  ) {}

  /** A comment on a Jira issue, or the description of one, in Jira's document format. */
  static jiraComment(text: string): Outgoing<'jira'> & { readonly document: JiraDocument } {
    const { written, shown } = rewriteForJira(text);
    const json = JSON.stringify(written);
    // In JSON some characters are written in another way, and a secret can hold one.
    const cleaned = new Outgoing('jira', json, [text, shown, sentTo(written.content), json], frozen(written));
    return cleaned as typeof cleaned & { readonly document: JiraDocument };
  }

  /** A comment. `repo` is where it is posted. */
  static comment(text: string, repo: string): Outgoing<'text'> {
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT);
    return new Outgoing('text', written, [text, shown, written]);
  }

  /**
   * The description of a pull request, with what the factory itself says below it. `spec` is the number of the ticket's
   * spec pull request in the same repo, which it links. `jiraKey` is the Jira issue that is linked to a ticket on GitHub.
   */
  static pullRequest(text: string, repo: string, ticket: Ref, spec?: string | undefined, jiraKey?: string | undefined): Outgoing<'text'> {
    if (spec !== undefined && !/^[1-9]\d*$/.test(spec)) throw new Error(`"${spec}" is not the number of a pull request`);
    const own = `\n\n---\n\n${MARK}\n\n${linkTo(ticket, repo)}${ticket.tracker.includes('/') ? issueLine(jiraKey) : ''}${spec === undefined ? '' : `\n\nSpec: #${spec}`}`;
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The description of one of the pull requests of a ticket with several repos. Below it the factory names the ticket, unless
   * it is a developer's spec, without a closing word: the first merge would close an issue whose work is half done. Then it
   * links the `earlier` pull requests and the spec's. `pointers` for the superproject's own, which says what it leaves alone.
   */
  static pullRequestOfSeveral(text: string, repo: string, { ticket, jiraKey, spec, earlier, pointers }: { ticket?: Ref | undefined; jiraKey?: string | undefined; spec?: Ref | undefined; earlier: readonly Ref[]; pointers: boolean }): Outgoing<'text'> {
    const own = [
      `\n\n---\n\n${MARK}`,
      ticket === undefined ? '' : `\n\n${ticket.tracker.includes('/') ? `Part of ${referTo(ticket)}` : `Ticket: ${keyOf(ticket.key)}`}`,
      ticket === undefined || ticket.tracker.includes('/') ? issueLine(jiraKey) : '',
      earlier.length === 0 ? '' : `\n\nTogether with ${earlier.map(referTo).join(', ')}`,
      spec === undefined ? '' : `\n\nSpec: ${referTo(spec)}`,
      pointers ? '\n\nThis pull request does not change which commits of the submodules this repo points to. Move them once the pull requests in the submodules are merged.' : '',
    ].join('');
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The description of the code pull request of a developer's spec: below it the factory's mark and, for a spec pull
   * request, `Spec: #n`, which links it without closing it. No closing words: the ticket is no issue, and the agent's are
   * broken as in every text. `jiraKey` is the Jira issue that is linked to the work, when there is one.
   */
  static developerPullRequest(text: string, repo: string, spec?: string | undefined, jiraKey?: string | undefined): Outgoing<'text'> {
    if (spec !== undefined && !/^[1-9]\d*$/.test(spec)) throw new Error(`"${spec}" is not the number of a pull request`);
    const own = `\n\n---\n\n${MARK}${issueLine(jiraKey)}${spec === undefined ? '' : `\n\nSpec: #${spec}`}`;
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The description of a story's spec pull request: what the factory says below it links the ticket without closing
   * it, and says how to approve. `label` is the approval label of the machine configuration. `byApp`: a GitHub App opens it,
   * so the developer can approve it in a review too. GitHub does not take that from who opened it.
   */
  static specPullRequest(text: string, repo: string, ticket: Ref, label: string, byApp = false): Outgoing<'text'> {
    const shownLabel = `\`${visible(label).replace(/`/g, '')}\``;
    const how = byApp
      ? `approve this pull request in a review, add the label ${shownLabel} or comment \`approved\`. The text of an approving review is not read. To ask for changes, comment here or request changes. `
      : `add the label ${shownLabel} or comment \`approved\`. To ask for changes, comment here. `;
    const own =
      `\n\n---\n\n${MARK}\n\n${forTicket(ticket, repo)}. This pull request holds only the spec. ` +
      `To start the build, ${how}` +
      'The factory closes it without a merge once the code pull request is open.';
    const { written, shown } = rewrite(text, repo, TEXT_LIMIT - own.length);
    return new Outgoing('text', written + own, [text, shown, written]);
  }

  /**
   * The title and the description of the pull request from a fix branch into the branch of the pull request `number`. Nothing
   * in it is an agent's: fixed sentences, and the names from git and from workflows that are plain.
   */
  static fixPullRequest(fix: Fix): { title: Outgoing<'title'>; text: Outgoing<'text'> } {
    const of = `#${numbered(fix.number)}`;
    const text = [
      `This pull request holds the factory's fix for ${of}. It is not on the branch of ${of}, because ${whyBeside(fix, 'there')}.`,
      `Read the change. Merging it puts the fix on ${isPlainName(fix.into) ? `\`${fix.into}\`` : "the pull request's branch"}, and CI of ${of} then runs it as your own push would.`,
      `Comments here start nothing. To ask for a change, comment on ${of}.`,
      `---\n\n${MARK}`,
    ].join('\n\n');
    return { title: Outgoing.title(`For ${of}: the factory's fix`), text: new Outgoing('text', text, [text]) };
  }

  static title(text: string): Outgoing<'title'> {
    const line = readable(text.slice(0, READ_LIMIT)).replace(/\s+/g, ' ').trim();
    const harmless = apart(line);
    const written = harmless.length <= TITLE_LIMIT ? harmless : `${whole(harmless.slice(0, TITLE_LIMIT - 1))}…`;
    return new Outgoing('title', written, [text, line, written]);
  }

  /**
   * The message of a commit. It is no Markdown. The first line is the subject. `jiraKey` is the ticket's issue in Jira, which the
   * last line names, whatever the agent wrote. A message without text stays empty, so that no commit is made with it.
   */
  static message(text: string, jiraKey?: string | undefined): Outgoing<'message'> {
    const own = issueLine(jiraKey);
    const limit = TEXT_LIMIT - own.length;
    const [first = '', ...rest] = readable(text.slice(0, READ_LIMIT)).trim().split('\n');
    const subject = Outgoing.title(first).text;
    const lines = [subject, '', ...rest.filter(line => !NAMES_SOMEBODY.test(line))].map(line => line.trimEnd());
    // All lines at once, because a closing word and its issue can be on two.
    let written = apart(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
    if (written.length > limit || text.length > READ_LIMIT) written = `${whole(written.slice(0, limit - CUT.length - 2)).trimEnd()}\n\n${CUT}`;
    if (written !== '') written += own;
    return new Outgoing('message', written, [text, readable(text.slice(0, READ_LIMIT)), written]);
  }
}

/** A fix that waits beside the branch of a pull request that was handed over: docs/pull-requests.md. */
export interface Fix {
  /** The pull request that was handed over, and its branch. */
  number: number;
  into: string;
  /** What CI would give there, such as `would give secrets`, and the jobs that would get it. */
  gives: string;
  jobs: readonly { file: string; job?: string | undefined }[];
}

const SHOWN_JOBS = 10;

function numbered(number: number): number {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('This is not the number of a pull request. Nothing was sent.');
  return number;
}

/** Why the fix is not on the branch, with at most ten jobs whose names are plain, and how many more there are. */
function whyBeside({ gives, jobs }: Fix, where: 'there' | 'here'): string {
  const plain = jobs.filter(({ file, job }) => isPlainName(file) && (job === undefined || isPlainName(job))).slice(0, SHOWN_JOBS);
  const files = [...new Set(plain.map(({ file }) => file))].map(file => {
    const names = plain.filter(one => one.file === file && one.job !== undefined).map(({ job }) => `\`${job}\``);
    return `\`${file}\`${names.length === 0 ? '' : `: ${names.join(', ')}`}`;
  });
  const rest = jobs.length - plain.length;
  const more = rest === 0 ? [] : [`${files.length === 0 ? '' : 'and '}${rest} ${files.length === 0 ? '' : 'more '}${rest === 1 ? 'job' : 'jobs'} not named here`];
  return `CI ${where} ${gives} to code that nobody read: ${[...files, ...more].join('; ')}`;
}

/** The comment on the pull request that was handed over, for the first commit in the fix pull request at `url`. */
export const fixComment = (fix: Fix, url: string): string =>
  [
    `The factory's fix for this pull request is in ${url}. It is not on the branch here, because ${whyBeside(fix, 'here')}.`,
    'Read the change there. Merging it puts the fix on this branch, and CI here then runs it as your own push would.',
    'Comments there start nothing. To ask for a change, comment here.',
  ].join('\n\n');

/** The one for each later commit. */
export const laterFixComment = (commit: string, url: string): string => `The fix in ${url} has a new commit: \`${commit.slice(0, 7)}\`.`;

/** Lines with which a commit names another author or somebody who agreed. */
const NAMES_SOMEBODY = /^[\s>*-]*(?:[a-z]+(?:-[a-z]+)*-by|on-behalf-of)\s*:/i;

/** Names an issue in Jira, which finds its key in commits and pull requests. */
function issueLine(key: string | undefined): string {
  if (key === undefined) return '';
  if (!ISSUE_KEY.test(key)) throw new Error(`"${visible(key)}" is not the key of a Jira issue. Nothing was sent.`);
  return `\n\nTicket: ${key}`;
}

/** Jira would not find a key with a `\` in it. A `_` between letters has no meaning in Markdown. */
const keyOf = (key: string): string => (ISSUE_KEY.test(key) ? key : escaped(key));

/** An issue or a pull request on GitHub, as any repo there links it. */
function referTo({ tracker, key }: Ref): string {
  const [, owner, name] = checkedRepo(tracker).split('/');
  if (!/^[1-9]\d*$/.test(key)) throw new Error(`"${visible(key)}" is not the number of an issue or a pull request`);
  return `${owner}/${name}#${key}`;
}

/** For an issue on GitHub, this closes it when the pull request is merged into the default branch. */
function linkTo({ tracker, key }: Ref, repo: string): string {
  if (!tracker.includes('/')) return `Ticket: ${keyOf(key)}`;
  const [, owner, name] = checkedRepo(tracker).split('/');
  if (!/^[1-9]\d*$/.test(key)) throw new Error(`"${key}" is not the number of an issue`);
  return `Closes ${tracker.toLowerCase() === repo.toLowerCase() ? '' : `${owner}/${name}`}#${key}`;
}

/** Names the ticket without a closing word, so that merging the pull request closes nothing. */
function forTicket({ tracker, key }: Ref, repo: string): string {
  if (!tracker.includes('/')) return `For ticket ${keyOf(key)}`;
  const [, owner, name] = checkedRepo(tracker).split('/');
  if (!/^[1-9]\d*$/.test(key)) throw new Error(`"${key}" is not the number of an issue`);
  return `For ${tracker.toLowerCase() === repo.toLowerCase() ? '' : `${owner}/${name}`}#${key}`;
}

function rewrite(text: string, repo: string, limit: number): { written: string; shown: string } {
  const writer = new Writer(checkedRepo(repo));
  const { result, cut } = fitting(text, limit, limit - CUT.length - 4, parts => writer.write(parts), ({ written }) => written.length);
  return cut ? { written: `${result.written}\n\n*${CUT}*`.trimStart(), shown: result.shown } : result;
}

function rewriteForJira(text: string): { written: JiraDocument; shown: string } {
  const writer = new JiraWriter();
  const note: AdfNode = { type: 'paragraph', content: [{ type: 'text', text: CUT, marks: [{ type: 'em' }] }] };
  const { result, cut } = fitting(text, JIRA_LIMIT, JIRA_LIMIT - JSON.stringify(note).length - 1, parts => writer.write(parts), ({ written }) => JSON.stringify(written).length);
  if (cut) result.written.content.push(note);
  return result;
}

/**
 * The text as `write` gives it when it is within the limit. Otherwise the most of it that is within `room`. Whatever is open at
 * that point is closed, because it is written from its parts.
 */
function fitting<Result>(text: string, limit: number, room: number, write: (parts: readonly Part[]) => Result, lengthOf: (result: Result) => number): { result: Result; cut: boolean } {
  const parts = withLinks(partsOf(text.slice(0, READ_LIMIT)));
  let result = write(firstOf(parts, limit + 1));
  if (text.length <= READ_LIMIT && lengthOf(result) <= limit && sizeOf(parts) <= limit + 1) return { result, cut: false };
  let [fits, tooMuch] = [0, limit + 2];
  while (tooMuch - fits > 1) {
    const size = Math.floor((fits + tooMuch) / 2);
    const tried = write(firstOf(parts, size));
    if (lengthOf(tried) <= room) [fits, result] = [size, tried];
    else tooMuch = size;
  }
  return { result: fits === 0 ? write([]) : result, cut: true };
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

/**
 * The key of an issue in Jira up to its first digit, also in small letters. It is looked for from the start of a word only, since a
 * long word would take minutes otherwise.
 */
const KEY = /(?<!\w)[\d_]*[a-z]\w+-\d/i;

/** Where a line begins, and where the first key in it ends. */
interface Keyed {
  begin: number;
  key: number;
}

/** `more` are places behind a key that is not in the text, such as one in the address of a link, in their order. */
function keyedLines(text: string, more: readonly number[] = []): Keyed[] {
  let [begin, next] = [0, 0];
  return text.split('\n').map(line => {
    const found = KEY.exec(line);
    const keyed = { begin, key: found === null ? Infinity : begin + found.index + found[0].length };
    for (; next < more.length && more[next]! <= begin + line.length; next++) keyed.key = Math.min(keyed.key, more[next]!);
    begin += line.length + 1;
    return keyed;
  });
}

/**
 * The places in a text where a word that other programs act on has to be broken. `lines` has the same length, with the line
 * breaks that the text will have once it is written.
 */
function placesIn(text: string, lines = text, keyed = keyedLines(lines)): number[] {
  const places = ADDRESSES.flatMap(pattern => [...text.matchAll(pattern)].map(match => match.index + match[0].length));
  // Smart Commits: Jira takes `PLAT-9 #done` in a commit for a command. A squash merge makes a commit of titles and descriptions.
  let line = 0;
  for (const { index } of lines.matchAll(/#(?=\p{L})/gu)) {
    while (line + 1 < keyed.length && keyed[line + 1]!.begin <= index) line++;
    if (keyed[line]!.key <= index) places.push(index + 1);
  }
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

/** These are written on one line, whatever line breaks are in them. */
const ONE_LINE: readonly Part['kind'][] = ['heading', 'tr', 'link', 'image', 'codespan'];

/** Cleans the parts of a text before they are written. */
class Cleaner {
  /** All text behind each other. What other programs act on can be spread over several parts. */
  protected shown = '';
  /** The same, with a space for a line break that is none in the text as it is written. */
  private lines = '';
  /** Behind each link whose address holds a key of Jira. */
  private keys: number[] = [];
  protected keyed: Keyed[] = [];
  protected places: number[] = [];

  protected clean(parts: readonly Part[]): Part[] {
    [this.shown, this.lines, this.keys] = ['', '', []];
    const ready = parts.map(part => this.prepare(part, false));
    this.keyed = keyedLines(this.lines, this.keys.sort((a, b) => a - b));
    this.places = placesIn(this.shown, this.lines, this.keyed);
    return ready;
  }

  /** What a reader can see, with the addresses as they came. */
  protected seen(parts: readonly Part[]): string {
    return `${this.shown}\n${[...this.addressesIn(parts)].join('\n')}`;
  }

  private add(text: string, oneLine: boolean): void {
    this.shown += text;
    this.lines += oneLine ? text.replaceAll('\n', ' ') : text;
  }

  private prepare(part: Part, oneLine: boolean): Part {
    const text = part.kind === 'text' ? readable(part.text) : '';
    const language = languageOf(part);
    if (language !== '') this.add(`${language}\n`, false);
    const ready: Part = { ...part, text, language, begin: this.shown.length };
    const inOne = oneLine || ONE_LINE.includes(part.kind);
    this.add(text, inOne);
    ready.parts = part.parts.map(inner => this.prepare(inner, inOne));
    if (part.address !== undefined) {
      // The parser leaves this one in an address as it is written.
      ready.address = linkAddress(part.address.replaceAll('&amp;', '&'));
      // One that cannot be a link is a part of the text.
      if (ready.address === undefined) ready.parts.push(this.prepare(textPart(` (${part.address})`), inOne));
      else if (KEY.test(ready.address)) this.keys.push(this.lines.length);
      ready.end = this.shown.length;
      // The images in a link are written behind it, so also behind a key in the rest of it.
      const images = part.kind === 'link' ? [...imagesIn(ready.parts)] : [];
      if (images.length > 0 && [this.lines.slice(ready.begin), ready.address, ...images.map(({ address }) => address)].some(text => text !== undefined && KEY.test(text))) this.keys.push(ready.begin!);
    }
    if (!isInline(part)) this.add('\n', oneLine);
    return ready;
  }

  private *addressesIn(parts: readonly Part[]): Generator<string> {
    for (const { address, parts: inner } of parts) {
      if (address !== undefined) yield address;
      yield* this.addressesIn(inner);
    }
  }
}

class Writer extends Cleaner {
  constructor(private readonly repo: string) {
    super();
  }

  write(parts: readonly Part[]): { written: string; shown: string } {
    const ready = this.clean(parts);
    return { written: this.blocks(ready).join('\n'), shown: this.seen(parts) };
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
    const notIssue = closes ? address.replace(ISSUE_ADDRESS, '$1%3$2') : address;
    // Nor is the place in a page a command for Jira.
    const harmless = this.isBehindKey(part) ? notIssue.replace(/#([a-z])/gi, (_, letter: string) => `#%${letter.charCodeAt(0).toString(16)}`) : notIssue;
    return `[${text || escaped(harmless)}](<${harmless.replaceAll('&', '&amp;')}>)${images}`;
  }

  /** Whether the key of an issue in Jira is before the end of a link, on the same line or in its address. */
  private isBehindKey({ end = 0 }: Part): boolean {
    let [low, high] = [0, this.keyed.length];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.keyed[middle]!.begin <= end) low = middle;
      else high = middle;
    }
    return (this.keyed[low]?.key ?? Infinity) <= end;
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

// --- Writing for Jira ---

/** Deeper lists are written as text. Jira's editor makes no deeper ones; whether Jira takes them is not known. */
const DEEPEST_LIST = 6;

/** A piece of a line. All of it becomes a text node, and `marks` and `href` its only marks. */
interface Run {
  text: string;
  marks: readonly string[];
  href?: string | undefined;
}

const MARKS = { strong: 'strong', emphasis: 'em', strikethrough: 'strike' } as const;

/** Where a block is written. Jira takes only some kinds of blocks in a quote and in an item of a list. */
type Place = 'top' | 'quote' | 'item';

/**
 * Builds a document for Jira. The nodes it can hold are the ones that are written out here: doc, paragraph, heading, bulletList,
 * orderedList, listItem, blockquote, codeBlock, table, tableRow, tableHeader, tableCell, rule, hardBreak and text, with the marks
 * strong, em, strike, code and link. A mention, a card, a picture or a file is a node of its own in Jira, and none is ever made,
 * so what an agent wrote for one is the text of a text node. A link is a mark on text and no card, also alone on its line.
 */
class JiraWriter extends Cleaner {
  write(parts: readonly Part[]): { written: JiraDocument; shown: string } {
    const ready = this.clean(parts);
    return { written: { version: 1, type: 'doc', content: this.blocks(ready, 'top', 0) }, shown: this.seen(parts) };
  }

  private blocks(parts: readonly Part[], place: Place, depth: number): AdfNode[] {
    const blocks: AdfNode[] = [];
    let loose: Part[] = [];
    const flush = () => {
      for (const block of this.paragraph(this.runs(loose))) blocks.push(block);
      loose = [];
    };
    for (const part of parts) {
      if (isInline(part)) {
        loose.push(part);
        continue;
      }
      flush();
      for (const block of this.block(part, place, depth)) blocks.push(block);
    }
    flush();
    return blocks;
  }

  private block(part: Part, place: Place, depth: number): AdfNode[] {
    switch (part.kind) {
      case 'heading': {
        if (place !== 'top') return this.paragraph(this.runs(part.parts, ['strong']));
        const content = nodesOf(this.runs(part.parts), true);
        return content.length === 0 ? [] : [{ type: 'heading', attrs: { level: Math.min(6, Math.max(1, part.level ?? 1)) }, content }];
      }
      case 'blockquote': {
        const content = this.blocks(part.parts, place === 'top' ? 'quote' : place, depth);
        return place !== 'top' || content.length === 0 ? content : [{ type: 'blockquote', content }];
      }
      case 'code': {
        const text = textIn(part).replace(/\n$/, '');
        return text === '' ? [] : [{ type: 'codeBlock', ...(part.language && { attrs: { language: part.language } }), content: [{ type: 'text', text }] }];
      }
      case 'hr':
        return place === 'top' ? [{ type: 'rule' }] : [];
      case 'list':
        return this.list(part, depth);
      case 'listItem':
        return this.list({ kind: 'list', text: '', parts: [part] }, depth);
      case 'table':
        return this.table(part, place);
      default:
        return this.paragraph(this.runs(part.parts));
    }
  }

  private paragraph(runs: readonly Run[]): AdfNode[] {
    const content = nodesOf(runs, false);
    return content.length === 0 ? [] : [{ type: 'paragraph', content }];
  }

  private list(list: Part, depth: number): AdfNode[] {
    const start = list.start ?? 1;
    const flat = depth >= DEEPEST_LIST;
    const items = list.parts.map((item, i) => {
      const box = item.checked === undefined ? '' : `[${item.checked ? 'x' : ' '}] `;
      const sign = flat ? (list.ordered ? `${start + i}. ` : '- ') : '';
      return startingWith(sign + box, this.blocks(item.parts, 'item', depth + 1));
    });
    if (flat || items.length === 0) return items.flat();
    const content = items.map(content => ({ type: 'listItem', content }));
    return [list.ordered ? { type: 'orderedList', attrs: { order: start }, content } : { type: 'bulletList', content }];
  }

  private table(table: Part, place: Place): AdfNode[] {
    const rows = [...rowsIn(table)];
    if (place !== 'top') {
      return rows.flatMap(({ parts }) => this.paragraph(parts.flatMap((cell, i) => [...(i > 0 ? [{ text: ' | ', marks: [] }] : []), ...oneLined(this.runs(cell.parts))])));
    }
    const width = rows.reduce((widest, { parts }) => Math.max(widest, parts.length), 0);
    if (width === 0) return [];
    const cell = (part: Part | undefined, first: boolean): AdfNode => ({
      type: first ? 'tableHeader' : 'tableCell', content: [{ type: 'paragraph', content: part === undefined ? [] : nodesOf(this.runs(part.parts), true) }],
    });
    return [{ type: 'table', content: rows.map(({ parts }, row) => ({ type: 'tableRow', content: Array.from({ length: width }, (_, i) => cell(parts[i], row === 0)) })) }];
  }

  private runs(parts: readonly Part[], marks: readonly string[] = [], href?: string, runs: Run[] = []): Run[] {
    for (const part of parts) {
      switch (part.kind) {
        case 'text':
          runs.push({ text: part.text, marks, href });
          break;
        case 'strong':
        case 'emphasis':
        case 'strikethrough':
          this.runs(part.parts, marks.includes(MARKS[part.kind]) ? marks : [...marks, MARKS[part.kind]], href, runs);
          break;
        case 'codespan':
          // Jira takes no other mark beside this one, except a link.
          runs.push({ text: inOneLine(textIn(part)), marks: ['code'], href });
          break;
        case 'link':
        case 'image':
          if (href === undefined && part.address !== undefined) this.link(part, part.address, marks, runs);
          else this.runs(part.parts, marks, href, runs);
          break;
        default:
          this.runs(part.parts, marks, href, runs);
      }
    }
    return runs;
  }

  /** The text of a link, and its address when the text is another: Jira shows where a link leads only when somebody points at it. */
  private link(part: Part, address: string, marks: readonly string[], runs: Run[]): void {
    const inner = this.runs(part.kind === 'image' && part.parts.length === 0 ? [textPart('image')] : part.parts, marks, address);
    const text = inner.map(({ text }) => text).join('').trim();
    for (const run of inner) runs.push(run);
    if (text === '') runs.push({ text: address, marks, href: address });
    else if (!saysAddress(text, address)) runs.push({ text: ` (${address})`, marks, href: address });
    // A picture in the link is a link of its own behind it.
    for (const image of imagesIn(part.kind === 'image' ? [] : part.parts)) {
      if (image.address === undefined) continue;
      runs.push({ text: ' (', marks });
      this.link(image, image.address, marks, runs);
      runs.push({ text: ')', marks });
    }
  }
}

/** Whether a reader sees from the text where the link leads. A letter of another alphabet can look like one of an address. */
const saysAddress = (text: string, address: string): boolean => /^[!-~]+$/.test(text) && linkAddress(text) === address;

const oneLined = (runs: readonly Run[]): Run[] => runs.map(run => ({ ...run, text: inOneLine(run.text) }));

/** The blocks of an item. Its first has to be a paragraph. */
function startingWith(sign: string, blocks: AdfNode[]): AdfNode[] {
  const [first, ...rest] = blocks;
  if (first?.type !== 'paragraph') return [{ type: 'paragraph', content: sign === '' ? [] : [{ type: 'text', text: sign.trimEnd() }] }, ...blocks];
  return sign === '' ? blocks : [{ type: 'paragraph', content: [{ type: 'text', text: sign }, ...(first.content ?? [])] }, ...rest];
}

/** Text nodes for the lines of a paragraph. Jira refuses an empty one. A line break is a node of its own, or a space in one line. */
function nodesOf(runs: readonly Run[], oneLine: boolean): AdfNode[] {
  const lines: Run[][] = [[]];
  for (const run of runs) {
    for (const [i, text] of run.text.split('\n').entries()) {
      if (i > 0) lines.push([]);
      if (text !== '') lines.at(-1)!.push({ ...run, text });
    }
  }
  const nodes: AdfNode[] = [];
  for (const line of lines) {
    const joined = trimmed(line);
    if (joined.length === 0) continue;
    if (nodes.length > 0) nodes.push(oneLine ? { type: 'text', text: ' ' } : { type: 'hardBreak' });
    for (const { text, marks, href } of joined) {
      const all = [...marks.map(type => ({ type })), ...(href === undefined ? [] : [{ type: 'link', attrs: { href } }])];
      nodes.push({ type: 'text', text, ...(all.length > 0 && { marks: all }) });
    }
  }
  return nodes;
}

/** A line without white space around it, and with neighbours of the same kind as one. */
function trimmed(line: readonly Run[]): Run[] {
  let [from, to] = [0, line.length];
  while (from < to && line[from]!.text.trim() === '') from++;
  while (to > from && line[to - 1]!.text.trim() === '') to--;
  const joined: Run[] = [];
  for (const run of line.slice(from, to)) {
    const last = joined.at(-1);
    if (last !== undefined && last.href === run.href && last.marks.join() === run.marks.join()) last.text += run.text;
    else joined.push({ ...run });
  }
  if (joined.length > 0) {
    joined[0]!.text = joined[0]!.text.trimStart();
    joined.at(-1)!.text = joined.at(-1)!.text.trimEnd();
  }
  return joined;
}

function frozen<Value>(value: Value): Value {
  if (typeof value === 'object' && value !== null) Object.values(Object.freeze(value)).forEach(frozen);
  return value;
}

/** Every text and address in a document, as Jira gets it. */
function sentTo(nodes: readonly AdfNode[]): string {
  let text = '';
  const addresses: unknown[] = [];
  const read = (node: AdfNode) => {
    text += node.text ?? '';
    for (const { attrs } of node.marks ?? []) if (attrs !== undefined) addresses.push(attrs['href']);
    node.content?.forEach(read);
    if (node.type !== 'text') text += '\n';
  };
  nodes.forEach(read);
  return [text, ...addresses].join('\n');
}
