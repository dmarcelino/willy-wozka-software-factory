import { type Jira, JiraError, jqlText } from '../../jira/api.ts';
import { canInform, type InformPlace } from '../../jira/people.ts';
import type { FoundIssue, JiraAccount, StatusCategory } from '../../jira/types.ts';
import { GitHubError } from '../../github/api.ts';
import { openAnnouncements } from '../../state/comments.ts';
import { eventsOf, feedIn, feedOf, isKnownEvent, keepFeedIn, type NewEvent, recordEventIn } from '../../state/events.ts';
import { linkedWorkIn, openJiraTickets, projectKeyOf, recordJiraTicketIn, ticketOfIssueIn } from '../../state/jira.ts';
import { recordThreadIn, setThreadOpen } from '../../state/threads.ts';
import { findTicket, type Ref, recordTicketIn, type Ticket } from '../../state/tickets.ts';
import { MAX_PAGES } from '../read.ts';
import { type Labels, ownCommentId } from '../rules.ts';
import { waitsForRecord } from '../thread.ts';
import { commentDecision, type JiraDecision, mayBeOwnInJira, moveDecision, movesOf, nameOf, needsInform, triggerOf, wantsTriggerLook } from './rules.ts';
import { isOwnInJira, type JiraRecordOptions, type JiraThread, readThread, takeJiraRecord } from './thread.ts';

// One pass over one Jira project: docs/poller.md, "Jira". A search finds new triggers, and the factory's open tickets are
// read by the id of their issue. It never writes to Jira.

/** How far a search looks back before where reading stopped, in minutes: it can be behind by some of them. */
export const OVERLAP_MINUTES = 10;
/** Jira makes at most this many issues current in one search. */
const CHUNK = 50;
/** An answer counts from this long before the ticket was recorded as waiting for it: the questions are posted first. */
const ASKED_BEFORE_MS = 60_000;
/** An issue that Jira does not show any more is asked for again after this time. */
const GONE_MS = 10 * 60_000;
/** After this many issues in a row for which Jira gave no answer, it is taken to be down, and the pass ends. */
const FAILURES = 3;

/** What the reader keeps in memory between passes. Lost on a restart, which only costs a call or a line said twice. */
export interface JiraMemory {
  /** What was said already, so that it is said once. */
  said: Set<string>;
  /** The labelled issues that were looked at and are no ticket, by id: Jira's time of their last change. */
  looked: Map<string, string>;
  /** Tickets with a comment that may be the factory's, by the id of their issue: at which state they were read. */
  unsure: Map<string, string>;
  /** Issues that Jira does not show, by id: when to ask again. */
  gone: Map<string, number>;
  statuses: Map<string, StatusCategory>;
  /** What Jira's clock is ahead of this machine's, in milliseconds, to the second. */
  offset: number;
}

export const newJiraMemory = (): JiraMemory => ({ said: new Set(), looked: new Map(), unsure: new Map(), gone: new Map(), statuses: new Map(), offset: 0 });

export interface JiraReader extends JiraRecordOptions {
  jira: Jira;
  /** The key of the Jira project, such as `PLAT`. */
  project: string;
  /** The repos of its entry. With one, a ticket is for that repo from its trigger. */
  repos: readonly string[];
  labels: Labels;
  /** Who can answer triage's questions, as `jiraStart` read it. */
  informs: Pick<InformPlace, 'inform' | 'roleMembers'>;
  memory: JiraMemory;
  /** A line for standard error, about what was ignored or held back. Never text of Jira but a display name. */
  say: (line: string) => void;
  /** Only tests take another clock. */
  now?: () => number;
}

/** An event from Jira that was recorded in this pass. */
export interface JiraRecorded {
  site: string;
  /** The ticket's key, such as `PLAT-7`. */
  thread: string;
  kind: NewEvent['kind'];
  key: string;
  by: JiraAccount | null;
  ticket: Ref;
}

interface Pass {
  reader: JiraReader;
  recorded: JiraRecorded[];
  /** The first problem that concerned one issue only: the others are read, and it is thrown at the end. */
  failed: Error | undefined;
  /** For how many issues in a row Jira gave no answer. */
  failures: number;
}

