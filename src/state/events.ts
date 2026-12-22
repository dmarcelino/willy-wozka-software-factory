import type { Database } from 'bun:sqlite';
import { ACCOUNT_ID, ISSUE_KEY, SITE } from '../jira/types.ts';
import { now, type Store } from './store.ts';
import { type Ref, type Stage, ticketId } from './tickets.ts';

// What the poller found: docs/poller.md. An event is recorded once, by a key made of GitHub's own ids, and stays new
// until whoever acts on it marks it done or sets it aside. The store holds no text: keys, ids, numbers, times, commits
// and tags.

/**
 * An older release refuses a kind it does not know, and names it: `ready` came with the review loop, `handed-over` with a
 * developer's spec from the terminal.
 */
export const EVENT_KINDS = ['triggered', 'comment', 'approval', 'review', 'merged', 'closed', 'ticket-closed', 'ready', 'handed-over'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * How an event came. `kind` says what it means, `via` where it came from, and `comment` which comment caused it. Code
 * that acts on events reads these, never the key. `terminal` and `mcp` are the developer's own machine: a command, or a
 * session through the MCP server.
 */
export const VIAS = ['label', 'assignment', 'comment', 'review', 'merge', 'close', 'ready', 'terminal', 'mcp'] as const;
export type Via = (typeof VIAS)[number];
/** What comes from this machine and not from GitHub or Jira, and the only kinds that can. */
const HERE: readonly Via[] = ['terminal', 'mcp'];
const FROM_HERE: readonly EventKind[] = ['handed-over', 'triggered'];

/** `new` until it is done, or set aside: then it starts nothing. */
export type EventState = 'new' | 'done' | 'set-aside';
const STATES: readonly EventState[] = ['new', 'done', 'set-aside'];

export interface NewEvent {
  /** Such as `github.com/acme/webshop`, or `acme.atlassian.net` for an event from Jira. */
  tracker: string;
  /** Unique in the tracker, such as `comment-1234` or `approval-label-987`. */
  key: string;
  ticket: Ref;
  /**
   * The issue or pull request it happened in, such as `12`. For a spec handed over from the terminal, the ticket's own key,
   * such as `spec-export-orders`, which no thread on GitHub can have. For an event from Jira, the ticket's key: `PLAT-7`.
   */
  thread: string;
  kind: EventKind;
  /** GitHub's id of whoever did it, when GitHub says. Null for an event from Jira. */
  actor: number | null;
  /** The Jira account id of whoever did it, only for an event from Jira, and when Jira says. */
  account?: string | undefined;
  /** GitHub's or Jira's time of it. */
  happenedAt: string;
  /** For an approval or a review: the commit it is for. For a trigger on a pull request: its head when the poller read it. */
  commit?: string | undefined;
  via: Via;
  /**
   * The comment or review that caused it, in the form the factory knows its own by: `comment-1234` for a comment of an
   * issue or pull request, `review-comment-1234` for a review comment, `review-1234` for a review.
   */
  comment?: string | undefined;
}

export interface RecordedEvent extends Omit<NewEvent, 'via'> {
  id: number;
  state: EventState;
  recordedAt: string;
  /** Null only for a trigger recorded before events said how they came. */
  via: Via | null;
}

const KEY = /^[a-z]+(?:-[a-z]+)*-[1-9]\d{0,18}$/;
const THREAD = /^[1-9]\d{0,9}$/;
/** The key of a ticket of a spec from the terminal: `spec-` and a plain name. */
export const TERMINAL_KEY = /^spec-[A-Za-z0-9][\w.-]{0,39}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/**
 * The forms of `own_comment` and of what caused an event. GitHub numbers review comments and reviews apart from the
 * comments of issues, so each has a form of its own.
 */
export const OWN_ID = /^(?:comment|review-comment|review)-[1-9]\d{0,18}$/;
/** For a Jira project: from when it is read, and up to when. */
const JIRA_PROJECT_LIST = /^jira-[A-Z][A-Z0-9_]{1,49}$/;
const JIRA_ISSUE_LIST = /^jira-issue-[1-9]\d{0,18}$/;
const LIST = /^(?:events|comments|reviews-[1-9]\d{0,9})$/;
const POSITION = /^(?:0|[1-9]\d{0,18}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)$/;
const TWO_TIMES = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]{0,200}"$/;

