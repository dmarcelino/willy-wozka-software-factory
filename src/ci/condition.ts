// What a condition of GitHub Actions gives in a situation that is only partly known: design decision 2 of gate-ci-secrets.
// The answer is yes, no or unknown. What this does not know is unknown, and never no: a job is taken for gated only when its
// condition is certainly not met.

export type Known = 'yes' | 'no' | 'unknown';

/** A value of an expression. `begins`: a text of which only the start is known, such as the name of a branch. */
export type Value =
  | { kind: 'text'; text: string }
  | { kind: 'begins'; text: string }
  | { kind: 'number'; number: number }
  | { kind: 'boolean'; is: boolean }
  | { kind: 'null' }
  /** A map or a list, of which only its being there counts. */
  | { kind: 'object' }
  /** `is`: whether it counts as true, when that alone is known. */
  | { kind: 'unknown'; is?: boolean | undefined };

export const text = (value: string): Value => ({ kind: 'text', text: value });
export const begins = (value: string): Value => ({ kind: 'begins', text: value });
export const bool = (is: boolean): Value => ({ kind: 'boolean', is });
export const NULL: Value = { kind: 'null' };
export const OBJECT: Value = { kind: 'object' };
export const UNKNOWN: Value = { kind: 'unknown' };

export interface Situation {
  /** A value of the context `github` by its path in lower case, such as `event.label.name`. */
  github: (path: string) => Value;
  /** Whether a job that this one needs is skipped. */
  skipped: boolean;
}

const FUNCTIONS_OF_STATUS = ['always', 'success', 'failure', 'cancelled'];

/** What the `if` of a job gives. One without a function of status, or none at all, is not met after a job that was skipped. */
export function meets(condition: unknown, situation: Situation): Known {
  if (condition === undefined || condition === null) return situation.skipped ? 'no' : 'yes';
  if (typeof condition === 'boolean') return condition && !situation.skipped ? 'yes' : 'no';
  if (typeof condition !== 'string') return 'unknown';
  try {
    const parsed = parse(condition);
    if (situation.skipped && !names(parsed, FUNCTIONS_OF_STATUS)) return 'no';
    return truth(valueOf(parsed, situation));
  } catch {
    // Not readable, or nested deeper than this program can follow.
    return 'unknown';
  }
}

type Node =
  | { kind: 'value'; value: Value }
  | { kind: 'path'; path: string[] | undefined }
  | { kind: 'call'; name: string; args: Node[] }
  | { kind: 'not'; of: Node }
  | { kind: 'and' | 'or' | 'equal' | 'differs' | 'compare'; left: Node; right: Node };

const TOKEN = /\s*(?:('(?:[^']|'')*')|([+-]?(?:0x[0-9a-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?))(?![\w.])|([a-z_][\w-]*)|(&&|\|\||==|!=|<=|>=|[!<>()[\].,*]))/iy;

/** The expression of an `if`. Throws for one that this cannot read. */
function parse(condition: string): Node {
  let source = condition;
  if (condition.includes('${{')) {
    // Anything beside the expression, also a line break at the end, makes a text of the whole, and a text counts as true.
    if (!condition.startsWith('${{') || !condition.endsWith('}}')) throw new Error('Text beside the expression');
    source = condition.slice(3, -2);
    if (/\$\{\{|\}\}/.test(source)) throw new Error('More than one expression');
  }
  const tokens: string[] = [];
  for (let at = 0; source.slice(at).trim() !== ''; at = TOKEN.lastIndex) {
    TOKEN.lastIndex = at;
    const found = TOKEN.exec(source);
    if (found === null) throw new Error('No expression');
    tokens.push(found[0].trim());
  }
  const reader = new Reader(tokens);
  const node = reader.or();
  if (!reader.done) throw new Error('It goes on');
  return node;
}

class Reader {
  private at = 0;
  constructor(private readonly tokens: readonly string[]) {}

  get done(): boolean {
    return this.at === this.tokens.length;
  }

  or(): Node {
    let left = this.and();
    while (this.takes('||')) left = { kind: 'or', left, right: this.and() };
    return left;
  }

