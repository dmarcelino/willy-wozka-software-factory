import { randomInt } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { margin } from '../cli/ask.ts';
import type { Layout } from '../layout.ts';
import { waitForLock } from '../lock.ts';
import { nameOf, ticketNamed } from '../sandbox/shell.ts';
import { assertNoPullRequest, openSpecNamed, specNameOf } from '../spec/open.ts';
import { pauseOf } from '../state/breaker.ts';
import { openStore, type Store } from '../state/store.ts';
import { findWorktree } from '../state/worktrees.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { ACTIONS, type ConfigChange, planChange } from './config-change.ts';
import { mcpSource, type Source } from './source.ts';

// What a session asked for and only the developer decides: docs/mcp.md. A request is a file in the factory's folder and
// holds plain arguments, no reason and no other text. Making one changes nothing else. Nothing here applies one: that is
// `wozka requests confirm`, in a terminal.

export const REQUEST_KINDS = ['config', 'approve', 'resume', 'drop'] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

/** What each kind asks for. */
export interface RequestArguments {
  config: ConfigChange;
  /** A repo and a branch of it, or a ticket such as `github.com/acme/webshop/12`. */
  approve: { what: string; base?: string | undefined };
  resume: { ticket: string };
  /** `github.com/acme/webshop/export-orders`. */
  drop: { spec: string };
}

export type PendingRequest = { [K in RequestKind]: { version: 1; id: string; kind: K; createdAt: string; source: Source; args: RequestArguments[K] } }[RequestKind];

/** A request as it is listed. One that cannot be read has `problem`, and nothing else but its id is known of it. */
export interface ListedRequest {
  id: string;
  kind?: RequestKind | undefined;
  /** What it asks for, in the factory's words with the plain arguments, on one line and safe to show. */
  asks: string;
  createdAt?: string | undefined;
  source?: Source | undefined;
  problem?: string | undefined;
}

type Place = Pick<Layout, 'requests' | 'requestsLock'>;

const VERSION = 1;
/** So many can wait at a time. */
export const MAX_REQUESTS = 20;
export const EXPIRES_MS = 7 * 24 * 3_600_000;
/** No letters and digits that look alike. */
const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';
const ID_LENGTH = 6;
/** What a file in the folder can be called, for one that somebody else put there too. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const MAX_BYTES = 64 * 1024;
/** How much of what a request asks for is listed. The whole is shown before it is confirmed. */
const MAX_LISTED = 300;

export const confirmCommand = (id: string): string => `wozka requests confirm ${id}`;
export const rejectCommand = (id: string): string => `wozka requests reject ${id}`;

/** The keys that each kind's arguments can have, the needed ones first. All are text. */
const ARGUMENTS: Record<RequestKind, { needed: readonly string[]; optional: readonly string[] }> = {
  config: { needed: ['action', 'key'], optional: ['value', 'project'] },
  approve: { needed: ['what'], optional: ['base'] },
  resume: { needed: ['ticket'], optional: [] },
  drop: { needed: ['spec'], optional: [] },
};

/** What a request asks for, on one line. */
export function describeRequest({ kind, args }: Pick<PendingRequest, 'kind' | 'args'>): string {
  const { action, key, value, project, what, base, ticket, spec } = args as Record<string, string | undefined>;
  const text =
    kind === 'config'
      ? `change the configuration: ${action} ${key}${value === undefined ? '' : ` ${value}`}${project === undefined ? '' : `, of the project ${project}`}`
      : kind === 'approve'
        ? `approve the files of ${what}${base === undefined ? '' : `, branch ${base}`}`
        : kind === 'resume'
          ? `end the pause of ticket ${ticket}`
          : `drop the spec ${spec}`;
  const shown = [...visibleName(text)];
  return shown.length > MAX_LISTED ? `${shown.slice(0, MAX_LISTED).join('')} … (more is shown when you confirm it)` : shown.join('');
}

export type ReadRequest = { request: PendingRequest; bytes: Buffer; problem?: undefined } | { problem: string; request?: undefined };

/** Reads one request, from one look at its file. Whatever does not fit exactly is a problem, and never guessed. */
export function readRequest({ requests }: Pick<Place, 'requests'>, id: string): ReadRequest | undefined {
  const path = join(requests, `${id}.json`);
  if (!NAME.test(id) || lstatSync(path, { throwIfNoEntry: false }) === undefined) return undefined;
  let bytes: Buffer;
  let file: number | undefined;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const { mode, uid, size, nlink } = fstatSync(file);
    if ((mode & constants.S_IFMT) !== constants.S_IFREG || nlink !== 1) return { problem: 'It is not a plain file' };
    if (uid !== process.getuid!()) return { problem: 'It belongs to another account' };
    if ((mode & 0o022) !== 0) return { problem: 'It can be changed by other accounts' };
    if (size > MAX_BYTES) return { problem: 'It is larger than any request' };
    bytes = readFileSync(file);
  } catch {
    return { problem: 'It cannot be opened as a plain file' };
  } finally {
    if (file !== undefined) closeSync(file);
  }
  let found: unknown;
  try {
    found = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { problem: 'It is not in the form of a request' };
  }
  const { version, kind } = (found ?? {}) as Record<string, unknown>;
  if (typeof version === 'number' && version > VERSION) return { problem: 'It is from a newer version of the factory' };
  if (version === VERSION && typeof kind === 'string' && !(REQUEST_KINDS as readonly string[]).includes(kind)) return { problem: 'It is of a kind that this version of the factory does not know' };
  const request = checkedRequest(found, id);
  return request === undefined ? { problem: 'It is not in the form of a request' } : { request, bytes };
}