/**
 * Reads the project once. The events it records are added to `recorded`, also those before a failure. A failed call throws;
 * what was recorded before it stays. One that concerns a single issue is thrown once the others were read.
 */
export async function readJira(reader: JiraReader, recorded: JiraRecorded[] = []): Promise<JiraRecorded[]> {
  const pass: Pass = { reader, recorded, failed: undefined, failures: 0 };
  await readTriggers(pass);
  await readTickets(pass);
  if (pass.failed !== undefined) throw pass.failed;
  return recorded;
}

const clock = ({ now = Date.now }: JiraReader): number => now();
const timeOf = (ms: number): string => new Date(ms).toISOString();

function sayOnce({ reader }: Pass, key: string, line: string): void {
  if (reader.memory.said.has(key)) return;
  reader.memory.said.add(key);
  reader.say(line);
}

/** Says what a rule decided against, once. */
function tell(pass: Pass, decision: JiraDecision, key: string, issue: string, what = ''): void {
  const said = decision.result === 'ignored' ? 'ignored' : decision.result === 'left-out' ? 'left out' : undefined;
  if (said !== undefined && 'why' in decision) sayOnce(pass, `${key} ${decision.why}`, `${pass.reader.site} ${issue}: ${said} ${decision.why}${what}`);
}

/** Reads one issue. When it fails for that issue only, the rest of the pass goes on. Returns whether it was read. */
async function attempt(pass: Pass, read: () => Promise<void>): Promise<boolean> {
  try {
    await read();
    pass.failures = 0;
    return true;
  } catch (error) {
    if (error instanceof JiraError) {
      // Jira asks to wait, or takes the token no more: no use in asking for the next one.
      if (error.waitUntil !== undefined || error.status === 401) throw error;
      // A refusal is an answer. The oldest tickets are read first, so counting it would keep the newer ones from being read for good.
      const answered = error.status !== undefined && error.status < 500;
      pass.failures = answered ? 0 : pass.failures + 1;
      if (pass.failures >= FAILURES) throw error;
    } else if (!(error instanceof GitHubError)) throw error;
    // That a repo waits is said for the repo. Another problem is worth more.
    if (pass.failed === undefined || (pass.failed instanceof GitHubError && pass.failed.waitUntil !== undefined)) pass.failed = error;
    return false;
  }
}

/** One page of a search. Each answer says what time it is at Jira. */
async function search(pass: Pass, ...[jql, fields, more]: Parameters<Jira['search']>): ReturnType<Jira['search']> {
  const { reader } = pass;
  reader.checkStop?.();
  const found = await reader.jira.search(jql, fields, more);
  if (found.date !== undefined) reader.memory.offset = found.date - clock(reader);
  return found;
}

// --- New triggers ---

/** Finds the labelled issues that changed since reading stopped, and looks at each that is no ticket. */
async function readTriggers(pass: Pass): Promise<void> {
  const { reader } = pass;
  const { site, project, store, labels, memory } = reader;
  const list = `jira-${project}`;
  // The time is relative, so that the time zone of the developer's account does not matter. The oldest change comes first.
  const query = (minutes: number) => `project = ${jqlText(project)} AND labels = ${jqlText(labels.trigger)} AND updated >= "-${minutes}m" ORDER BY updated ASC`;
  const fields = ['labels', 'assignee', 'creator', 'created', 'updated', 'issuetype'] as const;
  const jiraNow = () => clock(reader) + memory.offset;
  const position = feedOf(store, site, list)?.position;
  if (position === undefined) {
    // The first pass over a project: from now on, by Jira's clock. Nothing from before.
    await search(pass, query(1), fields);
    const start = timeOf(jiraNow());
    store.transaction(db => keepFeedIn(db, site, list, { position: `${start} ${start}` }));
    return;
  }
  const [from, upTo] = position.split(' ').map(time => timeOf(Date.parse(time))) as [string, string];
  const minutes = () => Math.max(0, Math.ceil((jiraNow() - Date.parse(upTo)) / 60_000)) + OVERLAP_MINUTES;
  let asked = minutes();
  let found = await search(pass, query(asked), fields);
  // This machine's clock was behind Jira's, so the search did not reach back far enough.
  if (minutes() > asked) found = await search(pass, query((asked = minutes())), fields);
  const read = timeOf(jiraNow());
  let whole = true;
  let reached = read;
  for (let page = 1; ; page++) {
    for (const issue of found.issues) whole = (await attempt(pass, () => lookAt(pass, issue, from))) && whole;
    if (found.next === undefined) break;
    const last = found.issues.at(-1)?.updated;
    // The next pass starts further on only from a later minute. Until then this one goes on, or none would come further.
    if (page >= MAX_PAGES && last !== undefined && Date.parse(last) - Date.parse(upTo) > 60_000) {
      reached = last;
      sayOnce(pass, `more ${last}`, `${site} ${project}: more labelled issues changed than one pass reads. The rest are read in the next pass.`);
      break;
    }
    found = await search(pass, query(asked), fields, { next: found.next });
  }
  // Only once everything found was handled: whoever is stopped before finds it again.
  if (!whole) return;
  store.transaction(db => {
    // Another process may have read further meanwhile.
    const kept = feedIn(db, site, list)?.position.split(' ')[1];
    if (kept === undefined || Date.parse(kept) <= Date.parse(reached)) keepFeedIn(db, site, list, { position: `${from} ${reached}` });
  });
}

