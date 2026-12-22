// A text of an agent, read with the Markdown parser of Bun and taken apart. `text.ts` writes it anew from these parts.

export type Kind =
  | 'paragraph' | 'heading' | 'blockquote' | 'code' | 'list' | 'listItem' | 'hr' | 'table' | 'thead' | 'tbody' | 'tr' | 'th' | 'td' | 'html'
  | 'text' | 'strong' | 'emphasis' | 'strikethrough' | 'codespan' | 'link' | 'image';

export interface Part {
  kind: Kind;
  /** Only of a `text`. */
  text: string;
  parts: Part[];
  level?: number | undefined;
  language?: string | undefined;
  ordered?: boolean | undefined;
  start?: number | undefined;
  checked?: boolean | undefined;
  align?: 'left' | 'center' | 'right' | undefined;
  /** Where a link or an image leads. */
  address?: string | undefined;
  /** Where its text begins in the text of all parts. `text.ts` fills it in. */
  begin?: number;
  /** Where the text of a link or an image ends there. */
  end?: number;
}

const INLINE: readonly Kind[] = ['text', 'strong', 'emphasis', 'strikethrough', 'codespan', 'link', 'image'];
export const isInline = ({ kind }: Part): boolean => INLINE.includes(kind);

/** Deeper than anybody writes. What is around more than this is dropped, and its content stays. */
const DEEPEST = 25;

/**
 * Reads a text. The parser hands each part over as a string that holds its inner parts. Here those strings hold only
 * marks with a number, so nothing that somebody wrote can be taken for a part.
 */
export function partsOf(markdown: string): Part[] {
  const known: { part: Part; height: number }[] = [];
  const read = (content: string): { parts: Part[]; height: number } => {
    const parts: Part[] = [];
    let height = 0;
    const add = (part: Part) => {
      const last = parts.at(-1);
      // An entity comes as a text of its own. Together with its neighbours it can be a mention.
      if (part.kind === 'text' && last?.kind === 'text') last.text += part.text;
      else parts.push(part.kind === 'text' ? { ...part } : part);
    };
    for (const piece of content.split(/(\uE000\d+\uE001)/)) {
      const number = /^\uE000(\d+)\uE001$/.exec(piece)?.[1];
      // Line breaks, and what stands for a character that cannot be shown.
      if (number === undefined) {
        if (piece !== '') add(textPart(piece));
        continue;
      }
      const { part, height: its } = known[Number(number)]!;
      add(part);
      height = Math.max(height, its);
    }
    return { parts, height };
  };
  const keep = (part: Part, height: number) => `\uE000${known.push({ part, height }) - 1}\uE001`;
  const inner = (kind: Kind, fields: (meta: never) => Partial<Part> = () => ({})) => (content: string, meta?: unknown) => {
    const { parts, height } = read(content);
    return height >= DEEPEST ? content : keep({ kind, text: '', parts, ...fields((meta ?? {}) as never) }, height + 1);
  };
  const whole = Bun.markdown.render(markdown, {
    text: text => keep(textPart(text), 0),
    paragraph: inner('paragraph'),
    heading: inner('heading', ({ level }: { level: number }) => ({ level })),
    blockquote: inner('blockquote'),
    code: inner('code', ({ language }: { language?: string }) => ({ language })),
    list: inner('list', ({ ordered, start }: { ordered: boolean; start?: number }) => ({ ordered, start })),
    listItem: inner('listItem', ({ checked }: { checked?: boolean }) => ({ checked })),
    hr: inner('hr'),
    table: inner('table'),
    thead: inner('thead'),
    tbody: inner('tbody'),
    tr: inner('tr'),
    th: inner('th', ({ align }: Pick<Part, 'align'>) => ({ align })),
    td: inner('td', ({ align }: Pick<Part, 'align'>) => ({ align })),
    html: inner('html'),
    strong: inner('strong'),
    emphasis: inner('emphasis'),
    strikethrough: inner('strikethrough'),
    codespan: inner('codespan'),
    link: inner('link', ({ href }: { href: string }) => ({ address: href })),
    image: inner('image', ({ src }: { src: string }) => ({ address: src })),
  }, { autolinks: true });
  return read(whole).parts;
}

export const textPart = (text: string): Part => ({ kind: 'text', text, parts: [] });

/** The first `size` characters of the text, with the parts they are in. */
export function firstOf(parts: readonly Part[], size: number): Part[] {
  let left = size;
  const take = (from: readonly Part[]): Part[] => {
    const taken: Part[] = [];
    for (const part of from) {
      if (left <= 0) break;
      left--;
      if (part.kind !== 'text') taken.push({ ...part, parts: take(part.parts) });
      else {
        taken.push(textPart(part.text.slice(0, left + 1).replace(/[\uD800-\uDBFF]$/, '')));
        left -= part.text.length - 1;
      }
    }
    return taken;
  };
  return take(parts);
}
