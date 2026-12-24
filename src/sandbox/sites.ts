import type { CodexSignIn } from '../agents.ts';
import type { Rule } from '../sandbox-defaults.ts';
import { inRange, isAddress, without } from './addresses.ts';

/** A site a program in a sandbox can connect to. */
export interface Site {
  /** A full name in lower case, never a pattern or an address. */
  host: string;
  port: number;
  /** Only `GET` and `HEAD`, or everything. */
  access: 'read' | 'full';
  /** Its address is in a private network, and only that address is opened there. */
  internal?: boolean;
  /** The one path that is open, from its first `/`, and only for `POST`. Everything else of the site is closed. */
  path?: string;
}

/** Who gives an agent its model: what it needs open, and the developer's sign-in in sbx that belongs to it. */
export interface Provider {
  /** The name that sbx has for the sign-in. */
  service: 'anthropic' | 'openai';
  sites: readonly Site[];
}

/** All that Claude Code needs. What else its kit allows is closed. */
export const CLAUDE_SITES: readonly Site[] = [{ host: 'api.anthropic.com', port: 443, access: 'full' }];
export const CLAUDE_PROVIDER: Provider = { service: 'anthropic', sites: CLAUDE_SITES };

/**
 * All that Codex needs, by the sign-in. The site decides who pays, so there is never more than one. The rest of
 * `chatgpt.com` is the developer's account: their conversations, connectors and settings.
 */
export const CODEX_PROVIDERS: Readonly<Record<CodexSignIn, Provider>> = {
  'api-key': { service: 'openai', sites: [{ host: 'api.openai.com', port: 443, access: 'full' }] },
  chatgpt: { service: 'openai', sites: [{ host: 'chatgpt.com', port: 443, access: 'full', path: '/backend-api/codex/responses' }] },
};

/** The name of a site that somebody asks for, in lower case. Throws for what no list may open. */
export function siteName(text: string): string {
  const host = text.toLowerCase();
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  if (host.length > 253 || !new RegExp(`^(?:${label}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`).test(host)) {
    throw new Error(`${JSON.stringify(text.slice(0, 100))} is not the full name of one site. Patterns and addresses are not possible`);
  }
  const under = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  if (under('localhost') || under('docker.internal')) throw new Error(`${host} is this machine, and no sandbox may connect to it`);
  if (under('anthropic.com') || under('claude.ai')) throw new Error(`${host} belongs to Claude, and only the factory decides about that`);
  if (under('chatgpt.com')) throw new Error(`${host} belongs to ChatGPT, and only the factory decides about that`);
  return host;
}

/** A rule of the factory for one sandbox, for one site, pattern or range. */
export interface SiteRule {
  allows: boolean;
  resource: string;
  /** The HTTP methods it is about. Without them it is about every connection. */
  methods?: readonly string[];
  /** With methods: the paths it is about, as a pattern of sbx. Without it, all of them. */
  path?: string;
}

export const EVERYTHING: SiteRule = { allows: false, resource: '**' };

/** What the rules depend on besides the list. */
export interface Surroundings {
  /** The rules that apply to the sandbox and are not the factory's: of the machine, an organization and the kit. */
  others: readonly Rule[];
  /** The addresses of this machine. */
  own: readonly string[];
  /** The addresses that listed sites have now. Only those that `needsAddress` names have to be there. */
  addresses: ReadonlyMap<string, readonly string[]>;
}

export interface SiteRules {
  rules: SiteRule[];
  /** What to ask sbx when a pattern of the machine was narrowed: names that have to be open, and names that have to be closed. */
  expected: { open: string[]; closed: string[] };
}

const READING = ['GET', 'HEAD'];
/** Every method sbx knows in a rule, except the two for reading and CONNECT. A contract test asks sbx. */
export const SENDING: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'];

const HOST_NAMES = ['localhost', '**.localhost', '**.docker.internal'];
/** This machine itself. No list opens these. */
const LOOPBACK = ['0.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16', '::/128', '::1/128', 'fe80::/10'];
/** A site marked as internal opens one address in these. Not `::ffff:0:0/96`: sbx makes `0.0.0.0/0` of that. */
const PRIVATE = ['10.0.0.0/8', '100.64.0.0/10', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];

/** A rule that allows a listed site in a way that cannot be brought back to the list. */
export class CannotNarrow extends Error {}

