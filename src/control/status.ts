import { existsSync } from 'node:fs';
import { type Budget, DEFAULT_BUDGET, readMachineConfig, readRunSettings } from '../config/machine.ts';
import type { Layout } from '../layout.ts';
import { readRecord } from '../poller/thread.ts';
import { nameOf } from '../sandbox/shell.ts';
import { isTerminalTicket } from '../spec/developer.ts';
import { findSpec } from '../spec/records.ts';
import { pauseOf } from '../state/breaker.ts';
import { type EventKind, eventsOf, type RecordedEvent, type Via } from '../state/events.ts';
import { isJiraTicket, issueOf, jiraTicketOf } from '../state/jira.ts';
import { type Hold, HOLD_WORDS, holdIn, holdOf, knownOf, type PlanLimit, runsToday, waitIsFor, wasEverRead } from '../state/plan.ts';
import { latestRun, mayContinue, type RoutedBy, type RunRecord, runsOf, type RunState } from '../state/runs.ts';
import { openStore, type Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { allTickets, openTickets, type Ref, type Stage, type Ticket } from '../state/tickets.ts';
import { type Usage, usageByRun, usageOf } from '../state/usage.ts';
import { findWorktree } from '../state/worktrees.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { withoutAddresses } from './errors.ts';
import { confirmCommand, type ListedRequest, listRequests, rejectCommand } from './requests.ts';
import { watchRuns } from './watching.ts';

// What the factory does and waits for, from this machine alone: design decision D11 of mcp-server-and-commands. No call to
// GitHub or Jira is made, and nothing is made or changed. Everything is built field by field from the factory's own
// records. One of them holds text, the record of a ticket's thread: of it only whether it waits for a confirmation is read.
// So no title, text or comment of a ticket can be in it. The MCP server gives the same.

/** A run of a ticket. `result` says how it stands or ended, in fixed words. */
export interface RunStatus {
  id: number;
  workflow: string;
  state: RunState;
  result: string;
  startedAt: string;
  endedAt?: string | undefined;
  /** For a triage that chose a workflow. */
  chose?: string | undefined;
  by?: RoutedBy | undefined;
}

export interface PauseStatus {
  reason: 'runs' | 'comments';
  since: string;
  /** What ends it, on this machine. */
  command: string;
}

/** Who or what has to act next, in fixed words with the factory's own names, and the command for it when there is one. */
export interface Waits {
  for: 'nothing' | 'run' | 'watch' | 'developer' | 'answers' | 'comment' | 'approval' | 'review' | 'limit';
  text: string;
  /** Until when a limit holds its next run. */
  until?: string | undefined;
  command?: string | undefined;
}

export interface TicketLine {
  /** `github.com/acme/webshop/12` or `acme.atlassian.net/PLAT-7`: the form every command takes. */
  ticket: string;
  stage: Stage;
  /** When it came into this stage. */
  since: string;
  /** Of its issue or pull request. A spec from the terminal has none before its code pull request is open. */
  address?: string | undefined;
  run?: RunStatus | undefined;
  pause?: PauseStatus | undefined;
  waitsFor: Waits;
}

export type RequestStatus = Pick<ListedRequest, 'id' | 'asks' | 'createdAt' | 'problem'> & { confirm?: string | undefined; reject: string };

/** A limit of the Claude plan. Without `used` when it is not known now: it was never read, or has reset since. */
export interface LimitStatus {
  /** The share, in percent, from which no new run starts. */
  budget: number;
  /** Percent. */
  used?: number | undefined;
  resetsAt?: string | undefined;
  readAt?: string | undefined;
}

export interface PlanStatus extends Record<PlanLimit, LimitStatus> {
  /** Whether a figure was ever read, also one that has reset since. */
  everRead: boolean;
  runs: { last24Hours: number; budget: number };
  /** What holds every new run. */
  held?: Hold | undefined;
}

export interface FactoryStatus {
  /** Whether `wozka watch` runs. */
  watching: boolean;
  /** Whether `config.yaml` could be read. With a mistake in it, `wozka config show` says which. */
  configuration: 'read' | 'missing' | 'unusable';
  projects: { repos: string[]; jira?: string | undefined }[];
  /** How much of the developer's Claude plan is used, as last read, and what the budget makes of it. */
  plan: PlanStatus;
  /** Those that have not ended, oldest first. */
  tickets: TicketLine[];
  requests: RequestStatus[];
}

export interface TicketStatus extends TicketLine {
  watching: boolean;
  /** For a ticket in Jira: the repo of its code, once chosen. */
  repo?: string | undefined;
  /** The issue in Jira that its work is linked to, when it is none itself. */
  issue?: { key: string; address: string } | undefined;
  pullRequests: { address: string; open: boolean }[];
  /** All of them, oldest first, each with the tokens it used, per model. */
  runs: (RunStatus & { usage: Usage[] })[];
  /** The events that nothing was done for yet, oldest first. */
  waitingEvents: { kind: EventKind; via?: Via | undefined; happenedAt: string }[];
  /** Tokens in total, per model, also those of no run. */
  usage: Usage[];
}

export function factoryStatus(layout: Layout): FactoryStatus {
  const now: Now = { layout, watching: watchRuns(layout), budget: budgetOf(layout) };
  const found = withStore(layout, store => ({ plan: planStatus(store, now.budget), tickets: openTickets(store).map(ticket => lineOf(store, ticket, now)) }));
  return {
    watching: now.watching,
    ...projectsIn(layout),
    plan: found?.plan ?? planStatus(undefined, now.budget),
    tickets: found?.tickets ?? [],
    requests: listRequests(layout).map(({ id, asks, createdAt, problem }) => ({
      // Whoever asks for the status may be a session that did not ask for this one. `wozka requests` shows the address.
      id, asks: withoutAddresses(asks), ...(createdAt !== undefined && { createdAt }), ...(problem === undefined ? { confirm: confirmCommand(id) } : { problem }), reject: rejectCommand(id),
    })),
  };
}

/** One ticket, by its key or its full name, also one that has ended. Throws when the factory has none of that name. */
export function ticketStatus(layout: Layout, name: string): TicketStatus {
  const now: Now = { layout, watching: watchRuns(layout), budget: budgetOf(layout) };
  const found = withStore(layout, store => {
    const ticket = named(allTickets(store), name);
    const issue = isJiraTicket(ticket) ? undefined : issueOf(store, ticket);
    const repo = jiraTicketOf(store, ticket)?.repo;
    const byRun = usageByRun(store, ticket);
    return {
      ...lineOf(store, ticket, now), watching: now.watching,
      ...(repo !== undefined && { repo }),
      ...(issue !== undefined && { issue: { key: issue.key, address: addressOf({ tracker: issue.site, key: issue.key }, false) } }),
      pullRequests: threadsOf(store, ticket).filter(({ kind }) => kind === 'pull-request').map(thread => ({ address: addressOf(thread, true), open: thread.open })),
      runs: runsOf(store, ticket).map(run => ({ ...runStatus(run), usage: shownUsage(byRun.get(run.id) ?? []) })),
      waitingEvents: newOf(store, ticket).map(({ kind, via, happenedAt }) => ({ kind, ...(via !== null && { via }), happenedAt })),
      usage: shownUsage(usageOf(store, ticket)),
    };
  });
  if (found === undefined) throw unknown(name);
  return found;
}

const MODEL = /^[A-Za-z0-9][\w.:[\]-]{0,59}$/;

/** The name of a model comes from a program in the sandbox, where an agent can write. */
const shownUsage = (usage: readonly Usage[]): Usage[] => usage.map(used => ({ ...used, model: MODEL.test(used.model) ? used.model : 'unknown' }));

/** What the status of every ticket goes by. */
interface Now {
  layout: Layout;
  watching: boolean;
  budget: Budget;
}

/** The budget as it is configured now. With a mistake in the file nothing starts, and the defaults are shown. */
export function budgetOf({ config }: Pick<Layout, 'config'>): Budget {
  try {
    return readRunSettings(config).budget;
  } catch {
    return { ...DEFAULT_BUDGET };
  }
}

function planStatus(store: Store | undefined, budget: Budget): PlanStatus {
  const known = store === undefined ? [] : knownOf(store);
  const limit = (name: PlanLimit, share: number): LimitStatus => {
    const now = known.find(its => its.name === name);
    return { budget: share, ...(now !== undefined && { used: now.used, resetsAt: now.resetsAt, readAt: now.readAt }) };
  };
  const held = store === undefined ? undefined : holdOf(store, budget);
  return {
    five_hour: limit('five_hour', budget.fiveHour), weekly: limit('weekly', budget.weekly), everRead: store !== undefined && wasEverRead(store),
    runs: { last24Hours: store === undefined ? 0 : runsToday(store), budget: budget.runs },
    ...(held !== undefined && { held }),
  };
}

/** Reads the store when there is one. Opening it would make it. */
function withStore<T>(layout: Layout, read: (store: Store) => T): T | undefined {
  if (!existsSync(layout.state)) return undefined;
  const store = openStore(layout);
  try {
    return read(store);
  } finally {
    store.close();
  }
}

/** The projects by name. The status is most wanted when something is wrong, so a mistake in the file does not stop it. */
function projectsIn({ config }: Layout): Pick<FactoryStatus, 'configuration' | 'projects'> {
  if (!existsSync(config)) return { configuration: 'missing', projects: [] };
  try {
    const { projects } = readMachineConfig(config);
    return { configuration: 'read', projects: projects.map(({ repos, tracker }) => ({ repos: repos.map(visibleName), ...(tracker !== undefined && { jira: `${tracker.site} ${tracker.project}` }) })) };
  } catch {
    return { configuration: 'unusable', projects: [] };
  }
}

const unknown = (name: string) => new Told(`The factory has no ticket ${visibleName(name)}`);

/** The ticket that is meant. An open one goes before those that have ended. Upper and lower case are the same. */
function named(tickets: readonly Ticket[], name: string): Ticket {
  const wanted = name.toLowerCase();
  const all = tickets.filter(ticket => [ticket.key, nameOf(ticket)].some(its => its.toLowerCase() === wanted));
  const open = all.filter(({ stage }) => stage !== 'ended');
  const [ticket, ...more] = open.length > 0 ? open : all;
  if (ticket === undefined) throw unknown(name);
  if (more.length > 0) throw new Told(`There is more than one ticket ${visibleName(name)}. Name one of them:\n${[ticket, ...more].map(shownName).join('\n')}`);
  return ticket;
}

const shownName = (ticket: Ref): string => visibleName(nameOf(ticket));

function addressOf({ tracker, key }: Ref, pull: boolean): string {
  return visibleName(isJiraTicket({ tracker }) ? `https://${tracker}/browse/${key}` : `https://${tracker}/${pull ? 'pull' : 'issues'}/${key}`);
}

const newOf = (store: Store, ticket: Ref): RecordedEvent[] => eventsOf(store, ticket).filter(({ state }) => state === 'new');

function lineOf(store: Store, ticket: Ticket, now: Now): TicketLine {
  const own = threadsOf(store, ticket).find(({ tracker, key }) => tracker === ticket.tracker && key === ticket.key);
  const run = latestRun(store, ticket);
  const pause = pauseOf(store, ticket);
  return {
    ticket: shownName(ticket), stage: ticket.stage, since: ticket.changedAt,
    ...(own !== undefined && { address: addressOf(own, own.kind === 'pull-request') }),
    ...(run !== undefined && { run: runStatus(run) }),
    ...(pause !== undefined && { pause: { reason: pause.reason, since: pause.pausedAt, command: `wozka resume ${shownName(ticket)}` } }),
    waitsFor: waitsFor(store, ticket, { ...now, run, paused: pause !== undefined, isPull: own?.kind === 'pull-request' }),
  };
}

const RESULT: Readonly<Record<RunState, string>> = { running: 'is running', succeeded: 'succeeded', failed: 'failed', cancelled: 'was cancelled', refused: 'was refused', interrupted: 'was interrupted' };
const WHY: Readonly<Record<NonNullable<RunRecord['reason']>, string>> = {
  'not-approved': 'files wait for your approval', busy: 'another run was active', update: 'an update was running', stopped: 'wozka watch was stopped',
  'left-behind': 'wozka watch ended before it', 'time-limit': 'it reached the time limit', 'unknown-status': 'how it ended is not known', 'usage-limit': 'it met a limit of the Claude plan or its budget',
};

function runStatus({ id, workflow, state, reason, cancelAsked, startedAt, endedAt, routedTo, routedBy }: RunRecord): RunStatus {
  const why = state === 'running' ? (cancelAsked ? 'it was asked to stop' : undefined) : reason === null ? undefined : WHY[reason];
  return {
    id, workflow, state, result: `${RESULT[state]}${why === undefined ? '' : `: ${why}`}`, startedAt,
    ...(endedAt !== null && { endedAt }), ...(routedTo !== null && { chose: routedTo }), ...(routedBy !== null && { by: routedBy }),
  };
}

/**
 * What has to happen next, from the ticket's stage, latest run, pause and new events, as the dispatcher would act on them:
 * docs/poller.md, "Runs". What only GitHub or Jira can tell, such as whether CI has finished, is not known here.
 */
function waitsFor(store: Store, ticket: Ticket, at: Now & { run: RunRecord | undefined; paused: boolean; isPull: boolean }): Waits {
  const next = nextOf(store, ticket, at);
  if (!at.paused || next.for === 'nothing' || at.run?.state === 'running') return next;
  // Only the developer ends a pause. A limit ends by itself, but it can last longer.
  const limit = next.for === 'limit' ? next : undefined;
  return { for: 'developer', text: `you, to end its pause${limit === undefined ? '' : `, and then for ${limit.text}`}`, ...(limit !== undefined && { until: limit.until }), command: `wozka resume ${shownName(ticket)}` };
}

/** The new events that start a run in a stage, as far as it can be told here. Others, such as a merge, need none. */
const STARTS: Readonly<Record<Stage, readonly EventKind[]>> = {
  triage: ['triggered', 'comment'], questions: ['comment'], spec: ['comment', 'handed-over'], 'spec-approval': ['approval', 'review', 'comment'], build: ['comment', 'handed-over'], review: ['review', 'comment'], ended: [],
};

/** The same without its pause. */
function nextOf(store: Store, ticket: Ticket, { layout, run, watching, budget, isPull }: Now & { run: RunRecord | undefined; isPull: boolean }): Waits {
  const { stage } = ticket;
  const watch = (text: string): Waits => ({ for: 'watch', text: `wozka watch, ${watching ? '' : 'which is not running, '}to ${text}` });
  if (stage === 'ended') return { for: 'nothing', text: 'nothing: it has ended' };
  if (run?.state === 'running') return watching ? { for: 'run', text: `its run of ${run.workflow}` } : watch(`go on with its run of ${run.workflow}, which was left behind`);

  /** For a step that is a run: what holds it, or else wozka watch. `continued` is the run that it continues, which can have a wait of its own. */
  const start = (text: string, continued?: RunRecord): Waits => {
    const hold = store.transaction(db => holdIn(db, budget, continued));
    return hold === undefined ? watch(text) : { for: 'limit', text: HOLD_WORDS[hold.for === 'run' ? waitIsFor(store, hold.until) : hold.for], until: hold.until };
  };
  const fresh = newOf(store, ticket);
  const startsRun = fresh.some(({ kind }) => STARTS[stage].includes(kind));
  const act = watch('act on what is new on it');
  if (fresh.some(({ kind }) => kind === 'merged' || kind === 'closed' || kind === 'ticket-closed')) return act;
  if (isUnconfirmed(store, layout, ticket)) return { for: 'comment', text: 'a comment of someone who can start work, because its text was changed after it was handed over' };
  if (fresh.some(({ kind }) => kind === 'ready')) return act;
  const actOrStart = startsRun ? start('act on what is new on it') : act;
  // While it waits for a limit, a new comment starts nothing either.
  if (run !== undefined && run.state !== 'succeeded' && mayContinue(run, run.workflow)) return start(`go on with its run of ${run.workflow}`, run);

  // Work that failed is started again by a comment after it, or for a spec from the terminal by a handoff.
  const refused = run?.state === 'refused' && run.reason === 'not-approved';
  const stopped = refused || run?.state === 'failed' || (run?.state === 'interrupted' && run.reason === 'time-limit');
  const terminal = isTerminalTicket(ticket);
  const handOff = `wozka spec hand-off ${terminal ? nameOf(ticket).replace(/\/spec-([^/]*)$/, '/$1') : ''}`;
  if (run !== undefined && stopped) {
    const waits = stage === 'spec' || stage === 'build';
    const again = waits ? fresh.some(({ kind, recordedAt }) => (kind === 'comment' || kind === 'handed-over') && recordedAt > run.endedAt!) : fresh.length > 0;
    if (again) return actOrStart;
    const next = terminal && waits ? 'a new handoff' : 'a comment on the ticket';
    const approvable = refused ? approvableOf(store, ticket) : undefined;
    if (refused) return { for: 'approval', text: `your approval of files, and then ${next}`, ...(approvable !== undefined && { command: `wozka approve ${approvable}` }) };
    return terminal && waits ? { for: 'developer', text: `${next}, as its run of ${run.workflow} did not finish`, command: handOff } : { for: 'comment', text: `${next}, as its run of ${run.workflow} did not finish` };
  }

  switch (stage) {
    case 'triage':
      if (fresh.length === 0) return { for: 'comment', text: 'a comment on the ticket' };
      return start(isPull ? 'start its work once its CI has finished' : 'start its triage');
    case 'questions':
      return fresh.length > 0 ? actOrStart : { for: 'answers', text: 'answers on the ticket' };
    case 'spec':
      if (run?.routedTo) return start(`start ${run.routedTo}`, run);
      if (terminal && findSpec(store, ticket) === undefined) return { for: 'developer', text: 'you, to write the spec and hand it over', command: handOff };
      return start('start its work');
    case 'spec-approval':
      return fresh.length > 0 ? actOrStart : { for: 'approval', text: 'an approval of its spec pull request' };
    case 'build':
      return run?.state === 'succeeded' && run.workflow !== 'triage' ? { for: 'review', text: 'its pull request to be marked ready for review' } : start('start its work');
    case 'review':
      return fresh.length > 0 ? actOrStart : { for: 'review', text: 'a review or the merge of its pull request' };
  }
}

/** Whether the ticket's text waits for a confirmation. Of its record nothing else is read here, and one that cannot be read stops no status. */
function isUnconfirmed(store: Store, layout: Layout, ticket: Ref): boolean {
  try {
    return readRecord({ store, layout }, ticket)?.unconfirmed !== undefined;
  } catch {
    return false;
  }
}

/** What `wozka approve` takes for it: the ticket once it has a worktree, else its repo. None for a ticket in Jira whose repo is not chosen. */
function approvableOf(store: Store, ticket: Ref): string | undefined {
  if (findWorktree(store, ticket) !== undefined) return shownName(ticket);
  const repo = isJiraTicket(ticket) ? jiraTicketOf(store, ticket)?.repo : ticket.tracker;
  return repo === undefined ? undefined : visibleName(repo);
}