/** Looks at a labelled issue that is no ticket: its history says whether it was triggered. */
async function lookAt(pass: Pass, found: FoundIssue, from: string): Promise<void> {
  const { reader } = pass;
  const { site, project, jira, store, who, labels, repos, memory } = reader;
  if (!wantsTriggerLook(found, who, labels)) return;
  // By its id: an issue that was a ticket under another key, or whose ticket has ended, is not triggered again.
  const known = () => store.transaction(db => ticketOfIssueIn(db, site, found.id)) !== undefined;
  if (known() || (found.updated !== undefined && memory.looked.get(found.id) === found.updated)) return;
  reader.checkStop?.();
  // The search can be behind, and the history is not: what it is compared with has to be of now.
  const issue = await jira.issue(found.id);
  if (issue === undefined || projectKeyOf(issue) !== project) return;
  reader.checkStop?.();
  const decision = triggerOf(issue, await jira.history(issue.id), who, labels, from);
  tell(pass, decision, `trigger ${issue.id}`, issue.key);
  if (decision.result === 'event') {
    const ticket = { tracker: site, key: issue.key };
    let other: Ticket | undefined;
    const made = store.transaction(db => {
      // Linked to other work: not while that is open, and not by what was set before it ended. Any later change of the
      // issue, such as its move to "Done", would start it otherwise.
      other = linkedWorkIn(db, site, issue.id).find(({ stage, changedAt }) => stage !== 'ended' || Date.parse(decision.at) <= Date.parse(changedAt) + memory.offset);
      if (other !== undefined) return false;
      // A ticket is triggered once, also one that has ended.
      if (ticketOfIssueIn(db, site, issue.id) !== undefined || !recordTicketIn(db, ticket).created) return false;
      recordThreadIn(db, ticket, ticket, 'issue', decision.at);
      recordJiraTicketIn(db, ticket, { issueId: issue.id, ...(repos.length === 1 && { repo: repos[0] }) });
      return recordEventIn(db, toEvent(ticket, decision));
    });
    if (made) pass.recorded.push(toRecorded(ticket, decision));
    if (other !== undefined) {
      const why = other.stage === 'ended' ? `it was set before ticket ${other.key} of ${other.tracker}, which is linked to this issue, ended` : `ticket ${other.key} of ${other.tracker} works on this issue`;
      sayOnce(pass, `linked ${issue.id} ${decision.at} ${why}`, `${site} ${issue.key}: ignored the trigger, as ${why}. To start the issue as a ticket, add the label again${other.stage === 'ended' ? '' : ' once that has ended'}.`);
    }
  }
  if (found.updated !== undefined) memory.looked.set(found.id, found.updated);
}

type Event = Extract<JiraDecision, { result: 'event' }>;

const toEvent = (ticket: Ref, { kind, key, by, at, via, comment }: Event): NewEvent => ({
  tracker: ticket.tracker, key, ticket, thread: ticket.key, kind, actor: null, ...(by !== null && { account: by.id }), happenedAt: at, via, ...(comment !== undefined && { comment }),
});
const toRecorded = (ticket: Ref, { kind, key, by }: Event): JiraRecorded => ({ site: ticket.tracker, thread: ticket.key, kind, key, by, ticket });

