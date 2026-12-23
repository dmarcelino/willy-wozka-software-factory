// The parts of a `WOZKA.md`: docs/wozka-md.md. Text for agents only. Nothing on this machine acts on what it says.

/** What one `WOZKA.md` says, by who reads it. A part without text is left out. */
export interface Sections {
  /** For everyone: what comes before the first audience heading. */
  text?: string;
  triage?: string;
  /** For whoever writes the text of a pull request. */
  pullRequests?: string;
  /** By the name of a command, in lower case. */
  workers?: Record<string, string>;
}

/** The start of a heading of the second level. */
const HEADING = /^ {0,3}##[ \t]+/;
/** The start of a code block, also on the line of a list item, whose signs are in the first part. */
const FENCE = /^( {0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/;
const END = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;

/**
 * Takes a `WOZKA.md` apart. Only an audience heading ends a part, so any other heading belongs to the part it is in. A
 * heading in a fenced code block is text. Parts with the same heading are put together in their order.
 */
export function sectionsOf(markdown: string): Sections {
  const parts = new Map<string, string[]>();
  let lines: string[] = [];
  const begin = (audience: string) => {
    lines = [];
    // A blank line between two parts with the same heading.
    const before = parts.get(audience);
    if (before === undefined) parts.set(audience, lines);
    else {
      before.push('');
      lines = before;
    }
  };
  begin('text');
  /** The code block that is open. `item` is where the text of its list item begins, or 0. */
  let fence: { marks: string; item: number } | undefined;
  for (const line of markdown.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    // A line further to the left ends the list item, and the code block in it.
    if (fence !== undefined && line.trim() !== '' && widthOf(/^[ \t]*/.exec(line)![0]) < fence.item) fence = undefined;
    if (fence !== undefined) {
      const marks = END.exec(line)?.[1];
      if (marks !== undefined && marks.startsWith(fence.marks) && widthOf(/^[ \t]*/.exec(line)![0]) < fence.item + 4) fence = undefined;
    } else {
      const [, before = '', marks, rest = ''] = FENCE.exec(line) ?? [];
      if (marks !== undefined && !(marks[0] === '`' && rest.includes('`'))) fence = { marks, item: before.trim() === '' ? 0 : widthOf(before) };
      else {
        const audience = audienceOf(line);
        if (audience !== undefined) {
          begin(audience);
          continue;
        }
      }
    }
    lines.push(line);
  }
  const textOf = (audience: string) => (parts.get(audience) ?? []).join('\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd();
  const [text, triage, pullRequests] = ['text', 'triage', 'pull requests'].map(textOf);
  const workers = [...parts.keys()].filter(name => name.startsWith(WORKER)).map(name => [name.slice(WORKER.length), textOf(name)] as const).filter(([, text]) => text !== '');
  return {
    ...(text && { text }), ...(triage && { triage }), ...(pullRequests && { pullRequests }),
    ...(workers.length > 0 && { workers: Object.fromEntries(workers) }),
  };
}

/** How many columns a text takes at the start of a line. A tab goes to the next multiple of four. */
function widthOf(text: string): number {
  let width = 0;
  for (const character of text) width += character === '\t' ? 4 - (width % 4) : 1;
  return width;
}

const WORKER = 'worker:';

/** Who the part under this line is for, or undefined when the line is no audience heading. */
function audienceOf(line: string): string | undefined {
  const start = HEADING.exec(line)?.[0];
  // With or without `#`s at its end.
  const title = start === undefined ? undefined : line.slice(start.length).trim().replace(/\s#+$/, '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (title === 'triage' || title === 'pull requests') return title;
  const name = title === undefined ? undefined : /^worker ?: ?(.+)$/.exec(title)?.[1];
  return name === undefined ? undefined : `${WORKER}${name}`;
}