/** The same list always gives the same rules, in the same order. Throws when the list cannot be kept. */
export function rulesFor(sites: readonly Site[], { others, own, addresses }: Surroundings): SiteRules {
  const listed = merged(sites);
  const rules: SiteRule[] = [];
  const closed = new Set<string>(HOST_NAMES);
  const expected = { open: new Set<string>(), closed: new Set<string>() };

  for (const { host, port, access, path } of listed) {
    if (path !== undefined) {
      rules.push({ allows: true, resource: `${host}:${port}`, methods: ['POST'], path });
      rules.push({ allows: false, resource: host, methods: [...READING, ...SENDING].filter(method => method !== 'POST') });
      // The machine can allow the whole site.
      for (const other of allButPath(path)) rules.push({ allows: false, resource: host, methods: ['POST'], path: other });
      continue;
    }
    rules.push({ allows: true, resource: `${host}:${port}`, ...(access === 'read' && { methods: READING }) });
    // Without a port, also for what the machine allows on others. A rule with a method makes every connection go through
    // sbx's proxy. Past it, a key of somebody else would reach Claude.
    rules.push({ allows: false, resource: host, methods: access === 'read' ? SENDING : ['TRACE'] });
  }

  const ports = new Map<string, Set<number>>();
  for (const { host, port } of listed) ports.set(host, (ports.get(host) ?? new Set()).add(port));
  for (const { resources, allows, active } of others) {
    if (!allows || !active) continue;
    for (const resource of resources) {
      const { host, port } = parts(resource);
      if (isAddress(host)) {
        for (const [name, its] of addresses) {
          if (host.includes('/') && its.some(address => inRange(address, host))) throw cannotNarrow(resource, name);
        }
        closed.add(host);
      } else if (!hasWildcard(host)) {
        const wanted = ports.get(host);
        if (wanted === undefined) closed.add(host);
        // sbx has no way to close all other ports of a name at once. The methods above count for them too.
        else if (port !== '*' ? !wanted.has(Number(port)) : !wanted.has(80)) closed.add(`${host}:${port === '*' ? 80 : port}`);
      } else {
        const under = listed.filter(site => matches(host, site.host));
        if (under.length === 0) {
          closed.add(host);
          continue;
        }
        const base = /^\*\*?\.([^*?[\]]+)$/.exec(host)?.[1];
        if (base === undefined) throw cannotNarrow(resource, under[0]!.host);
        const names = [...new Set(listed.map(site => site.host).filter(name => name === base || name.endsWith(`.${base}`)))];
        for (const pattern of allBut(base, names)) closed.add(pattern);
        for (const site of under) expected.open.add(`${site.host}:${site.port}`);
        for (const name of around(base, names)) expected.closed.add(`${name}:443`);
      }
    }
  }

  for (const range of LOOPBACK) closed.add(range);
  const opened = listed.filter(site => site.internal).flatMap(site => internalAddresses(site, own, addresses.get(site.host) ?? []));
  for (const range of PRIVATE) for (const part of without(range, opened)) closed.add(part);
  for (const address of own) {
    if (![...LOOPBACK, ...PRIVATE].some(range => inRange(address, range)) || opened.includes(address)) closed.add(address);
  }
  rules.push(...[...closed].sort().map(resource => ({ allows: false, resource })));
  return { rules, expected: { open: [...expected.open].sort(), closed: [...expected.closed].sort() } };
}

/** Whether the rules depend on the address of this site. */
export function needsAddress(site: Site, others: readonly Rule[]): boolean {
  const ranges = others.some(({ allows, active, resources }) => allows && active && resources.some(resource => isAddress(resource) && resource.includes('/')));
  return site.internal === true || ranges;
}

/** One text per rule, to compare those of the factory with what sbx lists. */
export function ruleKey({ allows, resource, methods, path }: SiteRule): string {
  return [allows ? 'allow' : 'deny', ...(methods === undefined ? [] : [[...methods].sort().join(',')]), resource.toLowerCase(), ...(path === undefined ? [] : [path])].join(' ');
}

/** One entry per site. Full access wins from reading. */
function merged(sites: readonly Site[]): Site[] {
  const found = new Map<string, Site>();
  // A rule for sending has no port, so a name is for reading or for everything on all its ports.
  const full = new Set(sites.filter(site => site.access === 'full').map(site => site.host));
  for (const site of sites) {
    const key = `${site.host}:${site.port}`;
    const internal = site.internal === true || found.get(key)?.internal === true;
    // The narrower one wins: only the factory lists a path.
    const path = site.path ?? found.get(key)?.path;
    found.set(key, { host: site.host, port: site.port, access: full.has(site.host) ? 'full' : 'read', ...(internal && { internal }), ...(path !== undefined && { path }) });
  }
  return [...found.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, site]) => site);
}

function internalAddresses(site: Site, own: readonly string[], addresses: readonly string[]): string[] {
  if (addresses.length === 0) throw new Error(`The address of ${site.host} could not be found. The list says it is in your own network.`);
  for (const address of addresses) {
    if (own.includes(address) || LOOPBACK.some(range => inRange(address, range))) {
      throw new Error(`${site.host} leads to this machine (${address}), and no sandbox may connect to it`);
    }
  }
  return [...addresses];
}

function cannotNarrow(resource: string, site: string): CannotNarrow {
  return new CannotNarrow(
    `One of the sbx rules on this machine allows ${resource}. That includes ${site}, which the sandbox needs, and the factory cannot close the ` +
      `rest of it. Change that rule, for example to names without a pattern: sbx policy ls`
  );
}

