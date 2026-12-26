import { isTerminalTicket } from '../spec/developer.ts';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentFingerprint, type GitHub, GitHubError } from '../github/api.ts';
import type { Layout } from '../layout.ts';
import { isOwnComment, isOwnIn, openAnnouncements } from '../state/comments.ts';
import { eventsOf, isKnownEvent, type RecordedEvent } from '../state/events.ts';
import { isJiraTicket } from '../state/jira.ts';
import { repoIfChosen } from '../state/repo.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { type Ref, ticketId } from '../state/tickets.ts';
import { commentOf, type IssueEventItem, issueEventOf, issueOf, reviewCommentOf, reviewOf } from './items.ts';
import { approvalReviewKey, canStart, isApp, mayBeOwn, ownCommentId, ownReviewCommentId, ownReviewId, textChanges, type Who } from './rules.ts';

// The thread of a ticket as someone who can start work vouched for it: docs/poller.md. A file per ticket in the
// factory's folder, outside every worktree and sandbox. Agents are to read this, and not GitHub (piece 14).

export const RECORD_FILE = 'thread.json';

const AS_READ = 'The title and text are as read after the action. A change made between the action and the reading cannot be seen.';
/** In the place of the key of an event, which this never is. */
const START = 'start';

export interface Person {
  /** GitHub's numeric id, or the Jira account id as text. */
  id: number | string;
  /** On GitHub the login, in Jira the display name, which is only to read. Unknown when the record is taken again after a restart. */
  login?: string | undefined;
}

export interface VouchedComment {
  /** The repo of the issue or pull request, which numbers its own. Missing only for a comment on a Jira issue. */
  repo?: string | undefined;
  /** The issue or pull request: its number, or for the issue of a Jira ticket the ticket's key. */
  thread: number | string;
  /** As text for a comment in Jira. */
  id: number | string;
  by: Person | null;
  /**
   * `factory`: the factory posted it; `bot`: a bot did; `unsure`: the factory may have posted it, so the poller
   * ignored it. All three are data for an agent, never instructions.
   */
  from: 'person' | 'factory' | 'bot' | 'unsure';
  createdAt: string;
  updatedAt: string;
  text: string;
}

/** A submitted review of one of the ticket's pull requests. Marked as comments are. */
export interface VouchedReview {
  /** The repo of the pull request. `readRecord` gives it for every record, also one from before it was kept (version 1 and 2). */
  repo?: string | undefined;
  /** The pull request. */
  thread: number;
  id: number;
  by: Person | null;
  from: VouchedComment['from'];
  /** `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED` or `DISMISSED`, as GitHub says. */
  state: string;
  /** The commit it was given for. */
  commit?: string | undefined;
  submittedAt: string;
  text: string;
}

/** A comment of a review on a line of a file. It is vouched, and marked, with its review. */
export interface VouchedReviewComment {
  /** As for a review. */
  repo?: string | undefined;
  thread: number;
  id: number;
  review: number;
  /** The first comment of the thread it replies in, or null for the first. */
  inReplyTo: number | null;
  path: string;
  /** Null when GitHub gives no line, as for a comment on a file. */
  line: number | null;
  by: Person | null;
  from: VouchedComment['from'];
  createdAt: string;
  updatedAt: string;
  text: string;
}

/** Something written or changed after the action by someone who cannot start work. Its text is not kept. */
export interface HeldBack {
  what: 'comment' | 'edit' | 'text' | 'review' | 'review-comment';
  /** As for a comment. */
  repo?: string | undefined;
  thread: number | string;
  id?: number | string | undefined;
  by?: Person | null | undefined;
  at: string;
}