  private and(): Node {
    let left = this.equal();
    while (this.takes('&&')) left = { kind: 'and', left, right: this.equal() };
    return left;
  }

  private equal(): Node {
    let left = this.compare();
    for (;;) {
      if (this.takes('==')) left = { kind: 'equal', left, right: this.compare() };
      else if (this.takes('!=')) left = { kind: 'differs', left, right: this.compare() };
      else return left;
    }
  }

  private compare(): Node {
    let left = this.not();
    while (this.takes('<') || this.takes('<=') || this.takes('>') || this.takes('>=')) left = { kind: 'compare', left, right: this.not() };
    return left;
  }

  private not(): Node {
    return this.takes('!') ? { kind: 'not', of: this.not() } : this.primary();
  }

  private primary(): Node {
    const token = this.next();
    if (token === '(') {
      const node = this.or();
      this.expect(')');
      return node;
    }
    if (token.startsWith("'")) return { kind: 'value', value: text(token.slice(1, -1).replaceAll("''", "'")) };
    if (/^[+-]?\d/.test(token)) return { kind: 'value', value: { kind: 'number', number: Number(token) } };
    if (!/^[a-z_]/i.test(token)) throw new Error('No expression');
    const name = token.toLowerCase();
    if (this.takes('(')) {
      const args: Node[] = [];
      if (!this.takes(')')) {
        do args.push(this.or());
        while (this.takes(','));
        this.expect(')');
      }
      // A part of what a function gives, such as `fromJSON(…).name`.
      return this.path([name]).length > 1 ? { kind: 'path', path: undefined } : { kind: 'call', name, args };
    }
    if (name === 'true' || name === 'false') return { kind: 'value', value: bool(name === 'true') };
    if (name === 'null') return { kind: 'value', value: NULL };
    const path = this.path([name]);
    return { kind: 'path', path: path.includes(undefined) ? undefined : (path as string[]) };
  }

  /** What follows a name: `.part` and `['part']`. Undefined for a part that is not known here, such as `.*`. */
  private path(path: (string | undefined)[]): (string | undefined)[] {
    for (;;) {
      if (this.takes('.')) {
        const part = this.next();
        if (part !== '*' && !/^[a-z_]/i.test(part)) throw new Error('No name');
        path.push(part === '*' ? undefined : part.toLowerCase());
      } else if (this.takes('[')) {
        const part = this.or();
        this.expect(']');
        path.push(part.kind === 'value' && part.value.kind === 'text' ? part.value.text.toLowerCase() : undefined);
      } else return path;
    }
  }

  private next(): string {
    const token = this.tokens[this.at++];
    if (token === undefined) throw new Error('It ends too early');
    return token;
  }

  private takes(token: string): boolean {
    if (this.tokens[this.at] !== token) return false;
    this.at++;
    return true;
  }

  private expect(token: string): void {
    if (!this.takes(token)) throw new Error(`No ${token}`);
  }
}

function names(node: Node, functions: readonly string[]): boolean {
  if (node.kind === 'call') return functions.includes(node.name) || node.args.some(arg => names(arg, functions));
  if (node.kind === 'not') return names(node.of, functions);
  return 'left' in node && (names(node.left, functions) || names(node.right, functions));
}

function valueOf(node: Node, situation: Situation): Value {
  switch (node.kind) {
    case 'value':
      return node.value;
    case 'path':
      return node.path?.[0] === 'github' ? (node.path.length === 1 ? OBJECT : situation.github(node.path.slice(1).join('.'))) : UNKNOWN;
    case 'not':
      return fromKnown(opposite(truth(valueOf(node.of, situation))));
    case 'and':
    case 'or': {
      const left = valueOf(node.left, situation);
      const is = truth(left);
      // The value of the side that decides, as in `github.head_ref || github.ref_name`.
      if (is !== 'unknown') return is === (node.kind === 'and' ? 'yes' : 'no') ? valueOf(node.right, situation) : left;
      const right = truth(valueOf(node.right, situation));
      if (node.kind === 'and') return { kind: 'unknown', is: right === 'no' ? false : undefined };
      return { kind: 'unknown', is: right === 'yes' ? true : undefined };
    }
    case 'equal':
      return fromKnown(equal(valueOf(node.left, situation), valueOf(node.right, situation)));
    case 'differs':
      return fromKnown(opposite(equal(valueOf(node.left, situation), valueOf(node.right, situation))));
    case 'compare':
      return UNKNOWN;
    case 'call':
      return called(node.name, node.args.map(arg => valueOf(arg, situation)), situation);
  }
}

