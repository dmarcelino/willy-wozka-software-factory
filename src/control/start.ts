import type { Database } from 'bun:sqlite';
import { type MachineConfig, projectAt, readMachineConfig } from '../config/machine.ts';
import { GitHub, secondOf } from '../github/api.ts';
import { credentialStore } from '../credentials/store.ts';
import { storedTokens, type Tokens } from '../github/token.ts';
import { jiraFor, type JiraOptions } from '../jira/connect.ts';
import { ISSUE_KEY, SITE } from '../jira/types.ts';
import type { Layout } from '../layout.ts';
import { issueOf } from '../poller/items.ts';
import { keepAsStarted } from '../poller/thread.ts';
import { ownedBy, readPull } from '../pull/decide.ts';
import { recordEventIn } from '../state/events.ts';
import { linkedWorkIn, projectKeyOf, recordJiraTicketIn, ticketOfIssueIn } from '../state/jira.ts';
import type { Store } from '../state/store.ts';
import { findThreadIn, recordThreadIn, type ThreadKind } from '../state/threads.ts';
import { findTicketIn, lineName, type Ref, recordTicketIn, type Stage, type Ticket } from '../state/tickets.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { assertStartAllowedIn } from './limits.ts';
import type { Source } from './source.ts';
import { watchRuns } from './watching.ts';

// Work the developer starts from their machine: docs/poller.md, "Started from your machine", and design decision D8 of
// mcp-server-and-commands. It records what the poller records for a trigger label, and only reads from GitHub and Jira. The
// next pass of `wozka watch` takes the record of the thread, as for any trigger, and then the triage starts.

export interface StartOptions extends Pick<JiraOptions, 'jiraTokens' | 'jiraAddress'> {
  layout: Layout;
  store: Store;
  source: Source;
  signal?: AbortSignal | undefined;
  /** Only tests take another place for the tokens than the credential store, and another server for GitHub. */
  tokens?: Tokens | undefined;
  address?: string | undefined;
}

export interface Started {
  /** `open`: it is a ticket already, and nothing was changed. */
  result: 'started' | 'open';
  ticket: Ref;
  url: string;
  /** Text of others, as it came: only for the developer's terminal, and never for a session. Not there when nothing was read. */
  title?: string | undefined;
  author?: string | undefined;
  stage: Stage;
  /** Whether `wozka watch` runs. */
  watching: boolean;
}

/** What a name can mean, before the configuration is asked. */
type Named = { repo: string; number: string } | { site: string | undefined; key: string } | { number: string };

