import { CiGates, type OnlyRead } from '../ci/gates.ts';
import { appAt, ConfigError, type MachineConfig, placeOf, type Project, readMachineConfig, reposIn } from '../config/machine.ts';
import { lookForOutsideChange } from '../control/config-log.ts';
import { newRequestLines } from '../control/requests.ts';
import { type Account, type GitHub, GitHubError } from '../github/api.ts';
import type { InstalledApp } from '../github/app.ts';
import { saysNoToken } from '../github/token.ts';
import { Jira, JiraError } from '../jira/api.ts';
import { type InformPlace, jiraStart, resolvePeople, UnknownPerson } from '../jira/people.ts';
import { storedJiraTokens } from '../jira/token.ts';
import { credentialStore } from '../credentials/store.ts';
import type { JiraWho } from '../jira/types.ts';
import type { Layout } from '../layout.ts';
import { BusyError, waitForLock } from '../lock.ts';
import type { Swept } from '../sandbox/ticket-sandbox.ts';
import type { Store } from '../state/store.ts';
import { pausedTickets } from '../state/breaker.ts';
import { isJiraTicket } from '../state/jira.ts';
import { openPullRequestsIn } from '../state/threads.ts';
import { lineName, type Ref } from '../state/tickets.ts';
import { type JiraMemory, type JiraRecorded, newJiraMemory, readJira } from './jira/read.ts';
import { nameOf } from './jira/rules.ts';
import { newMemory, type ReaderMemory, type Recorded, readRepo } from './read.ts';
import type { Labels, Who } from './rules.ts';
import { OtherRepoFailed } from './thread.ts';
import { visibleName } from '../visible.ts';

// `wozka watch`: docs/poller.md. In the foreground, one pass over every repo at the interval, until it is stopped.

export interface WatchOptions {
  layout: Layout;
  /** Opened only once the lock is taken. */
  openStore: () => Store;
  /** GitHub for a repo, with the signal that stops the call in progress. */
  gitHubFor: (repo: string, signal: AbortSignal) => GitHub;
  /** The GitHub App with this id, when it can post in the repo. Throws with what to do when it cannot. */
  appFor: (repo: string, id: number, signal: AbortSignal) => Promise<InstalledApp>;
  /** The same as `gitHubFor` for a Jira site, as the account with this address. Without it, with the token that the developer stored. */
  jiraFor?: (site: string, email: string, signal: AbortSignal) => Jira;
  /** The sweeper of the sandbox driver. */
  sweep: (store: Store) => Promise<Swept>;
  out: (line: string) => void;
  err: (line: string) => void;
  signal: AbortSignal;
  once?: boolean | undefined;
  json?: boolean | undefined;
  /**
   * What starts runs after each pass, made with the store once it is open: docs/poller.md, "Runs". None with `--once`.
   * Without it, the watcher only records events. `ciAllows` says for a ticket whether the CI of its repos lets a run start,
   * and `ciAllowsRepo` for a repo that a run turns out to push to.
   */
  dispatch?: ((store: Store, ciAllows: (ticket: Ref, alone?: boolean) => boolean, ciAllowsRepo: (repo: string) => boolean) => Dispatch) | undefined;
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
  /** For a submodule: the repo that lists it. */
  superproject?: string | undefined;
  gitHub: GitHub;
  who: Who;
  memory: ReaderMemory;
}

const jiraOf = (layout: Layout) => (site: string, email: string, signal: AbortSignal): Jira => new Jira({ site, email, signal, tokens: storedJiraTokens(credentialStore(layout)) });

/** A Jira project that is watched, with whom it counts there. */
interface WatchedJira {
  site: string;
  project: string;
  jira: Jira;
  /** Those of its entry, also one that is not watched. */
  repos: string[];
  submodules: string[];
  who: JiraWho;
  informs: Pick<InformPlace, 'inform' | 'roleMembers'>;
  memory: JiraMemory;
}