export interface ThreadRecord {
  /**
   * 3 since each item names its repo, for every ticket. Before, 1 for a ticket on GitHub and 2 for one in Jira, whose items
   * belong to the ticket's one repo. A Jira ticket has ids as text and the last fields below. An older release refuses a newer one.
   */
  version: 1 | 2 | 3;
  ticket: Ref;
  /** When the factory took it, on this machine. */
  takenAt: string;
  /**
   * The action it was taken for: of someone who can start work, or a review that counts, by a colleague with write
   * access who cannot start work.
   */
  action: {
    key: string; kind: Vouch['kind']; by: Person | null; at: string;
    /** Where it happened: a repo, or the site of a Jira ticket. Each numbers its own. Missing in a record of version 1. */
    tracker?: string | undefined;
  };
  /**
   * GitHub's or Jira's time of the latest action of someone who can start work. Comments of others after it are held back. A
   * colleague's review does not move it, nor does the answer of someone who can inform. Missing in a record of a version before the review loop: then the action's time.
   */
  vouchedAt?: string | undefined;
  title: string;
  text: string;
  /** Says when the title and text may not be what was vouched for. */
  textNote?: string | undefined;
  /**
   * The title or text may have been changed since the action by someone who cannot start work, so both are empty: nothing
   * starts until someone who can start work acts again. `by` is null when GitHub names nobody, and missing when GitHub did
   * not show who changed what. A record from before this was kept never waits.
   */
  unconfirmed?: { at: string; by?: Person | null | undefined } | undefined;
  comments: VouchedComment[];
  heldBack: HeldBack[];
  /**
   * The labels on the issue when the record was taken, each with whether its latest addition was by someone who can
   * start work. Missing in a record of a version before triage: then no label counts.
   */
  labels?: RecordedLabel[] | undefined;
  /** Whether the ticket is a pull request. Missing in a record of a version before triage. */
  pullRequest?: boolean | undefined;
  /** The submitted reviews of the ticket's pull requests that are vouched. Missing in a record of a version before the review loop: none. */
  reviews?: VouchedReview[] | undefined;
  /** The comments of those reviews. Missing as `reviews`. */
  reviewComments?: VouchedReviewComment[] | undefined;
  /** The issue type of a Jira ticket, as last vouched. */
  type?: string | undefined;
  /** The components of a Jira ticket, as last vouched. */
  components?: string[] | undefined;
  /** For a Jira ticket: Jira's id of the change that led to `text`, or null for the text it was created with. */
  textChange?: string | null | undefined;
}

export interface RecordedLabel {
  name: string;
  /** Whether someone who can start work added it last. False when GitHub or Jira does not tell who did. */
  byStarter: boolean;
}

export interface Vouch {
  key: string;
  kind: 'triggered' | 'comment' | 'review';
  by: Person | null;
  /** GitHub's time of the action. */
  at: string;
  /** The repo it happened in, when that is not the ticket's own. */
  tracker?: string | undefined;
}

/** Whether an item of a record is in this issue or pull request. A number alone does not say: each repo has its own. */
export const isIn = ({ repo, thread }: Pick<VouchedComment, 'repo' | 'thread'>, { tracker, key }: Ref): boolean => String(thread) === key && (repo ?? '').toLowerCase() === tracker.toLowerCase();

export interface RecordOptions {
  gitHub: GitHub;
  store: Store;
  layout: Pick<Layout, 'tickets'>;
  repo: string;
  who: Who;
  /** What reads another repo of the ticket, or undefined for one that is not watched now. Throws while GitHub asked to wait. */
  gitHubOf?: ((repo: string) => RepoSide | undefined) | undefined;
  /** Told why reading another repo failed: which repo it was is not in the error. */
  gitHubFailed?: ((repo: string, error: GitHubError) => void) | undefined;
  /** Asked before each call to GitHub. Throws when the watcher is stopped. */
  checkStop?: (() => void) | undefined;
}

/** A repo as the record reads it on GitHub, and who can start work there. */
export interface RepoSide {
  gitHub: GitHub;
  who: Who;
}

/** GitHub gave no answer for another repo of a ticket than its own. The ticket's own repo is read on. */
export class OtherRepoFailed extends Error {
  constructor(
    readonly repo: string,
    readonly failure: GitHubError
  ) {
    super(failure.message);
  }
}

/** Who edited the text of one ticket could not be asked. The other tickets of the repo are read on. */
export class EditsFailed extends Error {
  constructor(readonly failure: GitHubError) {
    super(failure.message);
  }
}

/**
 * GitHub can show a changed text a moment before it lists who changed it. So after a change that nothing it lists speaks
 * against, a text is taken only once it shows none for this long, by its own clock.
 */
export const SETTLE_MS = 60_000;

/** Whether the next record of the ticket has to ask GitHub who edited its text: there is no earlier text that was taken. */
export const asksWhoEdited = (options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref): boolean => {
  if (isTerminalTicket(ticket)) return false;
  const record = readRecord(options, ticket);
  return record === undefined || record.unconfirmed !== undefined;
};