const NUMBER = '([1-9]\\d{0,9})';
/** As `checkedRepo` takes it, which the configuration uses. Accounts that a company manages have a `_`. */
const REPO = '(\\w[\\w.-]{0,99}\\/[\\w.-]{1,100})';
const GITHUB_NAME = new RegExp(`^github\\.com\\/${REPO}\\/${NUMBER}$`, 'i');
const GITHUB_PAGE = new RegExp(`^https?:\\/\\/(?:www\\.)?github\\.com\\/${REPO}\\/(?:issues|pull)\\/${NUMBER}(?:[/?#].*)?$`, 'i');
const JIRA_NAME = /^(?:https?:\/\/([^/]+)\/browse|([^/]+))\/([^/?#]+)(?:[?#].*)?$/i;

function namedBy(what: string): Named | undefined {
  const [, name, number] = GITHUB_NAME.exec(what) ?? GITHUB_PAGE.exec(what) ?? [];
  if (number !== undefined) return { repo: `github.com/${name}`, number };
  if (/^[1-9]\d{0,9}$/.test(what)) return { number: what };
  if (ISSUE_KEY.test(what.toUpperCase())) return { site: undefined, key: what.toUpperCase() };
  const [, page, plain, key] = JIRA_NAME.exec(what) ?? [];
  const site = (page ?? plain)?.toLowerCase();
  return site !== undefined && SITE.test(site) && ISSUE_KEY.test(key!.toUpperCase()) ? { site, key: key!.toUpperCase() } : undefined;
}

/** Whether this has the form of a name of work, for a command that tells wrong usage apart. */
export const isNameOfWork = (what: string): boolean => namedBy(what) !== undefined;

export const HOW_TO_NAME = 'Name it as github.com/acme/webshop/12, by the web address of an issue or a pull request, or by the key of a Jira issue, such as PLAT-7. A number alone is enough when one repo is configured';

/** An issue or pull request of a configured repo, or an issue of a configured Jira project. */
type Work = { on: 'github'; ticket: Ref } | { on: 'jira'; ticket: Ref };

const nothing = 'Nothing was recorded.';

/** From the configuration only: what is not in it is refused before any call. */
function resolve(config: MachineConfig, path: string, what: string): Work {
  const named = namedBy(what);
  if (named === undefined) throw new Told(`"${visibleName(what.slice(0, 200))}" is no issue or pull request that the factory can find. ${HOW_TO_NAME}. ${nothing}`);
  const add = `Add it to ${path} first: docs/configuration.md. ${nothing}`;
  if ('key' in named) {
    const { site, key } = named;
    const trackers = config.projects.flatMap(({ tracker }) => (tracker !== undefined && tracker.project === projectKeyOf({ key }) && (site === undefined || tracker.site === site) ? [tracker] : []));
    if (trackers.length === 0) throw new Told(`${projectKeyOf({ key })}${site === undefined ? '' : ` of ${site}`} is not the Jira project of any project of the machine configuration. ${add}`);
    if (trackers.length > 1) throw new Told(`${key} can be an issue of more than one site. Name one of them:\n${trackers.map(tracker => `${tracker.site}/${key}`).join('\n')}\n${nothing}`);
    return { on: 'jira', ticket: { tracker: trackers[0]!.site, key } };
  }
  if ('repo' in named) {
    // As the configuration spells it, which is how the poller records it.
    const repo = projectAt(config, named.repo)?.repos.find(other => other.toLowerCase() === named.repo.toLowerCase());
    const superproject = repo === undefined ? projectAt(config, named.repo)?.repos[0] : undefined;
    if (superproject !== undefined) throw new Told(`${named.repo} is a submodule of ${superproject} in the machine configuration, so its work starts from an issue there. ${nothing}`);
    if (repo === undefined) throw new Told(`${named.repo} is not a repo of the machine configuration. ${add}`);
    return { on: 'github', ticket: { tracker: repo, key: named.number } };
  }
  const repos = config.projects.flatMap(project => project.repos);
  if (repos.length > 1) throw new Told(`${named.number} can be in more than one repo. Name one of them:\n${repos.map(repo => `${repo}/${named.number}`).join('\n')}\n${nothing}`);
  return { on: 'github', ticket: { tracker: repos[0]!, key: named.number } };
}

const pageOf = ({ tracker, key }: Ref, kind: ThreadKind): string => (tracker.includes('/') ? `https://${tracker}/${kind === 'pull-request' ? 'pull' : 'issues'}/${key}` : `https://${tracker}/browse/${key}`);

/** What the factory has of it already: its open ticket. Undefined when it is new. Refuses one that cannot be started. */
function knownIn(db: Database, ref: Ref): { ticket: Ticket; kind: ThreadKind } | undefined {
  const thread = findThreadIn(db, ref);
  const ticket = thread?.ticket ?? findTicketIn(db, ref);
  if (ticket === undefined) return undefined;
  // The store sees no case in the name of a repo, and the configuration can spell it otherwise since.
  if (ticket.tracker.toLowerCase() !== ref.tracker.toLowerCase() || ticket.key !== ref.key) throw factorys(ref, ticket);
  if (ticket.stage === 'ended') throw new Told(`The ticket of ${lineName(ref)} has ended, and a ticket is started once. ${nothing}`);
  return { ticket, kind: thread?.kind ?? 'issue' };
}

const refOf = ({ tracker, key }: Ref): Ref => ({ tracker, key });

const factorys = (ref: Ref, ticket: Ref): Told => new Told(`${lineName(ref)} is a pull request that the factory opened for ticket ${lineName(ticket)}, so it is no work of its own. Comment on it to ask for a change. ${nothing}`);

/**
 * Starts work on `what`, as the trigger label does: records the ticket, its thread and the developer's trigger, and
 * writes nothing to GitHub or Jira. What is a ticket already is returned with its stage. Any refusal is a `Told`.
 */
export async function startWork(options: StartOptions, what: string): Promise<Started> {
  const { layout, store } = options;
  const work = resolve(readMachineConfig(layout.config), layout.config, what.trim());
  const known = store.transaction(db => {
    const found = knownIn(db, work.ticket);
    // Asked before the calls too, and again with the record.
    if (found === undefined) assertStartAllowedIn(db, options.source);
    return found;
  });
  if (known !== undefined) return { result: 'open', ticket: refOf(known.ticket), url: pageOf(known.ticket, known.kind), stage: known.ticket.stage, watching: watchRuns(layout) };
  return work.on === 'github' ? await onGitHub(options, work.ticket) : await inJira(options, work.ticket);
}

/** What was read, and how to record it. */
interface Found extends Pick<Started, 'title' | 'author'> {
  ticket: Ref;
  kind: ThreadKind;
  trigger: { key: string; actor: number | null; account?: string | undefined; happenedAt: string; commit?: string | undefined };
  /** What else the ticket needs, in the same transaction. */
  more?: (db: Database) => void;
}

/** All of it or nothing: a poller that reads the label at the same moment wins or loses as a whole. */
function record({ store, layout, source }: StartOptions, { ticket, kind, trigger, title, author, more }: Found): Started {
  const { result, stage, ref } = store.transaction(db => {
    const known = knownIn(db, ticket);
    if (known !== undefined) return { result: 'open' as const, stage: known.ticket.stage, ref: refOf(known.ticket) };
    assertStartAllowedIn(db, source);
    const made = recordTicketIn(db, ticket).ticket;
    recordThreadIn(db, ticket, ticket, kind, trigger.happenedAt);
    more?.(db);
    recordEventIn(db, { tracker: ticket.tracker, ticket, thread: ticket.key, kind: 'triggered', via: source.via, ...trigger });
    return { result: 'started' as const, stage: made.stage, ref: ticket };
  });
  return { result, ticket: ref, url: pageOf(ref, kind), title, author, stage, watching: watchRuns(layout) };
}

async function onGitHub(options: StartOptions, ticket: Ref): Promise<Started> {
  const { layout, store, signal, tokens = storedTokens(credentialStore(layout)), address } = options;
  const gitHub = new GitHub({ repo: ticket.tracker, tokens, signal, address });
  // Before the issue is read, and a second back: GitHub's times have no fractions, so what somebody writes in the second
  // of the start could be from after it. It is held back, and not vouched for.
  const happenedAt = secondOf(Date.parse(await gitHub.time()) - 1000);
  const issue = issueOf(await gitHub.issue(Number(ticket.key)));
  if (issue.state !== 'open') throw new Told(`${lineName(ticket)} is closed, so no work on it was started. ${nothing}`);
  let commit: string | undefined;
  if (issue.isPull) {
    const pull = await readPull(gitHub, ticket);
    if (pull.state !== 'open') throw new Told(`${lineName(ticket)} is closed, so no work on it was started. ${nothing}`);
    // Also one that the factory opened and did not record, as after a kill: by its branch.
    const owner = ownedBy({ store }, ticket, pull.record);
    if (owner !== undefined) throw factorys(ticket, owner);
    commit = pull.commit;
  }
  const developer = await gitHub.tokenOwner();
  const started = record(options, {
    ticket, kind: issue.isPull ? 'pull-request' : 'issue', title: issue.title, author: issue.author?.login,
    // The key that the poller gives the trigger of this issue.
    trigger: { key: `trigger-${issue.id}`, actor: developer.id, happenedAt, commit },
  });
  // GitHub does not say later what a title or text was before. Killed before this, the record says that it cannot know.
  if (started.result === 'started') keepAsStarted(options, ticket, { title: issue.title, text: issue.body, by: { id: developer.id }, at: happenedAt, changedSince: issue.updatedAt > happenedAt });
  return started;
}

async function inJira(options: StartOptions, asked: Ref): Promise<Started> {
  const { store, layout } = options;
  const { tracker: site } = asked;
  const jira = jiraFor(options, site);
  const found = await jira.issueNow(asked.key);
  if (found === undefined) throw new Told(`${site} shows no issue ${asked.key} to your account. ${nothing}`);
  const { issue, date } = found;
  if (date === undefined) throw new Told(`${site} did not say what time it is, so the factory cannot tell what was there at the start. ${nothing}`);
  // Under the key it has now: it can have moved to another project since.
  const ticket: Ref = { tracker: site, key: issue.key };
  const project = projectAt(readMachineConfig(layout.config), { site, project: projectKeyOf(issue) });
  if (project === undefined) throw new Told(`${asked.key} is now ${issue.key}, and ${projectKeyOf(issue)} of ${site} is not the Jira project of any project of the machine configuration. ${nothing}`);
  const developer = await jira.myself();
  // An issue that is a ticket under an older key.
  const own = store.transaction(db => ticketOfIssueIn(db, site, issue.id));
  if (own !== undefined) {
    const known = store.transaction(db => knownIn(db, own))!;
    return { result: 'open', ticket: own, url: pageOf(ticket, 'issue'), stage: known.ticket.stage, watching: watchRuns(layout) };
  }
  if (issue.status.category === 'done') throw new Told(`${lineName(ticket)} is done, so no work on it was started. ${nothing}`);
  return record(options, {
    ticket, kind: 'issue', title: issue.summary, author: issue.creator?.name,
    trigger: { key: `trigger-${issue.id}`, actor: null, account: developer.id, happenedAt: new Date(date).toISOString() },
    more: db => {
      const other = linkedWorkIn(db, site, issue.id).find(({ stage }) => stage !== 'ended');
      if (other !== undefined) throw new Told(`Ticket ${lineName(other)} works on ${lineName(ticket)} already, and is in the stage ${other.stage}. It can be started once that has ended. ${nothing}`);
      recordJiraTicketIn(db, ticket, { issueId: issue.id, ...(project.repos.length === 1 && { repo: project.repos[0] }) });
    },
  });
}
