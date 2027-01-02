import { isTerminalTicket } from '../spec/developer.ts';
import { findSpec } from '../spec/records.ts';
import type { Database } from 'bun:sqlite';
import { type Account, commentFingerprint, type GitHub, GitHubError, type Listed, type Rights } from '../github/api.ts';
import type { Layout } from '../layout.ts';
import { isOwnComment, isOwnIn, openAnnouncements } from '../state/comments.ts';
import { eventsOf, feedIn, feedOf, isKnownEvent, keepFeedIn, type NewEvent, recordEventIn } from '../state/events.ts';
import type { Store } from '../state/store.ts';
import { ticketOfFix } from '../pull/fix.ts';
import { findThread, findThreadIn, openPullRequestsIn, recordThreadIn, setThreadOpen, type Thread, type ThreadOutcome, threadsOf } from '../state/threads.ts';
import { openTickets, type Ref, recordTicketIn } from '../state/tickets.ts';
import { type CommentItem, commentOf, headOf, type IssueEventItem, issueEventOf, type IssueItem, issueOf, pullAsIssueOf, type ReviewItem, reviewOf } from './items.ts';
import { canStart, commentDecision, type Decision, type Labels, mayBeOwn, ownCommentId, ownReviewId, reviewDecision, reviewNeedsRights, threadEventOf, triggerOf, wantsTriggerLook, type Who } from './rules.ts';
import { asksWhoEdited, EditsFailed, holdBack, lastVouching, OtherRepoFailed, type RepoSide, takeRecord, waitsForRecord } from './thread.ts';

// One pass over one repo: docs/poller.md. It reads GitHub's lists, records what counts as events, and keeps where it
// stopped in the same transaction. It never writes to GitHub.

/** At most this many pages of the repo's events, and calls for comments, in one pass. */
export const MAX_PAGES = 10;
const PAGE = 100;

/** What the reader keeps in memory between passes. Lost on a restart, which only costs a call or a line said twice. */
export interface ReaderMemory {
  /** When a list may be read again, as GitHub asked. */
  notBefore: Map<string, number>;
  /** What was said already, so that it is said once. */
  said: Set<string>;
}

export const newMemory = (): ReaderMemory => ({ notBefore: new Map(), said: new Set() });

export interface RepoReader {
  repo: string;
  gitHub: GitHub;
  store: Store;
  layout: Pick<Layout, 'tickets'>;
  who: Who;
  labels: Labels;
  memory: ReaderMemory;
  /**
   * For a repo that is listed as a submodule: the repo that lists it. Only the pull requests of tickets are read there then,
   * and nothing is triggered: docs/superprojects.md.
   */
  superproject?: string | undefined;
  /** For the record of a ticket with pull requests in other repos too: as in `RecordOptions`. */
  gitHubOf?: ((repo: string) => RepoSide | undefined) | undefined;
  gitHubFailed?: ((repo: string, error: GitHubError) => void) | undefined;
  /** A line for standard error, about what was ignored or held back. Never text of GitHub. */
  say: (line: string) => void;
  /** Asked before each call. Throws when the watcher is stopped. */
  checkStop?: () => void;
  /** Only tests take another clock. */
  now?: () => number;
}

/** An event that was recorded in this pass. */
export interface Recorded {
  repo: string;
  thread: number;
  kind: NewEvent['kind'];
  key: string;
  by: Account | null;
  ticket: Ref;
}

/** What one list of the pass found, to be recorded in one transaction with where reading stopped. */
interface Found {
  events: { event: NewEvent; by: Account | null; ticket: { thread: Ref; kind: Thread['kind'] } | undefined }[];
  /** Threads that were merged, closed or opened again. */
  open: { thread: Ref; open: boolean; outcome?: ThreadOutcome }[];
}

/**
 * Reads the repo once. Returns the events it recorded, which are added to `recorded`, also those before a failure. A failed
 * call throws; what was recorded before it stays.
 */