/** Records an event within a transaction. Returns false, and changes nothing, when its key is known. */
export function recordEventIn(db: Database, event: NewEvent): boolean {
  assertEvent(event);
  const { tracker, key, ticket, thread, kind, actor, account, happenedAt, commit, via, comment } = event;
  const { changes } = db.run(
    `INSERT INTO event (tracker, key, ticket_id, thread, kind, actor, happened_at, commit_id, state, recorded_at, via, comment_id, actor_account)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [tracker, key, ticketId(db, ticket), thread, kind, actor, happenedAt, commit ?? null, now(), via, comment ?? null, account ?? null]
  );
  return changes === 1;
}

export function recordEvent(store: Store, event: NewEvent): boolean {
  return store.transaction(db => recordEventIn(db, event));
}

/** How many events came by `via` since a time of this machine, within the transaction that adds another. */
export function countViaIn(db: Database, via: Via, since: string): number {
  return db.query<{ n: number }, [string, string]>('SELECT count(*) AS n FROM event WHERE via = ? AND recorded_at > ?').get(via, since)!.n;
}

/** Whether an event with this key is recorded. */
export function isKnownEvent(store: Store, tracker: string, key: string): boolean {
  return store.transaction(db => db.query('SELECT 1 FROM event WHERE tracker = ? AND key = ?').get(tracker, key) !== null);
}

/** The events that are not done, oldest first. With `stages`, only those of tickets in one of them. */
export function newEvents(store: Store, limit = 100, stages?: readonly Stage[]): RecordedEvent[] {
  const of = stages === undefined ? '' : ` AND ticket.stage IN (${stages.map(() => '?').join(', ')})`;
  return store.transaction(db => select(db, `WHERE event.state = 'new'${of} ORDER BY event.id LIMIT ?`, [...(stages ?? []), limit]));
}

/**
 * The new comments of tickets in `spec` or `build` whose latest run is a run for work that failed, reached its time
 * limit or was refused for files that wait for approval, recorded after that run ended: what can start that work again (docs/poller.md, "Runs"). Oldest first. The
 * other events of those tickets, and the events of other tickets in those stages, wait for later steps, and do not fill
 * the window.
 */
export function newCommentsAfterFailedWork(store: Store, limit: number, triage: string): RecordedEvent[] {
  return store.transaction(db =>
    select(
      db,
      `JOIN run ON run.id = (SELECT max(o.id) FROM run o WHERE o.ticket_id = ticket.id)
       WHERE event.state = 'new' AND event.kind = 'comment' AND ticket.stage IN ('spec', 'build') AND run.workflow != ?
         AND (run.state = 'failed' OR (run.state = 'interrupted' AND run.reason = 'time-limit') OR (run.state = 'refused' AND run.reason = 'not-approved')) AND event.recorded_at > run.ended_at
       ORDER BY event.id LIMIT ?`,
      [triage, limit]
    )
  );
}

/**
 * The new events of tickets in `spec-approval` and `review`, and the merges, closes and `ready` of tickets in `spec` and
 * `build`: what the spec approval, the review loop and the close stage act on (docs/poller.md, "Runs"). Oldest first.
 * The other events of tickets at work wait, and do not fill the window.
 */
export function newEventsOfReview(store: Store, limit: number): RecordedEvent[] {
  return store.transaction(db =>
    select(
      db,
      `WHERE event.state = 'new' AND (ticket.stage IN ('spec-approval', 'review')
         OR (ticket.stage IN ('spec', 'build') AND event.kind IN ('merged', 'closed', 'ticket-closed', 'ready')))
       ORDER BY event.id LIMIT ?`,
      [limit]
    )
  );
}

/**
 * The new handoffs of specs from the terminal, of tickets in `spec` or `build`: each starts `story-build`, the first one
 * and one after a failed build (docs/stories.md). Oldest first.
 */
export function newHandOvers(store: Store, limit: number): RecordedEvent[] {
  return store.transaction(db => select(db, `WHERE event.state = 'new' AND event.kind = 'handed-over' AND ticket.stage IN ('spec', 'build') ORDER BY event.id LIMIT ?`, [limit]));
}

/** All events of a ticket, oldest first. */
export function eventsOf(store: Store, ticket: Ref): RecordedEvent[] {
  return store.transaction(db => select(db, 'WHERE event.ticket_id = ? ORDER BY event.id', [ticketId(db, ticket)]));
}

/** Marks an event done, within the transaction of what was done for it. Returns false when it was done already. */
export function finishEventIn(db: Database, id: number): boolean {
  return db.run("UPDATE event SET state = 'done' WHERE id = ? AND state = 'new'", [id]).changes === 1;
}

export function finishEvent(store: Store, id: number): boolean {
  return store.transaction(db => finishEventIn(db, id));
}

/** Sets an event aside, within a transaction: it starts nothing and is not handed out. Only a new one. */
export function setAsideIn(db: Database, id: number): boolean {
  return db.run("UPDATE event SET state = 'set-aside' WHERE id = ? AND state = 'new'", [id]).changes === 1;
}

/** Sets aside the new events that a comment caused, whatever their kind. Returns how many. */
export function setAsideCausedBy(db: Database, tracker: string, comment: string): number {
  return db.run("UPDATE event SET state = 'set-aside' WHERE tracker = ? AND comment_id = ? AND state = 'new'", [tracker, comment]).changes;
}

/** An event by its id, within a transaction. */
export function eventIn(db: Database, id: number): RecordedEvent | undefined {
  return select(db, 'WHERE event.id = ?', [id])[0];
}

/** Where reading a list of GitHub stopped, and GitHub's tag of its last answer. For Jira, up to when a project or an issue was read. */
export interface Feed {
  position: string;
  etag?: string | undefined;
  readAt: string;
}

export function feedOf(store: Store, tracker: string, list: string): Feed | undefined {
  return store.transaction(db => feedIn(db, tracker, list));
}

export function feedIn(db: Database, tracker: string, list: string): Feed | undefined {
  const row = db.query<{ position: string; etag: string | null; read_at: string }, [string, string]>('SELECT position, etag, read_at FROM feed WHERE tracker = ? AND list = ?').get(tracker, list);
  return row === null ? undefined : { position: row.position, etag: row.etag ?? undefined, readAt: row.read_at };
}

/** Keeps where reading stopped, within the transaction that records the events read up to there. */
export function keepFeedIn(db: Database, tracker: string, list: string, { position, etag }: { position: string; etag?: string | undefined }): void {
  const fits = JIRA_PROJECT_LIST.test(list) ? TWO_TIMES.test(position) : JIRA_ISSUE_LIST.test(list) ? TIME.test(position) : LIST.test(list) && POSITION.test(position);
  if (!fits || (etag !== undefined && !ETAG.test(etag))) throw new Error('This is not where a list of GitHub was read up to, nor a project or an issue of Jira, so it was not recorded');
  db.run(
    `INSERT INTO feed (tracker, list, position, etag, read_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (tracker, list) DO UPDATE SET position = excluded.position, etag = excluded.etag, read_at = excluded.read_at`,
    [tracker, list, position, etag ?? null, now()]
  );
}

/** Refuses anything that could be text of a ticket. Does not repeat what it got. */
function assertEvent({ tracker, key, thread, kind, actor, account, happenedAt, commit, via, comment }: NewEvent): void {
  if (!KEY.test(key)) throw new Error('This is not the key of an event, so nothing was recorded');
  // Only a handoff is of no thread on GitHub, and it comes from this machine only.
  const [handOff, here] = [kind === 'handed-over', HERE.includes(via)];
  const jira = SITE.test(tracker.toLowerCase());
  const known = handOff ? !jira && here && TERMINAL_KEY.test(thread) && !thread.includes('..') : (jira ? ISSUE_KEY : THREAD).test(thread);
  if (!known || (here && !FROM_HERE.includes(kind))) throw new Error('This is not the number of an issue or a pull request, so nothing was recorded');
  if (!EVENT_KINDS.includes(kind)) throw new Error('This is not a kind of event, so nothing was recorded');
  if (actor !== null && (!Number.isSafeInteger(actor) || actor < 1)) throw new Error('This is not the id of a person, so nothing was recorded');
  if (jira ? actor !== null || (account !== undefined && !ACCOUNT_ID.test(account)) : account !== undefined) throw new Error('This is not the id of a person there, so nothing was recorded');
  if (!TIME.test(happenedAt)) throw new Error('This is not a time of GitHub, so nothing was recorded');
  if (commit !== undefined && !COMMIT.test(commit)) throw new Error('This is not a commit, so nothing was recorded');
  if (!VIAS.includes(via)) throw new Error('This is not how an event comes, so nothing was recorded');
  if (comment !== undefined && !OWN_ID.test(comment)) throw new Error('This is not the id of a comment, so nothing was recorded');
}

function select(db: Database, where: string, values: (string | number)[]): RecordedEvent[] {
  const rows = db
    .query<Record<string, any>, (string | number)[]>(
      `SELECT event.id, event.tracker, event.key, ticket.tracker AS ticket_tracker, ticket.key AS ticket_key, event.thread, event.kind, event.actor,
              event.happened_at, event.commit_id, event.state, event.recorded_at, event.via, event.comment_id, event.actor_account
       FROM event JOIN ticket ON ticket.id = event.ticket_id ${where}`
    )
    .all(...values);
  return rows.map(row => {
    if (!EVENT_KINDS.includes(row.kind)) throw new Error(`Event ${row.key} of ${row.tracker} is of a kind this version does not know: ${row.kind}`);
    if (!STATES.includes(row.state) || (row.via !== null && !VIAS.includes(row.via))) throw new Error(`Event ${row.key} of ${row.tracker} is in a state this version does not know`);
    return {
      id: row.id, tracker: row.tracker, key: row.key, ticket: { tracker: row.ticket_tracker, key: row.ticket_key }, thread: row.thread, kind: row.kind,
      actor: row.actor, happenedAt: row.happened_at, ...(row.commit_id !== null && { commit: row.commit_id }), state: row.state, recordedAt: row.recorded_at,
      via: row.via, ...(row.comment_id !== null && { comment: row.comment_id }), ...(row.actor_account !== null && { account: row.actor_account }),
    };
  });
}