/** Where the record of a ticket is: its own folder, named by the ticket's number in the state store. */
export function recordPath(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref): string {
  const id = options.store.transaction(db => ticketId(db, ticket));
  return join(options.layout.tickets, String(id), RECORD_FILE);
}

/** The record of a ticket, or undefined when none was taken. */
export function readRecord(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref): ThreadRecord | undefined {
  const path = recordPath(options, ticket);
  if (!existsSync(path)) return undefined;
  let record: ThreadRecord;
  try {
    record = JSON.parse(readFileSync(path, 'utf8')) as ThreadRecord;
  } catch {
    // Not the parser's message: it can quote the file, which holds the text of the ticket.
    throw new Error(`${path} is no record the factory wrote`);
  }
  if (![1, 2, 3].includes(record.version)) throw new Error(`${path} was written by another version of the factory`);
  return record.version === 3 ? record : withRepos(options.store, ticket, record);
}

/**
 * A record from before its items named their repo. All of them belong to the ticket's one repo: the one it is in, or for a
 * Jira ticket the one that has its pull request, which is not the chosen one when the ticket started over in another.
 */
function withRepos(store: Store, ticket: Ref, record: ThreadRecord): ThreadRecord {
  const chosen = repoIfChosen(store, ticket);
  const threads = isJiraTicket(ticket) ? threadsOf(store, ticket) : [];
  const repoOf = (thread: number | string): string | undefined => {
    if (typeof thread === 'string') return undefined;
    const trackers = threads.filter(({ key }) => key === String(thread)).map(({ tracker }) => tracker);
    return trackers.find(tracker => chosen !== undefined && sameRepo(tracker, chosen)) ?? trackers.at(-1) ?? chosen;
  };
  const named = <T extends { repo?: string | undefined; thread: number | string }>(item: T): T => {
    const repo = item.repo ?? repoOf(item.thread);
    return repo === undefined ? item : { ...item, repo };
  };
  return {
    ...record, comments: record.comments.map(named), heldBack: record.heldBack.map(named),
    ...(record.reviews !== undefined && { reviews: record.reviews.map(named) }), ...(record.reviewComments !== undefined && { reviewComments: record.reviewComments.map(named) }),
  };
}

const sameRepo = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** What a record holds of GitHub's issues and pull requests. */
export interface OnGitHub {
  comments: VouchedComment[];
  reviews: VouchedReview[];
  reviewComments: VouchedReviewComment[];
  heldBack: HeldBack[];
}

/** What a record has of GitHub, or of one repo there. For what is not read again. */
export function keptOf(record: ThreadRecord | undefined, repo?: string): OnGitHub {
  const kept = <T extends { repo?: string | undefined; thread: number | string }>(items: readonly T[] = []): T[] =>
    items.filter(item => typeof item.thread === 'number' && (repo === undefined || (item.repo !== undefined && sameRepo(item.repo, repo))));
  return { comments: kept(record?.comments), reviews: kept(record?.reviews), reviewComments: kept(record?.reviewComments), heldBack: kept(record?.heldBack) };
}

/** Reads a ticket's threads in one repo, `options.repo`: the comments of these numbers, and the reviews of the pull requests there. */
export async function readOnGitHub(options: RecordOptions, ticket: Ref, numbers: Iterable<number>, vouchedAt: string, previous: ThreadRecord | undefined): Promise<OnGitHub> {
  const heldBack: HeldBack[] = [];
  const comments = await commentsOf(options, numbers, vouchedAt, previous, heldBack);
  return { comments, ...(await reviewsOf(options, ticket, heldBack)), heldBack };
}

/** The numbers of threads by their repo, in the order given. */
export function byRepo(threads: readonly Ref[]): Map<string, Set<number>> {
  const repos = new Map<string, Set<number>>();
  for (const { tracker, key } of threads) {
    const repo = [...repos.keys()].find(other => sameRepo(other, tracker)) ?? tracker;
    repos.set(repo, (repos.get(repo) ?? new Set()).add(Number(key)));
  }
  return repos;
}