export async function readRepo(reader: RepoReader, recorded: Recorded[] = []): Promise<Recorded[]> {
  const vouch = new Map<string, { by: Account | null }>();
  const pass: Pass = { reader, recorded, vouch, heads: new Map(), rights: new Map(), date: undefined };
  await readEvents(pass);
  await readComments(pass);
  await readReviews(pass);
  await vouchFor(pass);
  return recorded;
}

/**
 * Takes the record of each open ticket of the repo whose last trigger, comment or review is not the action its record names:
 * the thread as it stands, in all of its repos. An event in a submodule's repo is taken here too, so that repo is read first. Also catches up after a kill between recording the event and writing the record. The record of a
 * Jira ticket, also for an event on its pull request here, is taken by the pass over Jira, which reads both.
 */
async function vouchFor(pass: Pass): Promise<void> {
  const { reader } = pass;
  let failed: OtherRepoFailed | undefined;
  for (const ticket of openTickets(reader.store).filter(({ tracker }) => tracker.toLowerCase() === reader.repo.toLowerCase())) {
    const last = lastVouching(reader.store, ticket);
    if (last === undefined || !waitsForRecord(reader, ticket)) continue;
    if (!due(pass, EDITS) && asksWhoEdited(reader, ticket)) continue;
    const known = last.tracker === reader.repo ? pass.vouch.get(last.key)?.by : undefined;
    const by = known ?? (last.actor === null ? null : { id: last.actor, login: undefined });
    try {
      const taken = await takeRecord(reader, ticket, { key: last.key, kind: last.kind === 'triggered' ? 'triggered' : last.kind === 'review' ? 'review' : 'comment', by, at: last.happenedAt, tracker: last.tracker });
      if (taken === undefined) sayOnce(pass, `settles ${ticket.key} ${last.key}`, `${reader.repo} #${ticket.key}: was changed just after it was handed over. Its text is taken once GitHub shows no change of it for a minute.`);
    } catch (error) {
      if (error instanceof EditsFailed) {
        editsFailed(pass, ticket, last.key, error.failure);
        continue;
      }
      // One submodule that gives no answer must not keep the records of the other tickets waiting.
      if (!(error instanceof OtherRepoFailed)) throw error;
      failed ??= error;
    }
  }
  if (failed !== undefined) throw failed;
}

/** The question who edited a text, by GraphQL, in the list of what GitHub asked to wait with. */
const EDITS = 'edits';

/**
 * The first record of this ticket is not taken, and the next pass asks again. GitHub counts GraphQL by itself, so when that
 * is used up, only this question waits. Asked by status to wait, as after too many calls of any kind, the whole repo does.
 */
function editsFailed(pass: Pass, ticket: Ref, action: string, failure: GitHubError): void {
  const { reader } = pass;
  if (failure.waitUntil === undefined) return sayOnce(pass, `edits ${ticket.key} ${action} ${failure.message}`, `${reader.repo} #${ticket.key}: ${failure.message} It is asked again in the next pass.`);
  if (failure.status !== undefined) throw failure;
  reader.memory.notBefore.set(`${reader.repo} ${EDITS}`, failure.waitUntil);
  reader.say(`${reader.repo}: GitHub asks to wait until ${new Date(failure.waitUntil).toISOString()} before it says who edited a text. The first record of a ticket waits for that.`);
}

interface Pass {
  reader: RepoReader;
  recorded: Recorded[];
  /** Who did what was recorded in this pass, by the key of its event: the login for the record. */
  vouch: Map<string, { by: Account | null }>;
  /** The head commit of each pull request, read once per pass. */
  heads: Map<number, string>;
  rights: Map<number, Rights | { failed: string }>;
  /** GitHub's time of the first answer of the pass. */
  date: number | undefined;
}

/** The list may be read now, unless GitHub asked to wait. */
function due({ reader }: Pass, list: string): boolean {
  const { memory, repo, now = Date.now } = reader;
  return (memory.notBefore.get(`${repo} ${list}`) ?? 0) <= now();
}