function called(name: string, args: readonly Value[], situation: Situation): Value {
  if (name === 'always' && args.length === 0) return bool(true);
  if (name === 'success' && args.length === 0) return situation.skipped ? bool(false) : UNKNOWN;
  if (args.length !== 2) return UNKNOWN;
  const [where, what] = [asText(args[0]!), asText(args[1]!)];
  if (where === undefined || what === undefined || what.kind === 'begins') return UNKNOWN;
  const [has, wanted] = [where.text.toLowerCase(), what.text.toLowerCase()];
  const whole = where.kind === 'text';
  if (name === 'startswith') return has.startsWith(wanted) ? bool(true) : whole || !wanted.startsWith(has) ? bool(false) : UNKNOWN;
  if (name === 'endswith') return whole ? bool(has.endsWith(wanted)) : wanted === '' ? bool(true) : UNKNOWN;
  if (name === 'contains') return has.includes(wanted) ? bool(true) : whole ? bool(false) : UNKNOWN;
  return UNKNOWN;
}

/** A value as GitHub makes a text of it. */
function asText(value: Value): Extract<Value, { kind: 'text' | 'begins' }> | undefined {
  if (value.kind === 'text' || value.kind === 'begins') return value;
  if (value.kind === 'null') return { kind: 'text', text: '' };
  if (value.kind === 'boolean') return { kind: 'text', text: String(value.is) };
  if (value.kind === 'number') return { kind: 'text', text: String(value.number) };
  return undefined;
}

export function truth(value: Value): Known {
  switch (value.kind) {
    case 'text':
      return value.text === '' ? 'no' : 'yes';
    case 'begins':
      return value.text === '' ? 'unknown' : 'yes';
    case 'number':
      return value.number === 0 || Number.isNaN(value.number) ? 'no' : 'yes';
    case 'boolean':
      return value.is ? 'yes' : 'no';
    case 'null':
      return 'no';
    case 'object':
      return 'yes';
    case 'unknown':
      return value.is === undefined ? 'unknown' : value.is ? 'yes' : 'no';
  }
}

/** `==` of GitHub: texts without regard to case, and values of different kinds as numbers. */
function equal(left: Value, right: Value): Known {
  if (left.kind === 'unknown' || right.kind === 'unknown' || left.kind === 'object' || right.kind === 'object') return 'unknown';
  if (left.kind === 'begins' || right.kind === 'begins') {
    const [part, other] = left.kind === 'begins' ? [left, right] : [right as Extract<Value, { kind: 'begins' }>, left];
    if (other.kind !== 'text' && other.kind !== 'begins') return 'unknown';
    const [one, two] = [part.text.toLowerCase(), other.text.toLowerCase()];
    return two.startsWith(one) || (other.kind === 'begins' && one.startsWith(two)) ? 'unknown' : 'no';
  }
  if (left.kind === 'text' && right.kind === 'text') return left.text.toLowerCase() === right.text.toLowerCase() ? 'yes' : 'no';
  if (left.kind === 'null' && right.kind === 'null') return 'yes';
  return numberOf(left) === numberOf(right) ? 'yes' : 'no';
}

function numberOf(value: Value): number {
  if (value.kind === 'text') return value.text.trim() === '' ? 0 : Number(value.text);
  if (value.kind === 'number') return value.number;
  return value.kind === 'boolean' && value.is ? 1 : 0;
}

const opposite = (known: Known): Known => (known === 'yes' ? 'no' : known === 'no' ? 'yes' : 'unknown');
const fromKnown = (known: Known): Value => (known === 'unknown' ? UNKNOWN : bool(known === 'yes'));