const hasOnly = (value: unknown, needed: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && needed.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => needed.includes(key) || optional.includes(key));

function checkedRequest(found: unknown, name: string): PendingRequest | undefined {
  if (!hasOnly(found, ['version', 'id', 'kind', 'createdAt', 'source', 'args'])) return undefined;
  const { version, id, kind, createdAt, source, args } = found;
  if (version !== VERSION || id !== name || typeof createdAt !== 'string' || !TIME.test(createdAt) || Number.isNaN(Date.parse(createdAt))) return undefined;
  // One from the future would never expire.
  if (Date.parse(createdAt) > Date.now() + 24 * 3_600_000) return undefined;
  if (!hasOnly(source, ['via', 'client']) || source.via !== 'mcp' || !Bun.deepEquals(mcpSource(source.client), source)) return undefined;
  const { needed, optional } = ARGUMENTS[kind as RequestKind];
  if (!hasOnly(args, needed, optional) || !Object.values(args).every(value => typeof value === 'string')) return undefined;
  if (kind === 'config' && !(ACTIONS as readonly unknown[]).includes(args.action)) return undefined;
  return found as unknown as PendingRequest;
}

export const isExpired = ({ createdAt }: Pick<PendingRequest, 'createdAt'>, now = Date.now()): boolean => now - Date.parse(createdAt) >= EXPIRES_MS;

const namesIn = ({ requests }: Pick<Place, 'requests'>): string[] =>
  existsSync(requests) ? readdirSync(requests).filter(name => name.endsWith('.json')).map(name => name.slice(0, -'.json'.length)).sort() : [];

/** The requests that wait, oldest first, and then those that cannot be read. Makes nothing and removes nothing. */
export function listRequests(place: Pick<Place, 'requests'>, now = Date.now()): ListedRequest[] {
  const listed = namesIn(place).flatMap((name): ListedRequest[] => {
    const read = NAME.test(name) ? readRequest(place, name) : { problem: `Its name is none of a request. Remove the file from ${place.requests} by hand` };
    // Confirmed or rejected since the names were read.
    if (read === undefined) return [];
    if (read.problem !== undefined) return [{ id: visibleName(name), asks: 'something that cannot be read', problem: read.problem }];
    const { id, kind, createdAt, source } = read.request;
    return isExpired(read.request, now) ? [] : [{ id, kind, asks: describeRequest(read.request), createdAt, source }];
  });
  return listed.sort((one, other) => (one.createdAt ?? '~').localeCompare(other.createdAt ?? '~'));
}

/** What a request asks for and who asked, with something in front of every line the terminal makes of it: no value looks like a line of the factory. */
export const askedFor = (asks: string, source: Source | undefined, columns: number): string[] =>
  [asks, ...(source?.via === 'mcp' ? [`asked through the MCP server, by a client that says it is ${source.client}`] : [])].flatMap(line => margin('  │ ', line, columns));

/** A text for each request that was not named yet, for `wozka watch`. */
export function newRequestLines(place: Pick<Place, 'requests'>, said: Set<string>, columns = 80): string[] {
  return listRequests(place).flatMap(({ id, asks, source, problem }) => {
    if (said.has(id)) return [];
    said.add(id);
    if (problem !== undefined) return [`The request ${id} cannot be read. ${problem}. To remove it: ${rejectCommand(id)}`];
    return [[`The request ${id} waits for you. See and confirm it with: ${confirmCommand(id)}`, ...askedFor(asks, source, columns)].join('\n')];
  });
}

/** Removes a request, also one that cannot be read. Returns whether it was there. */
export function removeRequest({ requests }: Pick<Place, 'requests'>, id: string): boolean {
  const path = join(requests, `${id}.json`);
  if (!NAME.test(id) || lstatSync(path, { throwIfNoEntry: false }) === undefined) return false;
  rmSync(path, { recursive: true, force: true });
  return true;
}

export interface Asked {
  id: string;
  asks: string;
  /** The same was asked before, and that request still waits. */
  again: boolean;
}

type Wish = { [K in RequestKind]: { kind: K; args: RequestArguments[K] } }[RequestKind];