/** A resource of sbx in lower case, with its port, or `*` for all ports. */
function parts(resource: string): { host: string; port: string } {
  const lower = resource.toLowerCase();
  if (isAddress(lower)) return { host: lower, port: '*' };
  const [, host = lower, port = '*'] = /^(.*?)(?::(\d+|\*))?$/.exec(lower)!;
  // An IPv6 address with a port is in brackets.
  const bare = /^\[([^\]]+)\]$/.exec(host)?.[1];
  return { host: (bare !== undefined && isAddress(bare) ? bare : host).replace(/\.$/, ''), port };
}

const hasWildcard = (host: string): boolean => /[*?[\]]/.test(host);

/** Whether a pattern of sbx covers a name. `**` stands for any number of parts, also none, and `*` for any part of one. */
export function matches(pattern: string, name: string): boolean {
  const source = pattern
    .split(/(\*\*\.|\*\*|\*|\?|\[[^\]]*\])/)
    .map(piece => {
      if (piece === '**.') return '(?:[^.]+\\.)*';
      if (piece === '**') return '.*';
      if (piece === '*') return '[^.]*';
      if (piece === '?') return '[^.]';
      if (piece.startsWith('[')) return `(?!\\.)${piece.replace(/^\[!/, '[^').replace(/\\/g, '\\\\')}`;
      return piece.replace(/[.\\+^$(){}|\]]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`, 'i').test(name);
}

/** Patterns that together cover `base` and every name under it, except the given ones. */
export function allBut(base: string, names: readonly string[]): string[] {
  const patterns: string[] = [];
  const visit = (suffix: string, under: readonly string[]) => {
    if (!under.includes(suffix)) patterns.push(suffix);
    const labels = new Set(under.filter(name => name !== suffix).map(name => name.slice(0, -suffix.length - 1).split('.').at(-1)!));
    // `**.` in front also covers what is under such a name.
    for (const other of labels.size === 0 ? ['*'] : otherLabels([...labels])) patterns.push(`**.${other}.${suffix}`);
    for (const label of [...labels].sort()) {
      const next = `${label}.${suffix}`;
      visit(next, under.filter(name => name === next || name.endsWith(`.${next}`)));
    }
  };
  visit(base, names);
  return patterns;
}

/** Patterns that cover every label except these, letter by letter. */
function otherLabels(labels: readonly string[]): string[] {
  const patterns: string[] = [];
  const visit = (start: string) => {
    if (start !== '' && !labels.includes(start)) patterns.push(start);
    const next = new Set(labels.filter(label => label.startsWith(start) && label !== start).map(label => label[start.length]!));
    // A hyphen at the end stands for itself.
    const letters = [...next].sort((a, b) => Number(a === '-') - Number(b === '-') || (a < b ? -1 : 1));
    patterns.push(letters.length === 0 ? `${start}?*` : `${start}[^${letters.join('')}]*`);
    for (const letter of [...next].sort()) visit(start + letter);
  };
  visit('');
  return patterns;
}

/**
 * Patterns of sbx for paths that together cover every path but this one. sbx compares paths without looking at the case of
 * letters, and first resolves `//`, `/./` and `%62`: such spellings of the path itself stay open. `?` is no pattern for sbx.
 */
export function allButPath(path: string): string[] {
  const parts = path.slice(1).split('/');
  const any = parts.map(() => '*');
  const shorter = parts.map((_, count) => `/${any.slice(0, count).join('/')}`);
  const others = parts.map((part, at) => {
    const names: string[] = [];
    for (let end = 0; end < part.length; end++) names.push(...(end > 0 ? [part.slice(0, end)] : []), `${part.slice(0, end)}[!${part[end]}]*`);
    // Longer ones, whatever comes next.
    names.push(`${part}[!${part[0]}]*`, `${part}${part[0]}*`);
    return `/${any.with(at, `{${names.join(',')}}`).join('/')}`;
  });
  return [...shorter, ...others, `/${any.join('/')}/*`, `/${any.join('/')}/*/**`];
}

/** Names close to the listed ones that are not listed: one letter more, less or different, one part more, and the base. */
function around(base: string, names: readonly string[]): string[] {
  const near = new Set([base, `x.${base}`, `x.x.${base}`]);
  for (const name of names) {
    if (name === base) continue;
    const [label = '', ...rest] = name.split('.');
    const parent = rest.join('.');
    const other = label.endsWith('x') ? 'y' : 'x';
    for (const changed of [`${label}x`, `x${label}`, label.slice(0, -1), `${label.slice(0, -1)}${other}`, `${label[0] === 'x' ? 'y' : 'x'}${label.slice(1)}`]) {
      if (changed !== '' && !/^-|-$/.test(changed)) near.add(`${changed}.${parent}`);
    }
    near.add(`x.${name}`).add(parent);
  }
  return [...near].filter(name => !names.includes(name));
}
