import { existsSync } from 'node:fs';
import { readMachineConfig } from '../config/machine.ts';
import type { Layout } from '../layout.ts';
import { nameOf } from '../sandbox/shell.ts';
import { isTerminalTicket } from '../spec/developer.ts';
import { findSpec } from '../spec/records.ts';
import { pauseOf } from '../state/breaker.ts';
import { type EventKind, eventsOf, type RecordedEvent, type Via } from '../state/events.ts';
import { isJiraTicket, issueOf, jiraTicketOf } from '../state/jira.ts';
import { latestRun, mayContinue, type RoutedBy, type RunRecord, runsOf, type RunState } from '../state/runs.ts';
import { openStore, type Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { allTickets, openTickets, type Ref, type Stage, type Ticket } from '../state/tickets.ts';
import { type Usage, usageOf } from '../state/usage.ts';
import { findWorktree } from '../state/worktrees.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { withoutAddresses } from './errors.ts';
import { confirmCommand, type ListedRequest, listRequests, rejectCommand } from './requests.ts';
import { watchRuns } from './watching.ts';

// What the factory does and waits for, from this machine alone: design decision D11 of mcp-server-and-commands. No call to
// GitHub or Jira is made, and nothing is made or changed. Everything is built field by field from the factory's own
// records, which hold no text, so no title, text or comment of a ticket can be in it. The MCP server gives the same.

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
  for: 'nothing' | 'run' | 'watch' | 'developer' | 'answers' | 'comment' | 'approval' | 'review';
  text: string;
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

export interface FactoryStatus {
  /** Whether `wozka watch` runs. */
  watching: boolean;
  /** Whether `config.yaml` could be read. With a mistake in it, `wozka config show` says which. */
  configuration: 'read' | 'missing' | 'unusable';
  projects: { repos: string[]; jira?: string | undefined }[];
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
  /** All of them, oldest first. */
  runs: RunStatus[];
  /** The events that nothing was done for yet, oldest first. */
  waitingEvents: { kind: EventKind; via?: Via | undefined; happenedAt: string }[];
  /** Tokens, per model. */
  usage: Usage[];
}

export function factoryStatus(layout: Layout): FactoryStatus {
  const watching = watchRuns(layout);
  return {
    watching,
    ...projectsIn(layout),
    tickets: withStore(layout, store => openTickets(store).map(ticket => lineOf(store, ticket, watching))) ?? [],
    requests: listRequests(layout).map(({ id, asks, createdAt, problem }) => ({
      // Whoever asks for the status may be a session that did not ask for this one. `wozka requests` shows the address.
      id, asks: withoutAddresses(asks), ...(createdAt !== undefined && { createdAt }), ...(problem === undefined ? { confirm: confirmCommand(id) } : { problem }), reject: rejectCommand(id),
    })),
  };
}

/** One ticket, by its key or its full name, also one that has ended. Throws when the factory has none of that name. */
export function ticketStatus(layout: Layout, name: string): TicketStatus {
  const watching = watchRuns(layout);
  const found = withStore(layout, store => {
    const ticket = named(allTickets(store), name);
    const issue = isJiraTicket(ticket) ? undefined : issueOf(store, ticket);
    const repo = jiraTicketOf(store, ticket)?.repo;
    return {
      ...lineOf(store, ticket, watching), watching,
      ...(repo !== undefined && { repo }),
      ...(issue !== undefined && { issue: { key: issue.key, address: addressOf({ tracker: issue.site, key: issue.key }, false) } }),
      pullRequests: threadsOf(store, ticket).filter(({ kind }) => kind === 'pull-request').map(thread => ({ address: addressOf(thread, true), open: thread.open })),
      runs: runsOf(store, ticket).map(runStatus),
      waitingEvents: newOf(store, ticket).map(({ kind, via, happenedAt }) => ({ kind, ...(via !== null && { via }), happenedAt })),
      // The name of a model comes from a program in the sandbox, where an agent can write.
      usage: usageOf(store, ticket).map(used => ({ ...used, model: MODEL.test(used.model) ? used.model : 'unknown' })),
    };
  });
  if (found === undefined) throw unknown(name);
  return found;
}

const MODEL = /^[A-Za-z0-9][\w.:[\]-]{0,59}$/;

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

function lineOf(store: Store, ticket: Ticket, watching: boolean): TicketLine {
  const own = threadsOf(store, ticket).find(({ tracker, key }) => tracker === ticket.tracker && key === ticket.key);
  const run = latestRun(store, ticket);
  const pause = pauseOf(store, ticket);
  return {
    ticket: shownName(ticket), stage: ticket.stage, since: ticket.changedAt,
    ...(own !== undefined && { address: addressOf(own, own.kind === 'pull-request') }),
    ...(run !== undefined && { run: runStatus(run) }),
    ...(pause !== undefined && { pause: { reason: pause.reason, since: pause.pausedAt, command: `wozka resume ${shownName(ticket)}` } }),
    waitsFor: waitsFor(store, ticket, { run, paused: pause !== undefined, watching, isPull: own?.kind === 'pull-request' }),
  };
}

const RESULT: Readonly<Record<RunState, string>> = { running: 'is running', succeeded: 'succeeded', failed: 'failed', cancelled: 'was cancelled', refused: 'was refused', interrupted: 'was interrupted' };
const WHY: Readonly<Record<NonNullable<RunRecord['reason']>, string>> = {
  'not-approved': 'files wait for your approval', busy: 'another run was active', update: 'an update was running', stopped: 'wozka watch was stopped',
  'left-behind': 'wozka watch ended before it', 'time-limit': 'it reached the time limit', 'unknown-status': 'how it ended is not known',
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
function waitsFor(store: Store, ticket: Ticket, { run, paused, watching, isPull }: { run: RunRecord | undefined; paused: boolean; watching: boolean; isPull: boolean }): Waits {
  const { stage } = ticket;
  const watch = (text: string): Waits => ({ for: 'watch', text: `wozka watch, ${watching ? '' : 'which is not running, '}to ${text}` });
  if (stage === 'ended') return { for: 'nothing', text: 'nothing: it has ended' };
  if (run?.state === 'running') return watching ? { for: 'run', text: `its run of ${run.workflow}` } : watch(`go on with its run of ${run.workflow}, which was left behind`);
  if (paused) return { for: 'developer', text: 'you, to end its pause', command: `wozka resume ${shownName(ticket)}` };

  const fresh = newOf(store, ticket);
  const act = watch('act on what is new on it');
  if (fresh.some(({ kind }) => kind === 'merged' || kind === 'closed' || kind === 'ticket-closed' || kind === 'ready')) return act;
  if (run !== undefined && run.state !== 'succeeded' && mayContinue(run, run.workflow)) return watch(`go on with its run of ${run.workflow}`);

  // Work that failed is started again by a comment after it, or for a spec from the terminal by a handoff.
  const refused = run?.state === 'refused' && run.reason === 'not-approved';
  const stopped = refused || run?.state === 'failed' || (run?.state === 'interrupted' && run.reason === 'time-limit');
  const terminal = isTerminalTicket(ticket);
  const handOff = `wozka spec hand-off ${terminal ? nameOf(ticket).replace(/\/spec-([^/]*)$/, '/$1') : ''}`;
  if (run !== undefined && stopped) {
    const waits = stage === 'spec' || stage === 'build';
    const again = waits ? fresh.some(({ kind, recordedAt }) => (kind === 'comment' || kind === 'handed-over') && recordedAt > run.endedAt!) : fresh.length > 0;
    if (again) return act;
    const next = terminal && waits ? 'a new handoff' : 'a comment on the ticket';
    const approvable = refused ? approvableOf(store, ticket) : undefined;
    if (refused) return { for: 'approval', text: `your approval of files, and then ${next}`, ...(approvable !== undefined && { command: `wozka approve ${approvable}` }) };
    return terminal && waits ? { for: 'developer', text: `${next}, as its run of ${run.workflow} did not finish`, command: handOff } : { for: 'comment', text: `${next}, as its run of ${run.workflow} did not finish` };
  }

  switch (stage) {
    case 'triage':
      if (fresh.length === 0) return { for: 'comment', text: 'a comment on the ticket' };
      return isPull ? watch('start its work once its CI has finished') : watch('start its triage');
    case 'questions':
      return fresh.length > 0 ? act : { for: 'answers', text: 'answers on the ticket' };
    case 'spec':
      if (run?.routedTo) return watch(`start ${run.routedTo}`);
      if (terminal && findSpec(store, ticket) === undefined) return { for: 'developer', text: 'you, to write the spec and hand it over', command: handOff };
      return watch('start its work');
    case 'spec-approval':
      return fresh.length > 0 ? act : { for: 'approval', text: 'an approval of its spec pull request' };
    case 'build':
      return run?.state === 'succeeded' && run.workflow !== 'triage' ? { for: 'review', text: 'its pull request to be marked ready for review' } : watch('start its work');
    case 'review':
      return fresh.length > 0 ? act : { for: 'review', text: 'a review or the merge of its pull request' };
  }
}

/** What `wozka approve` takes for it: the ticket once it has a worktree, else its repo. None for a ticket in Jira whose repo is not chosen. */
function approvableOf(store: Store, ticket: Ref): string | undefined {
  if (findWorktree(store, ticket) !== undefined) return shownName(ticket);
  const repo = isJiraTicket(ticket) ? jiraTicketOf(store, ticket)?.repo : ticket.tracker;
  return repo === undefined ? undefined : visibleName(repo);
}
