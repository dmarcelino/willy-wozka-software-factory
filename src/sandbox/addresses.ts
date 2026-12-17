import { isIP } from 'node:net';

/** A range of IP addresses as numbers. `bits` is the length of an address: 32 or 128. */
interface Range {
  first: bigint;
  prefix: number;
  bits: 32 | 128;
}

const size = ({ bits, prefix }: Range): bigint => 1n << BigInt(bits - prefix);

/** Whether the text is an address or a range of addresses, such as `10.0.0.0/8`. */
export function isAddress(text: string): boolean {
  return parse(text) !== undefined;
}

export function inRange(address: string, range: string): boolean {
  const [one, all] = [parse(address), parse(range)];
  return one !== undefined && all !== undefined && within(one, all);
}

function within(one: Range, all: Range): boolean {
  return one.bits === all.bits && one.first >= all.first && one.first + size(one) <= all.first + size(all);
}

/** The ranges that together hold everything in `range` except these addresses. */
export function without(range: string, addresses: readonly string[]): string[] {
  const all = parse(range);
  if (all === undefined) throw new Error(`"${range}" is not a range of addresses`);
  const holes = addresses.map(parse).filter(hole => hole !== undefined).filter(hole => within(hole, all));
  const split = (part: Range): Range[] => {
    const inside = holes.filter(hole => within(hole, part));
    if (inside.length === 0) return [part];
    if (part.prefix === part.bits) return [];
    const half = { ...part, prefix: part.prefix + 1 };
    return [...split(half), ...split({ ...half, first: part.first + size(half) })];
  };
  return holes.length === 0 ? [range] : split(all).map(format);
}

function parse(text: string): Range | undefined {
  const [address = '', prefix, more] = text.split('/');
  const version = isIP(address);
  if (version === 0 || more !== undefined || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return undefined;
  // sbx takes `::ffff:10.0.0.1` for 10.0.0.1, and so does the operating system.
  const full = version === 4 ? v4(address) : v6(address);
  const mapped = version === 6 && full >> 32n === 0xffffn && (prefix === undefined || Number(prefix) >= 96);
  const bits = version === 4 || mapped ? 32 : 128;
  const length = prefix === undefined ? bits : Number(prefix) - (mapped ? 96 : 0);
  if (length > bits) return undefined;
  const number = mapped ? full & 0xffffffffn : full;
  const free = BigInt(bits - length);
  return { first: (number >> free) << free, prefix: length, bits };
}

const v4 = (address: string): bigint => address.split('.').reduce((sum, part) => (sum << 8n) + BigInt(part), 0n);

function v6(address: string): bigint {
  const plain = address.replace(/%.*$/, '').replace(/[\d.]+\.[\d.]+$/, last => {
    const number = v4(last);
    return `${(number >> 16n).toString(16)}:${(number & 0xffffn).toString(16)}`;
  });
  const [left = '', right] = plain.split('::');
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const [start, end] = [groups(left), groups(right ?? '')];
  const zeros = right === undefined ? [] : Array<string>(8 - start.length - end.length).fill('0');
  return [...start, ...zeros, ...end].reduce((sum, part) => (sum << 16n) + BigInt(`0x${part}`), 0n);
}

function format({ first, prefix, bits }: Range): string {
  const step = bits === 32 ? 8 : 16;
  const parts = Array.from({ length: bits / step }, (_, i) => (first >> BigInt(bits - step * (i + 1))) & ((1n << BigInt(step)) - 1n));
  const address = bits === 32 ? parts.join('.') : shortest(parts.map(part => part.toString(16)));
  return `${address}/${prefix}`;
}

/** Writes an IPv6 address the way everybody does, with `::` for the longest row of zeros. sbx lists it like that. */
function shortest(groups: string[]): string {
  let [start, length] = [0, 0];
  for (let i = 0; i < groups.length; i++) {
    let end = i;
    while (groups[end] === '0') end++;
    if (end - i > length) [start, length] = [i, end - i];
  }
  if (length < 2) return groups.join(':');
  return `${groups.slice(0, start).join(':')}::${groups.slice(start + length).join(':')}`;
}
