import { ConfigError, type MachineConfig, readMachineConfig } from '../config/machine.ts';
import { type Account, type GitHub, GitHubError } from '../github/api.ts';
import type { Layout } from '../layout.ts';
import { tryLock } from '../lock.ts';
import type { Swept } from '../sandbox/ticket-sandbox.ts';
import type { Store } from '../state/store.ts';
import { pausedTickets } from '../state/breaker.ts';
import { newMemory, type ReaderMemory, type Recorded, readRepo } from './read.ts';
import type { Labels, Who } from './rules.ts';

// `wozka watch`: docs/poller.md. In the foreground, one pass over every repo at the interval, until it is stopped.

export interface WatchOptions {
  layout: Layout;
  /** Opened only once the lock is taken. */
  openStore: () => Store;
  /** GitHub for a repo, with the signal that stops the call in progress. */
  gitHubFor: (repo: string, signal: AbortSignal) => GitHub;
  /** The sweeper of the sandbox driver. */
  sweep: (store: Store) => Promise<Swept>;
  out: (line: string) => void;
  err: (line: string) => void;
  signal: AbortSignal;
  once?: boolean | undefined;
  json?: boolean | undefined;
  /**
   * What starts runs after each pass, made with the store once it is open: docs/poller.md, "Runs". None with `--once`.
   * Without it, the watcher only records events.
   */
  dispatch?: ((store: Store) => Dispatch) | undefined;
  /** Only tests take another clock and another wait. */
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Starts runs without waiting for them, and ends them when the watcher stops. */
export interface Dispatch {
  /** `who` says, by repo in lower case, who can start work there. */
  pass(who?: ReadonlyMap<string, Who>): Promise<void>;
  stop(): Promise<void>;
}

/** A repo that is watched, with whom it counts. */
interface Watched {
  repo: string;
  gitHub: GitHub;
  who: Who;
  memory: ReaderMemory;
}

class Stopped extends Error {}

/** Runs the watcher. Returns the exit code: 0 when stopped, 1 when it could not start or had to end. */
export async function watch(options: WatchOptions): Promise<number> {
  const { layout, err, signal } = options;
  const unlock = tryLock(layout.watchLock);
  if (unlock === undefined) {
    err(`wozka watch already runs for the factory in ${layout.home}. Only one can run; this one changed nothing.`);
    return 1;
  }
  let store: Store | undefined;
  try {
    let config: MachineConfig;
    try {
      config = readMachineConfig(layout.config);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      err(error.message);
      return 1;
    }
    store = options.openStore();
    const watched = await start(options, config);
    if (watched === undefined) return signal.aborted ? 0 : 1;
    try {
      for (const line of await swept(options, store)) err(line);
    } catch (error) {
      if (signal.aborted) return 0;
      err(`The sandboxes left behind could not be looked at: ${(error as Error).message}`);
    }
    return await passes(options, store, config, watched);
  } finally {
    store?.close();
    unlock();
  }
}

/** The checks at the start: the tokens, whose they are, and the people. Undefined when it is not to go on. */
async function start(options: WatchOptions, config: MachineConfig): Promise<Watched[] | undefined> {
  const { gitHubFor, err, signal } = options;
  const ready: { repo: string; gitHub: GitHub; people: string[] }[] = [];
  let owner: Account | undefined;
  for (const { repo, people } of config.projects) {
    if (signal.aborted) return undefined;
    const gitHub = gitHubFor(repo, signal);
    let theirs: Account;
    try {
      await gitHub.checkToken();
      theirs = await gitHub.tokenOwner();
    } catch (error) {
      if (signal.aborted) return undefined;
      err(`${repo} is not watched: ${(error as Error).message}`);
      continue;
    }
    if (owner !== undefined && theirs.id !== owner.id) {
      err(`${repo} is not watched: its token belongs to ${theirs.login}, and the tokens before it to ${owner.login}. The factory works for one GitHub account; give it a token of ${owner.login} for ${repo}.`);
      continue;
    }
    owner = theirs;
    ready.push({ repo, gitHub, people });
  }
  if (owner === undefined) {
    err('No repo can be watched. Nothing was read.');
    return undefined;
  }
  const watched: Watched[] = [];
  for (const { repo, gitHub, people } of ready) {
    const ids = new Set<number>();
    for (const login of people) {
      if (signal.aborted) return undefined;
      let account: Account | undefined;
      try {
        account = await gitHub.account(login);
      } catch (error) {
        if (signal.aborted) return undefined;
        err(`The login ${login} on the list of ${repo} could not be looked up: ${(error as Error).message} Nothing was read; start wozka watch again.`);
        return undefined;
      }
      if (account === undefined) {
        err(`The login ${login} on the list of ${repo} is not on GitHub. Correct it in ${options.layout.config}. Nothing was read.`);
        return undefined;
      }
      ids.add(account.id);
    }
    watched.push({ repo, gitHub, who: { developer: owner.id, people: ids }, memory: newMemory() });
  }
  return watched;
}

async function swept({ sweep, signal }: WatchOptions, store: Store): Promise<string[]> {
  if (signal.aborted) return [];
  const { done, failed } = await sweep(store);
  return [...done, ...failed.map(line => `Could not clean up: ${line}`)];
}

async function passes(options: WatchOptions, store: Store, config: MachineConfig, watched: Watched[]): Promise<number> {
  const dispatcher = options.once ? undefined : options.dispatch?.(store);
  try {
    return await passesWith(options, store, config, watched, dispatcher);
  } finally {
    // Ctrl-C, or the end of the watcher: its runs end with it, and are recorded before the store is closed.
    await dispatcher?.stop();
  }
}

async function passesWith(options: WatchOptions, store: Store, config: MachineConfig, watched: Watched[], dispatcher: Dispatch | undefined): Promise<number> {
  const { out, err, signal, once, json, now = Date.now, sleep = abortableSleep } = options;
  const labels: Labels = { trigger: config.trigger.label, approved: config.labels.approved, mode: config.trigger.mode };
  const checkStop = () => {
    if (signal.aborted) throw new Stopped();
  };
  /** When GitHub said to wait, per repo. */
  const waits = new Map<string, number>();
  /** The pauses that were said, by ticket and moment: a new pause of the same ticket is said again. */
  const paused = new Set<string>();
  const printed: Recorded[] = [];
  const print = (events: Recorded[]) => {
    if (json) printed.push(...events);
    else for (const event of events) out(lineOf(event));
  };
  try {
    while (!signal.aborted) {
      const started = now();
      for (const { repo, gitHub, who, memory } of watched) {
        if (signal.aborted) break;
        if ((waits.get(repo) ?? 0) > now()) continue;
        try {
          print(await readRepo({ repo, gitHub, store, layout: options.layout, who, labels, memory, say: err, checkStop, now }));
        } catch (error) {
          if (error instanceof Stopped || signal.aborted) break;
          if (!(error instanceof GitHubError)) throw error;
          if (error.waitUntil !== undefined) {
            if (!waits.has(repo) || waits.get(repo)! <= now()) err(`${repo}: GitHub asks to wait until ${new Date(error.waitUntil).toISOString()}. It is read again then.`);
            waits.set(repo, error.waitUntil);
          } else {
            err(`${repo}: ${error.message} It is read again in the next pass, from where reading stopped.`);
          }
        }
      }
      if (!signal.aborted) for (const line of pausedLines(store, watched, paused)) err(line);
      if (!signal.aborted) await dispatcher?.pass(new Map(watched.map(({ repo, who }) => [repo.toLowerCase(), who])));
      if (once) break;
      await sleep(Math.max(0, started + config.interval * 1000 - now()), signal);
    }
  } catch (error) {
    err(`${(error as Error).message}\nwozka watch stopped. Start it again.`);
    if (json) out(JSON.stringify({ events: printed.map(jsonOf) }));
    return 1;
  }
  if (json) out(JSON.stringify({ events: printed.map(jsonOf) }));
  return 0;
}

/** A line for each paused ticket of a watched repo that was not said yet. Never a text of GitHub. */
function pausedLines(store: Store, watched: Watched[], said: Set<string>): string[] {
  const repos = new Set(watched.map(({ repo }) => repo.toLowerCase()));
  const lines: string[] = [];
  for (const { id, ticket, reason, pausedAt } of pausedTickets(store)) {
    const key = `${id} ${pausedAt}`;
    if (!repos.has(ticket.tracker.toLowerCase()) || said.has(key)) continue;
    said.add(key);
    lines.push(
      `${ticket.tracker} #${ticket.key}: paused, because the factory ${reason === 'runs' ? 'started more runs' : 'posted more comments'} on it than the limits allow. ` +
        `Nothing more happens on it until you run: wozka resume ${ticket.tracker}/${ticket.key}`
    );
  }
  return lines;
}

/** One line per event: never a text of GitHub but the login. */
export function lineOf({ repo, thread, kind, key, by, ticket }: Recorded): string {
  const of = ticket.key === String(thread) ? '' : ` (ticket #${ticket.key})`;
  return `${repo} #${thread}${of}: ${kind} by ${by?.login ?? 'nobody GitHub names'} [${key}]`;
}

const jsonOf = ({ repo, thread, kind, key, by, ticket }: Recorded) => ({ repo, thread, ticket: Number(ticket.key), kind, key, by: by?.login ?? null });

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