// --- The factory's open tickets ---

type Open = Ticket & { issueId: string };

/** Reads each open ticket whose issue changed since it was read, or whose record waits to be taken. */
async function readTickets(pass: Pass): Promise<void> {
  const { reader } = pass;
  const { site, project, store, memory } = reader;
  // A ticket whose issue is gone is asked for alone, and not at each pass.
  const open = openJiraTickets(store, site, project).filter(({ issueId }) => (memory.gone.get(issueId) ?? 0) <= clock(reader));
  const lost = open.filter(({ issueId }) => memory.gone.has(issueId));
  const known = open.filter(({ issueId }) => !memory.gone.has(issueId));
  for (let start = 0; start < known.length; start += CHUNK) await readChunk(pass, known.slice(start, start + CHUNK));
  for (const ticket of lost) await attempt(pass, () => readAlone(pass, ticket));
}

async function readChunk(pass: Pass, chunk: readonly Open[]): Promise<void> {
  const ids = chunk.map(({ issueId }) => issueId);
  const current = new Map<string, FoundIssue>();
  try {
    let next: string | undefined;
    do {
      const found = await search(pass, `id in (${ids.join(', ')})`, ['updated', 'status'], { reconcile: ids, next });
      for (const issue of found.issues) current.set(issue.id, issue);
      next = found.next;
    } while (next !== undefined);
  } catch (error) {
    // Jira can refuse the whole search for one issue that is gone: each is then asked for alone.
    if (!(error instanceof JiraError) || error.status !== 400) throw error;
    current.clear();
  }
  for (const ticket of chunk) {
    const found = current.get(ticket.issueId);
    await attempt(pass, () => (found?.updated === undefined ? readAlone(pass, ticket) : readTicket(pass, ticket, found.updated)));
  }
}

/** A ticket that the search did not find, by the id of its issue. */
async function readAlone(pass: Pass, ticket: Open): Promise<void> {
  const { reader } = pass;
  reader.checkStop?.();
  const issue = await reader.jira.issue(ticket.issueId);
  if (issue === undefined) return isGone(pass, ticket);
  reader.memory.gone.delete(ticket.issueId);
  await readTicket(pass, ticket, issue.updated);
}

/** Says once that an issue cannot be read any more. It ends nothing: it can come back, as after a change of rights. */
function isGone(pass: Pass, { tracker, key, issueId }: Open): void {
  pass.reader.memory.gone.set(issueId, clock(pass.reader) + GONE_MS);
  sayOnce(pass, `gone ${issueId}`, `${tracker} ${key}: cannot be read any more. Jira does not show its issue: it was deleted, or your account may not see it now. The ticket stays as it is.`);
}

/** Reads a ticket whose issue changed at `updated`: records its events, then takes its record, then keeps where it was read to. */
async function readTicket(pass: Pass, ticket: Open, updated: string): Promise<void> {
  const { reader } = pass;
  const { site, store, memory } = reader;
  const list = `jira-issue-${ticket.issueId}`;
  // An announcement that is resolved later says whose a comment was: until then the issue counts as not read to its end.
  const state = () => `${updated} ${openAnnouncements(store, ticket).join(' ')}`;
  const seen = feedOf(store, site, list)?.position === updated || memory.unsure.get(ticket.issueId) === state();
  if (seen && !waitsForRecord(reader, ticket)) return;
  const thread = await readThread(reader, ticket.issueId);
  if (thread === undefined) return isGone(pass, ticket);
  const { unsure, failed } = await recordNews(pass, ticket, thread);
  const record = await takeJiraRecord(reader, ticket, thread, memory.offset);
  for (const { what, thread: where, id, by, at } of record?.heldBack ?? []) {
    if (where !== ticket.key) continue;
    const change = what === 'text' ? 'a change of its text' : what === 'edit' ? 'an edit' : 'a comment';
    sayOnce(pass, `held ${ticket.issueId} ${what} ${id ?? ''} ${at}`, `${site} ${ticket.key}: held back ${change} by ${nameOf(by && { name: by.login ?? '' })}, who cannot start work${id === undefined ? '' : ` (comment ${id})`}`);
  }
  // Last, and after the events: whoever is stopped before reads the issue again, and knows each event by its key.
  if (failed !== undefined) throw failed;
  if (unsure) memory.unsure.set(ticket.issueId, state());
  else {
    memory.unsure.delete(ticket.issueId);
    store.transaction(db => keepFeedIn(db, site, list, { position: updated }));
  }
}