interface Sources {
  repos: Watched[];
  jira: WatchedJira[];
  apps: Apps;
  gates: CiGates;
}

/** What is known of the apps that post in the watched repos. */
interface Apps {
  /** Their accounts, for the rules: each repo has this same set. One stays in it until the watcher ends. */
  accounts: Set<number>;
  /** The apps by their id whose account is known. */
  known: Set<number>;
  /** What was looked up, as `<id> <repo>`, and why it failed. */
  looked: Set<string>;
  said: Set<string>;
  /** Until when GitHub asked to wait, by the app's id. */
  waits: Map<number, number>;
}

class Stopped extends Error {}

/** Runs the watcher. Returns the exit code: 0 when stopped, 1 when it could not start or had to end. */
export async function watch(options: WatchOptions): Promise<number> {
  const { layout, err, signal } = options;
  // Not at the first refusal: `wozka status` holds it for a moment to see whether a watcher runs.
  const unlock = await waitForLock(layout.watchLock, 'another wozka watch', 500).catch(error => {
    if (error instanceof BusyError) return undefined;
    throw error;
  });
  if (unlock === undefined) {
    err(`wozka watch already runs for the factory in ${layout.home}. Only one can run; this one changed nothing.`);
    return 1;
  }
  let store: Store | undefined;
  try {
    try {
      await lookForOutsideChange(layout, signal);
    } catch (error) {
      if (signal.aborted) return 0;
      err(`Whether ${layout.config} was changed outside the factory's commands could not be logged: ${(error as Error).message}`);
    }
    let config: MachineConfig;
    try {
      config = readMachineConfig(layout.config);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      err(error.message);
      return 1;
    }
    store = options.openStore();
    const watched = await start(options, config, store);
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
async function start(options: WatchOptions, config: MachineConfig, store: Store): Promise<Sources | undefined> {
  const { gitHubFor, err, signal } = options;
  const onlyRead: OnlyRead[] = [];
  const ready: { repo: string; superproject?: string | undefined; gitHub: GitHub; project: Project }[] = [];
  let owner: Account | undefined;
  for (const project of config.projects) {
    const [own, submodules]: [typeof ready, typeof ready] = [[], []];
    let visibility: 'public' | 'private' | undefined;
    for (const repo of reposIn(project)) {
      if (signal.aborted) return undefined;
      const superproject = project.repos.includes(repo) ? undefined : project.repos[0]!;
      const gitHub = gitHubFor(repo, signal);
      let theirs: Account;
      try {
        const found = await gitHub.checkToken();
        if (superproject === undefined) visibility = found.visibility;
        // Tickets only read the code of such a repo. One that still has a pull request there got it before that.
        else if (found.visibility === 'public' && visibility !== 'public') {
          onlyRead.push({ repo, superproject, gitHub });
          if (openPullRequestsIn(store, repo).length === 0) {
            err(`${repo} is not watched: it is public and ${superproject} ${visibility === undefined ? 'could not be read' : 'is not, so tickets there only read its code'}.`);
            continue;
          }
        }
        theirs = await gitHub.tokenOwner();
      } catch (error) {
        if (signal.aborted) return undefined;
        const { message } = error as Error;
        // For a submodule that is no mistake: without a token, tickets only read its code.
        if (superproject !== undefined && saysNoToken(repo, message)) {
          onlyRead.push({ repo, superproject, gitHub });
          err(`${repo} is not watched: it has no token, so tickets of ${superproject} only read its code.`);
        } else err(`${repo} is not watched: ${message}`);
        continue;
      }
      if (owner !== undefined && theirs.id !== owner.id) {
        err(`${repo} is not watched: its token belongs to ${theirs.login}, and the tokens before it to ${owner.login}. The factory works for one GitHub account; give it a token of ${owner.login} for ${repo}.`);
        continue;
      }
      owner = theirs;
      (superproject === undefined ? own : submodules).push({ repo, superproject, gitHub, project });
    }
    // The submodules first: the record of a ticket is taken in the pass over its own repo.
    ready.push(...submodules, ...own);
  }
  if (owner === undefined) {
    err('No repo can be watched. Nothing was read.');
    return undefined;
  }
  const apps: Apps = { accounts: new Set(), known: new Set(), looked: new Set(), said: new Set(), waits: new Map() };
  await lookUpApps(options, config, ready.map(({ repo }) => repo), apps);
  if (signal.aborted) return undefined;
  const repos: Watched[] = [];
  /** The people of a project, looked up once for all its repos. */
  const people = new Map<Project, Set<number>>();
  for (const { repo, superproject, gitHub, project } of ready) {
    const ids = people.get(project) ?? new Set<number>();
    for (const { github: login } of people.has(project) ? [] : project.people) {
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
    people.set(project, ids);
    repos.push({ repo, superproject, gitHub, who: { developer: owner.id, people: ids, apps: apps.accounts }, memory: newMemory() });
  }
  const jira = await startJira(options, config, repos);
  if (jira === undefined) return undefined;
  const gates = new CiGates({ repos, onlyRead, store, config, out: options.json ? err : options.out, err, signal, now: options.now });
  await gates.look(config);
  return signal.aborted ? undefined : { repos, jira, apps, gates };
}

/**
 * Looks up the apps that post in the watched repos, for the rules: each once per repo, and one whose account is not known yet
 * again in each pass. Says which app posts where, and once per app and reason why one cannot: those repos are read all the
 * same, and no run starts there.
 */
async function lookUpApps({ appFor, err, signal, now = Date.now }: WatchOptions, config: MachineConfig, repos: readonly string[], { accounts, known, looked, said, waits }: Apps): Promise<void> {
  /** What is said, with the repos it is about. */
  const lines = new Map<string, { repos: string[]; line: (repos: string) => string }>();
  const say = (key: string, repo: string, line: (repos: string) => string) => {
    const same = lines.get(key);
    if (same === undefined) lines.set(key, { repos: [repo], line });
    else same.repos.push(repo);
  };
  for (const repo of repos) {
    const app = appAt(config, repo);
    if (app === undefined || (looked.has(`${app.id} ${repo}`) && known.has(app.id)) || (waits.get(app.id) ?? 0) > now()) continue;
    if (signal.aborted) return;
    try {
      const { slug, account } = await appFor(repo, app.id, signal);
      accounts.add(account);
      known.add(app.id);
      say(`${app.id}`, repo, names => `The GitHub App ${visibleName(slug)} (${app.id}) posts the factory's comments in ${names}.`);
    } catch (error) {
      if (signal.aborted) return;
      const { message } = error as Error;
      if (error instanceof GitHubError && error.waitUntil !== undefined) waits.set(app.id, error.waitUntil);
      const reason = `${app.id} ${message.replaceAll(repo, '')}`;
      if (!said.has(`${reason} ${repo}`)) say(reason, repo, names => `No run starts in ${names} until its GitHub App can post there. It is read as usual. ${message}`);
      said.add(`${reason} ${repo}`);
    }
    looked.add(`${app.id} ${repo}`);
  }
  for (const { repos: names, line } of lines.values()) err(line(names.join(', ')));
}

/** The configuration as it is now. One with a mistake is said where a run starts, and here the one before goes on. */
function configNow(layout: Layout, before: MachineConfig): MachineConfig {
  try {
    return readMachineConfig(layout.config);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return before;
  }
}

/**
 * The same for the Jira projects: a site that cannot be used is named and not read, and so is a project that Jira does not
 * show. A listed person that Jira does not know stops the start. Undefined when it is not to go on.
 */
async function startJira({ layout, jiraFor = jiraOf(layout), err, signal }: WatchOptions, config: MachineConfig, repos: readonly Watched[]): Promise<WatchedJira[] | undefined> {
  const watched: WatchedJira[] = [];
  /** Each site is asked once whose its token is. Undefined for one that cannot be used. */
  const sites = new Map<string, { jira: Jira; developer: string } | undefined>();
  for (const { tracker, repos: theirs, submodules = [], people, inform, tickets } of config.projects) {
    if (tracker === undefined) continue;
    const { site, project } = tracker;
    const place = `${site} ${project}`;
    if (signal.aborted) return undefined;
    if (!sites.has(site)) {
      sites.set(site, undefined);
      try {
        const jira = jiraFor(site, config.jira[site]!.email, signal);
        const developer = await jira.myself();
        if (developer.type !== 'atlassian') throw new Error('Its token belongs to an app or a customer of a service desk, and has to be that of a person.');
        sites.set(site, { jira, developer: developer.id });
      } catch (error) {
        if (signal.aborted) return undefined;
        err(`${site} is not watched. The repos of its projects are read on GitHub as usual. ${(error as Error).message}`);
      }
    }
    const at = sites.get(site);
    if (at === undefined) continue;
    if (!theirs.some(repo => repos.some(other => other.repo === repo))) {
      err(`${place} is not watched: none of the repos for its tickets is.`);
      continue;
    }
    const { jira, developer } = at;
    try {
      if ((await jira.project(project)) === undefined) {
        err(`${place} is not watched: Jira does not show the project ${project} to your account at ${site}. Correct \`tracker.project\` in ${layout.config}, or ask for the right to see it.`);
        continue;
      }
      const found = await resolvePeople(jira, people);
      if (found.without.length > 0) err(`${place}: ${found.without.join(', ')} can start work on GitHub only, because the list names no \`email\` and no \`jira\` account id for them.`);
      const { lines, roleMembers } = await jiraStart(jira, { project, developer, inform, tickets });
      for (const line of lines) err(line);
      watched.push({ site, project, jira, repos: theirs, submodules, who: { developer, people: found.people }, informs: { inform, roleMembers }, memory: newJiraMemory() });
    } catch (error) {
      if (signal.aborted) return undefined;
      if (error instanceof UnknownPerson) {
        err(`${error.message} The list is in ${layout.config}. Nothing was read.`);
        return undefined;
      }
      if (!(error instanceof JiraError)) throw error;
      err(`${place} is not watched until wozka watch is started again. Its repos are read on GitHub as usual. ${error.message}`);
    }
  }
  return watched;
}

async function swept({ sweep, signal }: WatchOptions, store: Store): Promise<string[]> {
  if (signal.aborted) return [];
  const { done, failed } = await sweep(store);
  return [...done, ...failed.map(line => `Could not clean up: ${line}`)];
}

async function passes(options: WatchOptions, store: Store, config: MachineConfig, watched: Sources): Promise<number> {
  const dispatcher = options.once ? undefined : options.dispatch?.(store, (ticket, alone) => watched.gates.allows(ticket, alone), repo => watched.gates.allowsRepo(repo));
  try {
    return await passesWith(options, store, config, watched, dispatcher);
  } finally {
    // Ctrl-C, or the end of the watcher: its runs end with it, and are recorded before the store is closed.
    await dispatcher?.stop();
  }
}

async function passesWith(options: WatchOptions, store: Store, config: MachineConfig, { repos, jira: projects, apps, gates }: Sources, dispatcher: Dispatch | undefined): Promise<number> {
  const { out, err, signal, once, json, now = Date.now, sleep = abortableSleep } = options;
  const labels: Labels = { trigger: config.trigger.label, approved: config.labels.approved, mode: config.trigger.mode };
  const checkStop = () => {
    if (signal.aborted) throw new Stopped();
  };
  /** When GitHub said to wait, per repo, and Jira, per site. */
  const waits = new Map<string, number>();
  /** The pauses that were said, by ticket and moment: a new pause of the same ticket is said again. */
  const paused = new Set<string>();
  const requested = new Set<string>();
  const printed: AnyRecorded[] = [];
  const print = (events: AnyRecorded[]) => {
    if (json) printed.push(...events);
    else for (const event of events) out(lineOf(event));
  };
  const waiting = (name: string) => (waits.get(name) ?? 0) > now();
  /** Says why a read failed. Until when to wait is kept, and said once. Throws an error that is neither GitHub's nor Jira's. */
  const failed = (error: unknown, name: string, place: string) => {
    if (!(error instanceof GitHubError) && !(error instanceof JiraError)) throw error;
    if (error.waitUntil === undefined) {
      err(`${place}: ${error.message} It is read again in the next pass, from where reading stopped.`);
      return;
    }
    if (!waiting(name)) err(`${name}: ${error instanceof JiraError ? 'Jira' : 'GitHub'} asks to wait until ${new Date(error.waitUntil).toISOString()}. It is read again then.`);
    waits.set(name, error.waitUntil);
  };
  /** A repo as the record of a ticket reads it: for a Jira ticket, or one whose own repo is another. */
  const gitHubOf = (repo: string) => {
    const found = repos.find(other => other.repo.toLowerCase() === repo.toLowerCase());
    if (found !== undefined && waiting(found.repo)) throw new RepoWaits(found.repo, waits.get(found.repo)!);
    const error = silent.get(repo.toLowerCase());
    if (error !== undefined) throw error;
    return found;
  };
  /** The repos for which GitHub gave no answer in this pass, for the record of a ticket. Not asked again for the next ticket: each try can take a minute. */
  const silent = new Map<string, GitHubError>();
  const gitHubFailed = (repo: string, error: GitHubError) => {
    const name = repos.find(other => other.repo.toLowerCase() === repo.toLowerCase())?.repo ?? repo;
    if (error.waitUntil !== undefined) failed(error, name, name);
    else if (error.status === undefined || error.status >= 500) silent.set(repo.toLowerCase(), error);
  };
  /** The repos whose failure was said in this pass. */
  const told = new Set<string>();
  let requestsProblem: string | undefined;
  let first = true;
  try {
    while (!signal.aborted) {
      const started = now();
      // First, so that those that wait at the start are said before anything is read.
      try {
        for (const line of newRequestLines(options.layout, requested, process.stderr.columns || 80)) err(line);
        requestsProblem = undefined;
      } catch (error) {
        // Only a notice, so the work goes on. Said once.
        const { message } = error as Error;
        if (message !== requestsProblem) err(`The requests that wait for you cannot be read: ${message}`);
        requestsProblem = message;
      }
      silent.clear();
      told.clear();
      // Before anything is read: an app that was added, or that could not be looked up, may have posted since the last pass.
      if (!first) await lookUpApps(options, configNow(options.layout, config), repos.map(({ repo }) => repo), apps);
      first = false;
      for (const { repo, superproject, gitHub, who, memory } of repos) {
        if (signal.aborted) break;
        if (waiting(repo)) continue;
        const events: Recorded[] = [];
        try {
          print(await readRepo({ repo, superproject, gitHub, store, layout: options.layout, who, labels, memory, gitHubOf, gitHubFailed, say: err, checkStop, now }, events));
        } catch (error) {
          if (error instanceof Stopped || signal.aborted) break;
          // The record of a ticket needed another repo. That GitHub asks to wait for that one was said, and it alone waits.
          // This repo was read to its end.
          if (error instanceof OtherRepoFailed) print(events);
          const [cause, place] = error instanceof OtherRepoFailed ? [error.failure, error.repo] : [error, repo];
          if (place !== repo && ((cause as GitHubError).waitUntil !== undefined || told.has(place))) continue;
          told.add(place);
          failed(cause, place, place);
        }
      }
      // After GitHub: the record of a Jira ticket holds what happened on its pull requests too.
      for (const { site, project, ...from } of projects) {
        if (signal.aborted) break;
        if (waiting(site)) continue;
        const events: JiraRecorded[] = [];
        let failure: unknown;
        try {
          await readJira({ site, project, ...from, store, layout: options.layout, labels, gitHubOf, gitHubFailed, say: err, checkStop, now }, events);
        } catch (error) {
          failure = error;
        }
        // What was recorded before the failure is said too.
        print(events);
        if (failure instanceof Stopped || signal.aborted) break;
        // That GitHub asks to wait was said for the repo, and the repo alone waits: Jira is read on.
        if (failure === undefined || (failure instanceof GitHubError && failure.waitUntil !== undefined)) continue;
        failed(failure, site, `${site} ${project}`);
      }
      if (!signal.aborted) for (const line of pausedLines(store, { repos, jira: projects }, paused)) err(line);
      // As late as can be: a run that starts in this pass is judged by what is on GitHub and in the configuration now.
      if (!signal.aborted && dispatcher !== undefined) await gates.look(configNow(options.layout, config));
      if (!signal.aborted) await dispatcher?.pass(new Map(repos.map(({ repo, who }) => [repo.toLowerCase(), who])));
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

/** A line for each paused ticket of a watched repo or Jira project that was not said yet. Never a text of GitHub or Jira. */
function pausedLines(store: Store, { repos: watched, jira }: Pick<Sources, 'repos' | 'jira'>, said: Set<string>): string[] {
  const repos = new Set(watched.map(({ repo }) => repo.toLowerCase()));
  const isWatched = (ticket: Ref) => {
    const place = placeOf(ticket);
    return typeof place === 'string' ? repos.has(place.toLowerCase()) : jira.some(({ site, project }) => site === place.site && project === place.project);
  };
  const lines: string[] = [];
  for (const { id, ticket, reason, pausedAt } of pausedTickets(store)) {
    const key = `${id} ${pausedAt}`;
    if (!isWatched(ticket) || said.has(key)) continue;
    said.add(key);
    lines.push(
      `${lineName(ticket)}: paused, because the factory ${reason === 'runs' ? 'started more runs' : 'posted more comments'} on it than the limits allow. ` +
        `Nothing more happens on it until you run: wozka resume ${ticket.tracker}/${ticket.key}`
    );
  }
  return lines;
}

/** What a pass recorded, from GitHub or from Jira. */
export type AnyRecorded = Recorded | JiraRecorded;

/** Whether an event was in another repo than its ticket, as on the pull request of a submodule. A number says nothing then. */
const isElsewhere = ({ repo, ticket }: Recorded): boolean => ticket.tracker.toLowerCase() !== repo.toLowerCase();

/** One line per event: never a text of GitHub or Jira but the login or the display name. */
export function lineOf(event: AnyRecorded): string {
  const { kind, key, ticket } = event;
  if ('site' in event) return `${event.site} ${event.thread}: ${kind} by ${event.by === null ? 'nobody Jira names' : nameOf(event.by)} [${key}]`;
  const { repo, thread, by } = event;
  const of = isElsewhere(event) ? ` (ticket ${lineName(ticket)})` : ticket.key === String(thread) ? '' : ` (ticket #${ticket.key})`;
  return `${repo} #${thread}${of}: ${kind} by ${by?.login ?? 'nobody GitHub names'} [${key}]`;
}

/** A Jira ticket is its key, as text. A ticket on GitHub is its number, with its repo when the event was in another. */
const jsonOf = (event: AnyRecorded) => {
  const { thread, ticket, kind, key } = event;
  const shown = { thread, ticket: isJiraTicket(ticket) ? ticket.key : Number(ticket.key), kind, key };
  return 'site' in event ? { site: event.site, ...shown, by: event.by?.name ?? null } : { repo: event.repo, ...shown, ...(!isJiraTicket(ticket) && isElsewhere(event) && { ticketRepo: ticket.tracker }), by: event.by?.login ?? null };
};

/** A repo that the record of a Jira ticket needs, while GitHub asked to wait for it. */
class RepoWaits extends GitHubError {
  constructor(repo: string, until: number) {
    super(`${repo} is read again after ${new Date(until).toISOString()}.`, undefined, false, until);
  }
}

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