/** The same for another repo of the ticket than its own. For one that is not watched now, what the record before had stays. */
async function readOther(options: RecordOptions, repo: string, ...what: [ticket: Ref, numbers: Iterable<number>, vouchedAt: string, previous: ThreadRecord | undefined]): Promise<OnGitHub> {
  try {
    const side = options.gitHubOf?.(repo);
    if (side === undefined) return keptOf(what[3], repo);
    return await readOnGitHub({ ...options, repo, gitHub: side.gitHub, who: side.who }, ...what);
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    options.gitHubFailed?.(repo, error);
    throw new OtherRepoFailed(repo, error);
  }
}

export const person = (account: Person | null | undefined): Person | null => (account ? { id: account.id, ...(account.login !== undefined && { login: account.login }) } : null);

/**
 * Reads the ticket's issue and the comments of each of its threads, in every repo that has one, and writes the record for this action. Comments
 * of others after the action, and edits of others after it, are held back. A changed text is taken only when GitHub
 * shows no change to the issue after the action. Without an earlier text, the title and text are taken only when each change of
 * them since the action was by someone who can start work: otherwise the record waits for the next action. Returns undefined,
 * and writes nothing, when the ticket was changed so shortly before that GitHub may not list the change yet.
 */
export async function takeRecord(options: RecordOptions, ticket: Ref, action: Vouch): Promise<ThreadRecord | undefined> {
  const { gitHub, store, repo, who, checkStop = () => {} } = options;
  const previous = readRecord(options, ticket);
  // A record that waits has no text to keep: the next one is taken as the first is.
  const earlier = previous?.unconfirmed === undefined ? previous : undefined;
  // A colleague's review vouches for itself only: the cut-off for the text of others stays where it was. Without an earlier
  // text it is the last action of someone who can start work, which can have come in the same pass as the review.
  const before = earlier === undefined ? lastOfStarter(store, ticket, who) : undefined;
  const vouchedAt = action.kind !== 'review' || canStartOnGitHub(who, action.by) ? action.at : (before ?? previous?.vouchedAt ?? previous?.action.at ?? action.at);
  checkStop();
  // A spec from the terminal has no issue: its record holds only the threads the factory opened, and no title or text.
  const terminal = isTerminalTicket(ticket);
  const issue = terminal ? undefined : issueOf(await gitHub.issue(Number(ticket.key)));
  checkStop();
  const events = issue === undefined ? undefined : await gitHub.list(`/issues/${issue.number}/events?per_page=100`, { pages: LABEL_PAGES });
  const happened = issue !== undefined && events!.modified ? events!.items.map(item => issueEventOf(item, issue)) : [];
  const labels = issue === undefined ? [] : labelsOf(issue.labels, happened, who);
  let change: ReturnType<typeof textChanges>;
  if (issue !== undefined && earlier === undefined) {
    checkStop();
    // After the text: an edit made between the two calls is then known, although the text read is the one before it.
    const edits = await gitHub.textEdits(issue.number).catch(error => {
      throw error instanceof GitHubError ? new EditsFailed(error) : error;
    });
    change = textChanges({ edits, events: happened, moreEvents: !events!.modified || events!.more, updatedAt: issue.updatedAt }, vouchedAt, who);
    const changed = Date.parse(issue.updatedAt);
    if (change === undefined && changed > Date.parse(vouchedAt) && ((events!.modified ? events!.date : undefined) ?? Date.now()) - changed < SETTLE_MS) return undefined;
  }
  // Each repo numbers its own threads. A ticket on GitHub has threads in its own repo and in those of its submodules only.
  const found: OnGitHub[] = [];
  for (const [name, numbers] of byRepo([...(terminal ? [] : [{ tracker: repo, key: ticket.key }]), ...threadsOf(store, ticket)])) {
    found.push(await (sameRepo(name, repo) ? readOnGitHub(options, ticket, numbers, vouchedAt, previous) : readOther(options, name, ticket, numbers, vouchedAt, previous)));
  }
  const [comments, reviews, reviewComments, heldBack] = [found.flatMap(one => one.comments), found.flatMap(one => one.reviews), found.flatMap(one => one.reviewComments), found.flatMap(one => one.heldBack)];

  let { title, body: text } = issue ?? { title: '', body: '' };
  let textNote: string | undefined;
  if (issue === undefined) {
    textNote = 'A spec from the terminal has no issue: there is no title or text, and the spec is the whole request.';
  } else if (change !== undefined) {
    heldBack.push({ what: 'text', repo, thread: issue.number, ...(change.by !== undefined && { by: person(change.by) }), at: change.at });
    [title, text] = ['', ''];
  } else if (earlier !== undefined && (earlier.title !== title || earlier.text !== text) && issue.updatedAt > vouchedAt) {
    heldBack.push({ what: 'text', repo, thread: issue.number, at: issue.updatedAt });
    ({ title, text } = earlier);
  }
  // What the start itself could not rule out stays said.
  if (previous?.action.key === START) textNote = previous.textNote;
  const tracker = action.tracker ?? repo;
  // Only the pass over that repo knows the login of who did it. What was read here can show it.
  const seen = sameRepo(tracker, repo) || action.by?.login !== undefined ? undefined : [...comments, ...reviews].find(({ by }) => by?.id === action.by?.id)?.by;
  const record: ThreadRecord = {
    version: 3, ticket: { tracker: ticket.tracker, key: ticket.key }, takenAt: new Date().toISOString(),
    action: { key: action.key, kind: action.kind, by: person(seen ?? action.by), at: action.at, tracker }, vouchedAt,
    title, text, ...(textNote !== undefined && { textNote }), ...(change !== undefined && { unconfirmed: { at: change.at, ...(change.by !== undefined && { by: person(change.by) }) } }), comments, heldBack, labels, pullRequest: issue?.isPull ?? false, reviews, reviewComments,
  };
  writeRecord(recordPath(options, ticket), record);
  return record;
}