/** Records the new comments and closes of a ticket. Says whether a comment may be the factory's, and why one could not be decided. */
async function recordNews(pass: Pass, ticket: Open, { issue, history, comments }: JiraThread): Promise<{ unsure: boolean; failed: Error | undefined }> {
  const { reader } = pass;
  const { site, jira, store, who, informs, memory } = reader;
  const trigger = eventsOf(store, ticket).find(({ kind }) => kind === 'triggered');
  const since = timeOf(Date.parse(trigger?.happenedAt ?? ticket.createdAt));
  const now = findTicket(store, ticket) ?? ticket;
  const asked = now.stage === 'questions' ? timeOf(Date.parse(now.changedAt) + memory.offset - ASKED_BEFORE_MS) : undefined;
  // First those it knows: each uses up its announcement.
  const own = new Set(comments.filter(comment => isOwnInJira(store, ticket, comment, who)).map(({ id }) => id));
  const announced = openAnnouncements(store, ticket).map(at => Date.parse(at) + memory.offset);
  const events: Event[] = [];
  let unsure = false;
  let failed: Error | undefined;
  /** What Jira said of a person in this pass. */
  const told = new Map<string, boolean>();
  for (const comment of comments) {
    const place = { own: own.has(comment.id), known: isKnownEvent(store, site, ownCommentId(comment.id)), unsure: mayBeOwnInJira(comment, who, announced), since, asked };
    let answers: boolean | undefined;
    if (needsInform(comment, place, who)) {
      const { id } = comment.author!;
      try {
        reader.checkStop?.();
        answers = told.get(id) ?? (await canInform(jira, comment.author, { issue: ticket.issueId, ...informs }));
        told.set(id, answers);
      } catch (error) {
        if (!(error instanceof JiraError)) throw error;
        // No answer is no refusal: the comment is read again, so that it is not lost. What others wrote counts now.
        failed ??= error;
        continue;
      }
    }
    const decision = commentDecision(comment, { ...place, informs: answers }, who);
    tell(pass, decision, `comment ${comment.id}`, ticket.key, ` (comment ${comment.id})`);
    if (decision.result === 'ignored' && place.unsure) unsure = true;
    if (decision.result === 'event') events.push(decision);
  }
  memory.statuses.set(issue.status.id, issue.status.category);
  for (const move of movesOf(history, since)) {
    if (isKnownEvent(store, site, `ticket-closed-${move.change}`)) continue;
    const category = await categoryOf(reader, move.to);
    if (category === undefined) sayOnce(pass, `status ${move.change}`, `${site} ${ticket.key}: was moved to a status that Jira does not show any more, so whether that was a close cannot be told. It is taken for none.`);
    const decision = moveDecision(move, category);
    if (decision.result === 'event') events.push(decision);
  }
  events.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const ref = { tracker: ticket.tracker, key: ticket.key };
  const fresh = store.transaction(db => {
    // Moved away from "Done" again, the issue is open again. The close before it stays an event, as on GitHub.
    setThreadOpen(db, ref, issue.status.category !== 'done');
    return events.filter(event => recordEventIn(db, toEvent(ref, event)));
  });
  pass.recorded.push(...fresh.map(event => toRecorded(ref, event)));
  return { unsure, failed };
}

/** The category of a status that the history names by its id. Jira is asked once for each it is not in now. */
async function categoryOf({ jira, memory, checkStop }: JiraReader, id: string | null): Promise<StatusCategory | undefined> {
  if (id === null) return undefined;
  const known = memory.statuses.get(id);
  if (known !== undefined) return known;
  checkStop?.();
  const status = await jira.status(id);
  if (status !== undefined) memory.statuses.set(id, status.category);
  return status?.category;
}