async function listed(pass: Pass, list: string, call: () => Promise<Listed>): Promise<Listed> {
  const { reader } = pass;
  reader.checkStop?.();
  const answer = await call();
  const { now = Date.now } = reader;
  if (answer.pollAfterMs !== undefined) reader.memory.notBefore.set(`${reader.repo} ${list}`, now() + answer.pollAfterMs);
  if (answer.modified && pass.date === undefined) pass.date = answer.date;
  return answer;
}

function sayOnce({ reader }: Pass, key: string, line: string): void {
  if (reader.memory.said.has(key)) return;
  reader.memory.said.add(key);
  reader.say(line);
}

/** Says what a rule decided against, once. */
function tell(pass: Pass, decision: Decision, key: string, what = ''): void {
  if (decision.result === 'ignored') sayOnce(pass, key, `${pass.reader.repo} #${decision.thread}: ignored ${decision.why}${what}`);
  if (decision.result === 'held') sayOnce(pass, key, `${pass.reader.repo} #${decision.thread}: held back ${decision.why}${what}`);
}

/** GitHub's time from which a ticket's threads are the factory's: its trigger, or else when it was recorded. */
function ticketSince(store: Store, ticket: Thread['ticket']): string {
  const trigger = eventsOf(store, ticket).find(({ kind }) => kind === 'triggered');
  return trigger?.happenedAt ?? new Date(ticket.createdAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * GitHub's time from which one thread is the factory's: the later of its ticket's start and when the thread was
 * recorded. What happened in a thread before the factory knew it starts nothing.
 */
export function threadSince(store: Store, thread: Thread): string {
  // A spec from the terminal has no trigger: its threads on GitHub are its code pull requests, which the factory opened.
  // GitHub's time of that answer is the start, not this machine's time of the ticket.
  if (thread.recordedAt !== undefined && isTerminalTicket(thread.ticket)) return thread.recordedAt;
  const ticket = ticketSince(store, thread.ticket);
  return thread.recordedAt !== undefined && thread.recordedAt > ticket ? thread.recordedAt : ticket;
}

async function headOfPull(pass: Pass, number: number): Promise<string> {
  const known = pass.heads.get(number);
  if (known !== undefined) return known;
  pass.reader.checkStop?.();
  const head = headOf(await pass.reader.gitHub.pullRequest(number));
  pass.heads.set(number, head);
  return head;
}

/** A pull request read as its issue, for the trigger rule. Its head is kept for the pass, as `headOfPull` keeps it. */
async function pullAsIssue(pass: Pass, number: number, issueId: number): Promise<IssueItem> {
  pass.reader.checkStop?.();
  const pull = await pass.reader.gitHub.pullRequest(number);
  pass.heads.set(number, headOf(pull));
  return pullAsIssueOf(pull, issueId);
}

function toEvent(pass: Pass, decision: Extract<Decision, { result: 'event' }>, ticket: Ref, commit?: string): NewEvent {
  return {
    tracker: pass.reader.repo, key: decision.key, ticket, thread: String(decision.thread), kind: decision.kind,
    actor: decision.actor?.id ?? null, happenedAt: decision.at, ...(commit !== undefined && { commit }),
    via: decision.via, ...(decision.comment !== undefined && { comment: decision.comment }),
  };
}

/** Records what was found and where reading stopped, together. */
function record(pass: Pass, found: Found, keep: (db: Database) => void): void {
  const { reader } = pass;
  const fresh: Recorded[] = [];
  reader.store.transaction(db => {
    for (const { thread, open, outcome } of found.open) setThreadOpen(db, thread, open, outcome);
    for (const { event, by, ticket } of found.events) {
      if (ticket !== undefined) {
        // A ticket is triggered once, also one that has ended.
        if (!recordTicketIn(db, event.ticket).created) continue;
        // The ticket's own issue is the factory's from its trigger.
        recordThreadIn(db, ticket.thread, event.ticket, ticket.kind, event.happenedAt);
      }
      if (findThreadIn(db, { tracker: event.tracker, key: event.thread }) === undefined && ticket === undefined) continue;
      if (recordEventIn(db, event)) fresh.push({ repo: reader.repo, thread: Number(event.thread), kind: event.kind, key: event.key, by, ticket: event.ticket });
    }
    keep(db);
  });
  for (const one of fresh) {
    pass.recorded.push(one);
    pass.vouch.set(one.key, { by: one.by });
  }
}

async function readEvents(pass: Pass): Promise<void> {
  const { reader } = pass;
  const { repo, gitHub, store, who, labels } = reader;
  if (!due(pass, 'events')) return;
  const feed = feedOf(store, repo, 'events');
  const position = Number(feed?.position ?? 0);
  const answer = await listed(pass, 'events', () =>
    gitHub.list(`/issues/events?per_page=${PAGE}`, {
      etag: feed?.etag, pages: MAX_PAGES,
      // GitHub does not document the order. Reading stops early only at a page that is newest first and reaches what
      // was read before; in any other order, every page is read up to the limit.
      enough: page => feed !== undefined && newestFirst(page) && page.some(item => idOf(item) <= position),
    })
  );
  if (!answer.modified) return;
  const items = answer.items.map(item => issueEventOf(item));
  const highest = Math.max(position, ...items.map(({ id }) => id));
  const missed = feed === undefined ? pullsBefore(reader) : [];
  if (feed === undefined && missed.length === 0) {
    // The first pass over a repo: nothing from before.
    store.transaction(db => keepFeedIn(db, repo, 'events', { position: String(highest), etag: newestFirst(answer.items) ? answer.etag : undefined }));
    return;
  }
  const seen = new Set<number>();
  const ofMissed = (event: IssueEventItem) => missed.some(({ key, since }) => key === String(event.number) && event.at > since);
  const fresh = items.filter(event => event.id > position && (feed !== undefined || ofMissed(event)) && !seen.has(event.id) && (seen.add(event.id), true)).sort((a, b) => a.id - b.id);
  const reachesMissed = missed.length > 0 && missed.every(({ since }) => items.some(({ at }) => at <= since));
  if (answer.more && fresh.length > 0 && !reachesMissed) {
    const times = fresh.map(({ at }) => at).sort();
    const reached = items.some(({ id }) => id <= position);
    // Newest first, what is missing is older than what was read. In another order it may be anywhere.
    const when = reached ? '' : newestFirst(answer.items) ? ` from before ${times[0]}` : ` from about ${times[0]} on`;
    if (!reached || !newestFirst(answer.items)) {
      sayOnce(pass, `${repo} gap ${fresh[0]!.id}`, `${repo}: more happened than one pass reads. Events${when} may be missing: check the tickets of that time by hand.`);
    }
  }
  const found: Found = { events: [], open: [] };
  /** Issues and pull requests that may have been triggered, with what the repo's list says of them. */
  const looks = new Map<number, { issueId: number; isPull: boolean }>();
  for (const event of fresh) {
    const ref = { tracker: repo, key: String(event.number) };
    const thread = findThread(store, ref);
    if (thread === undefined) {
      if (!wantsTriggerLook(event, who, labels)) continue;
      // The pull request with a fix is of the factory's: no ticket is made for it. docs/pull-requests.md.
      const fixed = event.isPull ? ticketOfFix(store, ref) : undefined;
      if (fixed !== undefined) {
        sayOnce(pass, `${repo} fix ${event.number}`, `${repo} #${event.number}: a pull request of the factory's, with its fix for #${fixed.key}. A trigger on it starts nothing.`);
        continue;
      }
      if (reader.superproject === undefined) looks.set(event.number, { issueId: event.issueId, isPull: event.isPull });
      // By the label alone: whoever can start work and sets it means the factory.
      else if (event.event === 'labeled' && canStart(who, event.actor)) {
        sayOnce(pass, `${repo} submodule ${event.number}`, `${repo} #${event.number}: the trigger label starts nothing, because this repo is a submodule. Tickets for it belong in ${reader.superproject}`);
      }
      continue;
    }
    if (event.event === 'reopened') found.open.push({ thread: ref, open: true });
    if (wantsTriggerLook(event, who, labels) && event.event === 'labeled') {
      const why = thread.ticket.stage === 'ended' ? 'its ticket has ended' : 'it is a ticket already';
      sayOnce(pass, `${repo} relabel ${event.id}`, `${repo} #${event.number}: the trigger label starts nothing, because ${why}`);
    }
    const decision = threadEventOf(event, thread.kind, who, labels);
    tell(pass, decision, `${repo} event ${event.id}`);
    if (decision.result !== 'event') continue;
    if (decision.kind === 'merged' || decision.kind === 'closed' || decision.kind === 'ticket-closed') found.open.push({ thread: ref, open: false, ...(decision.kind !== 'ticket-closed' && { outcome: decision.kind }) });
    const commit = decision.kind === 'approval' ? await headOfPull(pass, event.number) : undefined;
    found.events.push({ event: toEvent(pass, decision, thread.ticket, commit), by: decision.actor, ticket: undefined });
  }
  for (const [number, { issueId, isPull }] of looks) {
    reader.checkStop?.();
    // A pull request is read as one, in the place of its issue: the same call gives the head commit, which its trigger
    // records (design decision 2 of developer-spec).
    const issue = isPull ? await pullAsIssue(pass, number, issueId) : issueOf(await gitHub.issue(number));
    const own = await listed(pass, `issue ${number}`, () => gitHub.list(`/issues/${number}/events?per_page=${PAGE}`, { pages: MAX_PAGES }));
    const decision = triggerOf(issue, own.modified ? own.items.map(item => issueEventOf(item, issue)) : [], who, labels);
    tell(pass, decision, `${repo} trigger ${issue.id} ${decision.result === 'ignored' ? decision.why : ''}`);
    if (decision.result !== 'event') continue;
    const ticket = { tracker: repo, key: String(number) };
    const commit = issue.isPull ? pass.heads.get(number) : undefined;
    found.events.push({ event: toEvent(pass, decision, ticket, commit), by: decision.actor, ticket: { thread: ticket, kind: issue.isPull ? 'pull-request' : 'issue' } });
  }
  // The tag says whether the first page changed. In another order than newest first, that page is the oldest.
  const etag = newestFirst(answer.items) ? answer.etag : undefined;
  record(pass, found, db => keepFeedIn(db, repo, 'events', { position: String(highest), etag }));
}

/**
 * The pull requests that tickets have in a submodule's repo before it is read for the first time, as when its token was
 * added while a watcher ran: what happened there since is not lost. Also one that this first pass saw end, for its
 * comments. In any other repo a ticket starts with the poller.
 */
function pullsBefore({ store, repo, superproject }: RepoReader): { key: string; since: string }[] {
  if (superproject === undefined) return [];
  const threads = openTickets(store).flatMap(ticket => threadsOf(store, ticket)).filter(({ tracker, kind }) => tracker === repo && kind === 'pull-request');
  return threads.map(thread => ({ key: thread.key, since: threadSince(store, thread) }));
}

const idOf = (item: unknown): number => Number((item as { id?: unknown }).id);

/** Whether the ids go down, as GitHub lists the repo's events today. */
function newestFirst(items: readonly unknown[]): boolean {
  return items.every((item, index) => index === 0 || idOf(items[index - 1]) > idOf(item));
}

async function readComments(pass: Pass): Promise<void> {
  const { reader } = pass;
  const { repo, gitHub, store, now = Date.now } = reader;
  if (!due(pass, 'comments')) return;
  const feed = feedOf(store, repo, 'comments');
  if (feed === undefined) {
    // The first pass over a repo: from now on, by GitHub's clock where it has said its time.
    const start = [new Date(pass.date ?? now()).toISOString().replace(/\.\d{3}Z$/, 'Z'), ...pullsBefore(reader).map(({ since }) => since)].sort()[0]!;
    store.transaction(db => keepFeedIn(db, repo, 'comments', { position: start }));
    return;
  }
  let { position, etag } = feed;
  for (let call = 0; call < MAX_PAGES; call++) {
    // A second back: GitHub's "after" may be strict, and comments of that second come again and are known by their key.
    const since = new Date(Date.parse(position) - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const answer = await listed(pass, 'comments', () => gitHub.list(`/issues/comments?since=${since}&sort=updated&direction=asc&per_page=${PAGE}`, { etag, pages: 1 }));
    if (!answer.modified) return;
    const comments = answer.items.map(item => commentOf(item));
    const found: Found = { events: [], open: [] };
    const held: { ticket: Ref; comment: CommentItem; edit: boolean }[] = [];
    for (const comment of comments) {
      const decision = await decideComment(pass, comment);
      if (decision === undefined) continue;
      tell(pass, decision.decision, `${repo} comment ${comment.id} ${comment.updatedAt}`, ` (comment ${comment.id})`);
      if (decision.decision.result === 'event') found.events.push({ event: decision.event!, by: decision.decision.actor, ticket: undefined });
      if (decision.decision.result === 'held') held.push({ ticket: decision.ticket, comment, edit: decision.decision.why.startsWith('an edit') });
    }
    const latest = comments.reduce((last, { updatedAt }) => (updatedAt > last ? updatedAt : last), position);
    // The tag is for the call with this position. Once the position moves, the next call is another one.
    const keptTag = latest === position ? answer.etag : undefined;
    record(pass, found, db => {
      // Another process may have read further meanwhile.
      const kept = feedIn(db, repo, 'comments');
      if (kept === undefined || kept.position <= latest) keepFeedIn(db, repo, 'comments', { position: latest, etag: keptTag });
    });
    for (const { ticket, comment, edit } of held) {
      const by = comment.author && { id: comment.author.id, login: comment.author.login };
      holdBack(reader, ticket, { what: edit ? 'edit' : 'comment', repo, thread: comment.number, id: comment.id, by, at: edit ? comment.updatedAt : comment.createdAt });
    }
    if (comments.length < PAGE || latest === position) return;
    [position, etag] = [latest, undefined];
  }
  sayOnce(pass, `${repo} comments ${position}`, `${repo}: more comments came than one pass reads. The rest are read in the next pass.`);
}

async function decideComment(pass: Pass, comment: CommentItem): Promise<{ decision: Decision; event?: NewEvent; ticket: Ref } | undefined> {
  const { repo, store, who } = pass.reader;
  const ref = { tracker: repo, key: String(comment.number) };
  const thread = findThread(store, ref);
  if (thread === undefined) return undefined;
  const own = isOwnComment(store, ref, { id: ownCommentId(comment.id), fingerprint: commentFingerprint(comment.body), author: comment.author?.id });
  const unsure = !own && mayBeOwn(comment, who, openAnnouncements(store, ref));
  const known = isKnownEvent(store, repo, `comment-${comment.id}`) || isKnownEvent(store, repo, `approval-comment-${comment.id}`);
  const decision = commentDecision(comment, { thread: thread.kind, own, unsure, known, since: threadSince(store, thread) }, who);
  if (decision.result !== 'event') return { decision, ticket: thread.ticket };
  const commit = decision.kind === 'approval' ? await headOfPull(pass, comment.number) : undefined;
  return { decision, event: toEvent(pass, decision, thread.ticket, commit), ticket: thread.ticket };
}

/** Whether this is the open spec pull request that the factory opened for the ticket, and not a developer's own spec. */
function isSpecPull(store: Store, { ticket, key }: Thread, repo: string): boolean {
  const spec = findSpec(store, ticket);
  return spec !== undefined && !spec.closed && !spec.byDeveloper && spec.thread === key && spec.repo.toLowerCase() === repo.toLowerCase();
}

async function readReviews(pass: Pass): Promise<void> {
  const { reader } = pass;
  const { repo, gitHub, store, who } = reader;
  for (const thread of openPullRequestsIn(store, repo)) {
    const number = Number(thread.key);
    const list = `reviews-${number}`;
    if (!due(pass, list)) continue;
    const feed = feedOf(store, repo, list);
    const answer = await listed(pass, list, () => gitHub.list(`/pulls/${number}/reviews?per_page=${PAGE}`, { etag: feed?.etag, pages: MAX_PAGES }));
    if (!answer.modified) continue;
    const position = Number(feed?.position ?? 0);
    const reviews = answer.items.map(item => reviewOf(item, number)).filter(({ id }) => id > position);
    const since = threadSince(store, thread);
    const ofSpec = isSpecPull(store, thread, repo);
    const found: Found = { events: [], open: [] };
    const held: { ticket: Ref; review: ReviewItem }[] = [];
    let highest = position;
    for (const review of reviews) {
      // A pending review can still be submitted: it is looked at again.
      if (review.submittedAt === undefined) continue;
      highest = Math.max(highest, review.id);
      // The review GitHub made of a reply of the factory's: known by its id once the step recorded it, and before that
      // ignored within the unsure window, as a comment is. Before the rights: it needs no call.
      const own = store.transaction(db => isOwnIn(db, repo, ownReviewId(review.id)));
      const unsure = !own && mayBeOwn({ author: review.author, createdAt: review.submittedAt }, who, openAnnouncements(store, { tracker: repo, key: thread.key }));
      const rights = !own && !unsure && reviewNeedsRights(review, who, since) ? await rightsOf(pass, review.author!) : undefined;
      const decision = reviewDecision(review, since, who, rights, { own, unsure, ofSpec });
      tell(pass, decision, `${repo} review ${review.id}`, ` (review ${review.id})`);
      if (decision.result === 'event' && decision.kind === 'approval' && review.body.trim() !== '') {
        sayOnce(pass, `${repo} review ${review.id} text`, `${repo} #${number}: the approving review ${review.id} has a text, which the build does not read. To change the spec, comment there or request changes.`);
      }
      if (decision.result === 'event') found.events.push({ event: toEvent(pass, decision, thread.ticket, decision.commit), by: decision.actor, ticket: undefined });
      // A review that does not count is held back in the record until the next one is taken, as a comment of others is.
      else if (decision.result === 'ignored' && !own && !unsure) held.push({ ticket: thread.ticket, review });
    }
    // A pending review keeps its id when it is submitted, so reading stays before the first one.
    const pending = reviews.filter(({ submittedAt }) => submittedAt === undefined).map(({ id }) => id);
    const stop = pending.length === 0 ? highest : Math.min(highest, Math.min(...pending) - 1);
    record(pass, found, db => keepFeedIn(db, repo, list, { position: String(stop), etag: pending.length === 0 ? answer.etag : undefined }));
    for (const { ticket, review } of held) {
      const by = review.author === null ? null : { id: review.author.id, login: review.author.login };
      holdBack(reader, ticket, { what: 'review', repo, thread: number, id: review.id, by, at: review.submittedAt! });
    }
  }
}

async function rightsOf(pass: Pass, author: Account): Promise<Rights | { failed: string }> {
  const known = pass.rights.get(author.id);
  if (known !== undefined) return known;
  pass.reader.checkStop?.();
  let rights: Rights | { failed: string };
  try {
    rights = await pass.reader.gitHub.rightsOf(author.login);
  } catch (error) {
    // A refusal is an answer: the review does not count. No answer at all fails the pass, and it is asked again.
    if (!(error instanceof GitHubError) || !error.refused || error.waitUntil !== undefined) throw error;
    rights = { failed: error.message };
  }
  pass.rights.set(author.id, rights);
  return rights;
}