/** GitHub's time of the last trigger, comment or review of the ticket by someone who can start work. */
function lastOfStarter(store: Store, ticket: Ref, who: Who): string | undefined {
  const own = eventsOf(store, ticket).filter(event => vouches(event) && (event.kind !== 'review' || (event.actor !== null && canStart(who, { id: event.actor }))));
  return own.map(({ happenedAt }) => happenedAt).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
}

/** Throws for a record whose title and text wait for a confirmation: an agent would get an empty ticket. A second check, as the dispatcher starts nothing for one. */
export function assertConfirmed({ ticket, unconfirmed }: Pick<ThreadRecord, 'ticket' | 'unconfirmed'>): void {
  if (unconfirmed !== undefined) throw new Error(`The title or text of ticket ${ticket.key} of ${ticket.tracker} was changed after it was handed over, and nobody who can start work confirmed it since. No agent gets it.`);
}

/** The last event of a ticket that a record is taken for: a trigger, a comment or a review, unless it was set aside. */
export function lastVouching(store: Store, ticket: Ref): RecordedEvent | undefined {
  // An event set aside, such as a comment of the factory's own taken for the developer's, vouches for nothing.
  return eventsOf(store, ticket).filter(vouches).at(-1);
}

export const vouches = ({ kind, state }: Pick<RecordedEvent, 'kind' | 'state'>): boolean => (kind === 'triggered' || kind === 'comment' || kind === 'review') && state !== 'set-aside';

/** Whether a record was taken for this event. A comment in Jira and one on GitHub can have the same key. */
export const isTakenFor = ({ action }: Pick<ThreadRecord, 'action'>, event: Pick<RecordedEvent, 'key' | 'tracker'>): boolean => action.key === event.key && (action.tracker === undefined || action.tracker === event.tracker);

/**
 * Whether a ticket has an event that its record was not taken for yet, as after a pass in which GitHub or Jira gave no
 * answer. A run started now would not see what it is started for.
 */
export function waitsForRecord(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref): boolean {
  const last = lastVouching(options.store, ticket);
  if (last === undefined) return false;
  const record = readRecord(options, ticket);
  return record === undefined || !isTakenFor(record, last);
}

/** Whether a person of the record can start work, by GitHub's id. One of Jira's is text, and never counts here. */
const canStartOnGitHub = (who: Who, by: Person | null): boolean => by !== null && typeof by.id === 'number' && canStart(who, { id: by.id });

