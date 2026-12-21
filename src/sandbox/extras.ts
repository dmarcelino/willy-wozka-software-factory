import { createHash } from 'node:crypto';
import type { RepoFiles } from '../worktree/clone.ts';
import { checkedVersion, type Tool, TOOLS, type ToolVersion } from './presets.ts';
import { type Site, siteName } from './sites.ts';

/** Where a repo asks for more than its presets give. Only the one on the base branch counts. */
export const EXTRAS_FILE = '.wozka/sandbox.yaml';

const FILE_LIMIT = 64_000;
const MOST_SITES = 50;

/** What a repo asks for. It counts only when the developer approved exactly this content. */
export interface Extras {
  sites: Site[];
  tools: ToolVersion[];
  /** The SHA-256 of the file, for `approve` and `isApproved`. */
  sha256: string;
}

/** Throws when the file holds anything the factory does not know, so that a typing mistake does not go unnoticed. */
export async function readExtras(files: RepoFiles): Promise<Extras | undefined> {
  const folder = EXTRAS_FILE.split('/')[0]!;
  // On a Mac, `.Wozka/Sandbox.yaml` looks like the same file.
  const names = [...files.names.keys()].filter(name => name.toLowerCase() === EXTRAS_FILE || name.toLowerCase() === folder);
  if (names.length === 0) return undefined;
  const other = names.find(name => name !== EXTRAS_FILE);
  if (other !== undefined) throw wrong(`there is ${other} on the base branch in its place`);
  if (files.names.get(EXTRAS_FILE) !== 'file') throw wrong('it is not a file but a link');
  return parseExtras(await files.read(EXTRAS_FILE, FILE_LIMIT));
}

export function parseExtras(text: string): Extras {
  let content: unknown;
  try {
    content = Bun.YAML.parse(text);
  } catch (error) {
    throw wrong((error as Error).message);
  }
  const at = (value: string) => {
    const line = text.split('\n').findIndex(line => line.includes(value));
    return line === -1 ? '' : ` (line ${line + 1})`;
  };
  // A second one would take the place of the first without a word.
  for (const name of ['sites', 'tools']) {
    if ((text.match(new RegExp(`^["']?${name}["']?\\s*:`, 'gm')) ?? []).length > 1) throw wrong(`"${name}" is there twice`);
  }
  const { sites = [], tools = {}, ...rest } = settings(content ?? {}, 'the file');
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) throw wrong(`"${unknown}" is not a setting${at(unknown)}. There are "sites" and "tools"`);
  if (!Array.isArray(sites)) throw wrong('"sites" has to be a list');
  if (sites.length > MOST_SITES) throw wrong(`it names more than ${MOST_SITES} sites`);

  return {
    sites: sites.map(site => siteOf(site, at)),
    tools: Object.entries(settings(tools, '"tools"')).map(([name, version]) => toolOf(name, version, at)),
    sha256: createHash('sha256').update(text).digest('hex'),
  };
}

/** What the developer decides about, the way out for code first. */
export function describeExtras({ sites, tools }: Extras): string {
  const row = ({ host, port, access, internal }: Site) =>
    `  ${host}${port === 443 ? '' : `:${port}`}${internal ? ', in your own network' : ''}: ${access === 'full' ? 'FULL ACCESS. An agent can send code and data there' : 'for reading'}`;
  const ordered = [...sites.filter(site => site.access === 'full'), ...sites.filter(site => site.access !== 'full')];
  return [
    ...(ordered.length > 0 ? ['Sites:', ...ordered.map(row)] : []),
    ...(tools.length > 0 ? ['Tools:', ...tools.map(({ tool, version }) => `  ${tool} ${version}`)] : []),
  ].join('\n') || 'Nothing';
}

type At = (value: string) => string;

function siteOf(entry: unknown, at: At): Site {
  const { host: named, access = 'read', internal = false, ...rest } = typeof entry === 'string' ? { host: entry } as Record<string, unknown> : settings(entry, 'each of the "sites"');
  if (typeof named !== 'string') throw wrong('each of the "sites" has to be a name, or have a "host"');
  const [unknown] = Object.keys(rest);
  if (unknown !== undefined) throw wrong(`"${unknown}" is not a setting of a site${at(unknown)}. There are "host", "access" and "internal"`);
  if (access !== 'read' && access !== 'full') throw wrong(`"access" of ${named} has to be "read" or "full"${at(named)}`);
  if (typeof internal !== 'boolean') throw wrong(`"internal" of ${named} has to be true or false${at(named)}`);

  const [, name = '', port = '443'] = /^(.*?)(?::(\d{1,5}))?$/s.exec(named)!;
  let host: string;
  try {
    host = siteName(name);
  } catch (error) {
    throw wrong(`${(error as Error).message}${at(named)}`);
  }
  if (Number(port) < 1 || Number(port) > 65_535) throw wrong(`${port} is not a port${at(named)}`);
  return { host, port: Number(port), access, ...(internal && { internal }) };
}

function toolOf(name: string, version: unknown, at: At): ToolVersion {
  if (!(TOOLS as readonly string[]).includes(name)) throw wrong(`"${name}" is not a tool the factory can install${at(name)}. It can install ${TOOLS.join(', ')}`);
  if (typeof version !== 'string' && !Number.isInteger(version)) throw wrong(`the version of ${name} has to be in quotes${at(name)}`);
  const checked = checkedVersion(name as Tool, String(version));
  if (checked === undefined) throw wrong(`${JSON.stringify(String(version).slice(0, 60))} is not a version of ${name} the factory can install${at(name)}`);
  return { tool: name as Tool, version: checked, from: EXTRAS_FILE };
}

function settings(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong(`${what} has to hold settings`);
  return value as Record<string, unknown>;
}

const wrong = (what: string) => new Error(`${EXTRAS_FILE} on the base branch cannot be used: ${what}. No sandbox was made.`);