/** Makes the request, or finds the one that asks for the same. */
async function ask(place: Place, wish: Wish, source: Source, now = Date.now()): Promise<Asked> {
  const { requests, requestsLock } = place;
  const unlock = await waitForLock(requestsLock, 'the requests', 5_000);
  try {
    mkdirSync(requests, { recursive: true, mode: 0o700 });
    // Left behind by a process that was killed while it wrote.
    for (const name of readdirSync(requests)) if (name.startsWith('.new-')) rmSync(join(requests, name), { recursive: true, force: true });
    const names = namesIn(place);
    let waiting = 0;
    const same = JSON.stringify([wish.kind, sorted(wish.args)]);
    for (const name of names) {
      const read = NAME.test(name) ? readRequest(place, name) : undefined;
      if (read?.request === undefined) waiting++;
      else if (isExpired(read.request, now)) removeRequest(place, name);
      else if (JSON.stringify([read.request.kind, sorted(read.request.args)]) === same) return { id: name, asks: describeRequest(read.request), again: true };
      else waiting++;
    }
    if (waiting >= MAX_REQUESTS) throw new Told(`${waiting} requests wait for the developer already, and no more can, so nothing was asked for. They see them with: wozka requests`);
    let id: string;
    do id = Array.from({ length: ID_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    while (names.includes(id));
    const file = join(requests, `.new-${id}`);
    writeFileSync(file, `${JSON.stringify({ version: VERSION, id, kind: wish.kind, createdAt: new Date(now).toISOString(), source: { ...source }, args: wish.args }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    try {
      // Whole under its name at once. The name is free: whoever makes a request holds the lock.
      renameSync(file, join(requests, `${id}.json`));
    } finally {
      rmSync(file, { force: true });
    }
    return { id, asks: describeRequest(wish), again: false };
  } finally {
    unlock();
  }
}

const sorted = (args: object): [string, unknown][] => Object.entries(args).filter(([, value]) => value !== undefined).sort(([one], [other]) => (one < other ? -1 : 1));

// What can be asked for. Each is checked as its command would, without a call to anybody, and written in one way, so that
// the same wish is the same request.

/** A change of a security setting. Undefined when the setting has that value already. */
export async function askConfig(layout: Layout, change: ConfigChange, source: Source, now?: number): Promise<Asked | undefined> {
  const plan = planChange(layout.config, change);
  return plan && (await ask(layout, { kind: 'config', args: plan.change }, source, now));
}

export async function askApproval(layout: Layout, { what, base }: RequestArguments['approve'], source: Source, now?: number): Promise<Asked> {
  let args: RequestArguments['approve'];
  if (/^github\.com\/[^/]*\/[^/]*$/i.test(what)) {
    try {
      args = { what: checkedRepo(what).toLowerCase(), ...(base !== undefined && { base: branchOf(base) }) };
    } catch (error) {
      throw error instanceof Told ? error : new Told((error as Error).message);
    }
  } else {
    if (base !== undefined) throw new Told('A branch is for a repo. A ticket has its own base branch');
    args = { what: withStore(layout, store => {
      const ticket = ticketNamed(store, what);
      if (findWorktree(store, ticket) === undefined) throw new Told(`Ticket ${nameOf(ticket)} has no worktree yet. Ask for the approval of its repo`);
      return nameOf(ticket);
    }) };
  }
  return await ask(layout, { kind: 'approve', args }, source, now);
}

/** Roughly what git takes for the name of a branch. Git itself says it when the request is confirmed. */
function branchOf(name: string): string {
  if (!/^[A-Za-z0-9_][\w./+-]{0,199}$/.test(name) || name.includes('..')) throw new Told(`"${visibleName(name)}" is not the name of a branch`);
  return name;
}

export async function askResume(layout: Layout, name: string, source: Source, now?: number): Promise<Asked> {
  const ticket = withStore(layout, store => {
    const found = ticketNamed(store, name);
    if (pauseOf(store, found) === undefined) throw new Told(`The factory has not paused ticket ${nameOf(found)}, so there is nothing to end.`);
    return nameOf(found);
  });
  return await ask(layout, { kind: 'resume', args: { ticket } }, source, now);
}

export async function askDrop(layout: Layout, name: string, source: Source, now?: number): Promise<Asked> {
  const spec = withStore(layout, store => {
    const found = openSpecNamed(store, name);
    assertNoPullRequest(store, found, 'Close the pull request to end the spec.');
    return `${found.tracker}/${specNameOf(found)}`;
  });
  return await ask(layout, { kind: 'drop', args: { spec } }, source, now);
}

/** Opens the store for this one look, and makes none. */
function withStore<T>(layout: Layout, work: (store: Store) => T): T {
  if (!existsSync(layout.state)) throw new Told('The factory has no ticket yet.');
  const store = openStore(layout);
  try {
    return work(store);
  } finally {
    store.close();
  }
}