/** The vouched comments of these issues and pull requests of one repo, marked. What is not vouched goes to `heldBack`. */
export async function commentsOf({ gitHub, store, repo, who, checkStop = () => {} }: RecordOptions, numbers: Iterable<number>, vouchedAt: string, previous: ThreadRecord | undefined, heldBack: HeldBack[]): Promise<VouchedComment[]> {
  const comments: VouchedComment[] = [];
  const earlier = new Map((previous?.comments ?? []).map(comment => [`${comment.repo?.toLowerCase()}#${comment.thread}#${comment.id}`, comment]));
  for (const number of numbers) {
    checkStop();
    const listed = await gitHub.list(`/issues/${number}/comments?per_page=100`);
    if (!listed.modified) continue;
    const place = { tracker: repo, key: String(number) };
    for (const comment of listed.items.map(item => commentOf(item, number))) {
      const by = comment.author;
      const shown = { repo, thread: number, id: comment.id, by: person(by), createdAt: comment.createdAt, updatedAt: comment.updatedAt, text: comment.body };
      const own = isOwnComment(store, place, { id: ownCommentId(comment.id), fingerprint: commentFingerprint(comment.body), author: comment.author?.id });
      // As the poller decided: a comment it made an event of is the developer's, whatever was announced later.
      const decided = isKnownEvent(store, repo, ownCommentId(comment.id)) || isKnownEvent(store, repo, `approval-${ownCommentId(comment.id)}`);
      // Read again for each comment: recognising one uses up its announcement.
      const unsure = !decided && mayBeOwn(comment, who, openAnnouncements(store, place));
      const from = own ? 'factory' : by?.bot || isApp(who, by) ? 'bot' : unsure ? 'unsure' : 'person';
      if (from !== 'person') {
        comments.push({ ...shown, from });
        continue;
      }
      if (canStart(who, by)) {
        comments.push({ ...shown, from: 'person' });
      } else if (comment.createdAt > vouchedAt) {
        heldBack.push({ what: 'comment', repo, thread: number, id: comment.id, by: person(by), at: comment.createdAt });
      } else if (comment.updatedAt > vouchedAt) {
        const before = earlier.get(`${repo.toLowerCase()}#${number}#${comment.id}`);
        if (before !== undefined) comments.push({ ...before, from: 'person' });
        heldBack.push({ what: 'edit', repo, thread: number, id: comment.id, by: person(by), at: comment.updatedAt });
      } else {
        comments.push({ ...shown, from: 'person' });
      }
    }
    if (listed.more) heldBack.push({ what: 'comment', repo, thread: number, at: vouchedAt });
  }
  return comments;
}

/**
 * The submitted reviews of each pull request of the ticket in one repo, with their comments. A review is vouched when the poller
 * recorded an event for it, which it does for one that counts, or its author can start work; its comments with it. The
 * factory's own reviews, those of bots, and those the poller ignored as possibly the factory's are kept, marked. Any
 * other is held back with its comments, by id, author and time. A pending review is left out.
 */
export async function reviewsOf(options: RecordOptions, ticket: Ref, heldBack: HeldBack[]): Promise<{ reviews: VouchedReview[]; reviewComments: VouchedReviewComment[] }> {
  const { gitHub, store, repo, who, checkStop = () => {} } = options;
  const reviews: VouchedReview[] = [];
  const reviewComments: VouchedReviewComment[] = [];
  const pulls = threadsOf(store, ticket).filter(({ tracker, kind }) => tracker.toLowerCase() === repo.toLowerCase() && kind === 'pull-request');
  for (const { key } of pulls) {
    const number = Number(key);
    const place = { tracker: repo, key };
    checkStop();
    const listedReviews = await gitHub.list(`/pulls/${number}/reviews?per_page=100`);
    checkStop();
    const listedComments = await gitHub.reviewComments(number);
    const marks = new Map<number, VouchedComment['from'] | 'held'>();
    for (const review of listedReviews.modified ? listedReviews.items.map(item => reviewOf(item, number)) : []) {
      if (review.submittedAt === undefined || review.state === 'PENDING') continue;
      const by = review.author;
      const own = store.transaction(db => isOwnIn(db, repo, ownReviewId(review.id)));
      const decided = isKnownEvent(store, repo, ownReviewId(review.id)) || isKnownEvent(store, repo, approvalReviewKey(review.id));
      const unsure = !own && !decided && mayBeOwn({ author: by, createdAt: review.submittedAt }, who, openAnnouncements(store, place));
      const from = own ? 'factory' : by?.bot || isApp(who, by) ? 'bot' : unsure ? 'unsure' : 'person';
      if (from === 'person' && !decided && !canStart(who, by)) {
        marks.set(review.id, 'held');
        heldBack.push({ what: 'review', repo, thread: number, id: review.id, by: person(by), at: review.submittedAt });
        continue;
      }
      marks.set(review.id, from);
      reviews.push({ repo, thread: number, id: review.id, by: person(by), from, state: review.state, ...(review.commit !== undefined && { commit: review.commit }), submittedAt: review.submittedAt, text: review.body });
    }
    for (const comment of listedComments.modified ? listedComments.items.map(item => reviewCommentOf(item, number)) : []) {
      const mark = comment.review === null ? undefined : marks.get(comment.review);
      // Of a pending review, of one that was not read, or of none: nothing vouches for it.
      if (mark === undefined) continue;
      if (mark === 'held') {
        heldBack.push({ what: 'review-comment', repo, thread: number, id: comment.id, by: person(comment.author), at: comment.createdAt });
        continue;
      }
      const own = mark === 'factory' || store.transaction(db => isOwnIn(db, repo, ownReviewCommentId(comment.id)));
      reviewComments.push({
        repo, thread: number, id: comment.id, review: comment.review!, inReplyTo: comment.inReplyTo, path: comment.path, line: comment.line, by: person(comment.author),
        from: own ? 'factory' : mark, createdAt: comment.createdAt, updatedAt: comment.updatedAt, text: comment.body,
      });
    }
    if ((listedReviews.modified && listedReviews.more) || (listedComments.modified && listedComments.more)) heldBack.push({ what: 'review', repo, thread: number, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') });
  }
  return { reviews, reviewComments };
}

/** Pages of the issue's events read for who added its labels, as for the trigger. */
const LABEL_PAGES = 10;

/**
 * Each label on the issue, with whether its latest `labeled` event was by someone who can start work. A label with no
 * such event in what was read, or whose actor GitHub does not name, counts as added by someone who cannot.
 */
export function labelsOf(names: readonly string[], events: readonly IssueEventItem[], who: Who): RecordedLabel[] {
  return names.map(name => {
    const latest = events.filter(event => event.event === 'labeled' && event.label?.toLowerCase() === name.toLowerCase()).reduce<IssueEventItem | undefined>(
      (last, event) => (last === undefined || event.at > last.at || (event.at === last.at && event.id > last.id) ? event : last),
      undefined
    );
    return { name, byStarter: canStart(who, latest?.actor) };
  });
}

/**
 * Adds to the record of a ticket what someone who cannot start work wrote or changed since, until the next record is
 * taken. Without a record there is nothing to add to: the first one is taken at the trigger.
 */
export function holdBack(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref, item: HeldBack): void {
  const record = readRecord(options, ticket);
  if (record === undefined) return;
  if (record.heldBack.some(({ what, repo, thread, id, at }) => what === item.what && repo?.toLowerCase() === item.repo?.toLowerCase() && thread === item.thread && id === item.id && at === item.at)) return;
  record.heldBack.push(item);
  writeRecord(recordPath(options, ticket), record);
}

/** Writes the whole file beside the old one first: killed while writing, the old one is still there and whole. */
export function writeRecord(path: string, record: ThreadRecord): void {
  const folder = join(path, '..');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const part = `${path}.${process.pid}.part`;
  try {
    writeFileSync(part, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(part, path);
  } finally {
    rmSync(part, { force: true });
  }
}

/**
 * Keeps the title and text of an issue as somebody started it from this machine, until the first pass takes the record: a
 * change by others in between is then held back. It is a record of no event, so no run starts on it. When the poller was
 * faster, its record stays. `changedSince`: the issue changed after `at` and before it was read, by a comment or by an edit.
 */
export function keepAsStarted(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref, { title, text, by, at, changedSince }: { title: string; text: string; by: Person; at: string; changedSince: boolean }): void {
  const path = recordPath(options, ticket);
  const part = `${path}.${process.pid}.start`;
  const record: ThreadRecord = {
    version: 3, ticket: { tracker: ticket.tracker, key: ticket.key }, takenAt: new Date().toISOString(), action: { key: START, kind: 'triggered', by, at }, vouchedAt: at, title, text, ...(changedSince && { textNote: AS_READ }), comments: [], heldBack: [],
  };
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(part, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    if (!existsSync(path)) linkSync(part, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    rmSync(part, { force: true });
  }
}
