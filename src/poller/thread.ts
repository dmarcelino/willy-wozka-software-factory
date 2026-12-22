import { isTerminalTicket } from '../spec/developer.ts';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentFingerprint, type GitHub } from '../github/api.ts';
import type { Layout } from '../layout.ts';
import { isOwnComment, isOwnIn, openAnnouncements } from '../state/comments.ts';
import { isKnownEvent } from '../state/events.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { type Ref, ticketId } from '../state/tickets.ts';
import { commentOf, type IssueEventItem, issueEventOf, issueOf, reviewCommentOf, reviewOf } from './items.ts';
import { canStart, mayBeOwn, ownCommentId, ownReviewCommentId, ownReviewId, type Who } from './rules.ts';

// The thread of a ticket as someone who can start work vouched for it: docs/poller.md. A file per ticket in the
// factory's folder, outside every worktree and sandbox. Agents are to read this, and not GitHub (piece 14).

export const RECORD_FILE = 'thread.json';

export interface Person {
  id: number;
  /** Unknown when the record is taken again after a restart. */
  login?: string | undefined;
}

export interface VouchedComment {
  /** The issue or pull request. */
  thread: number;
  id: number;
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
  thread: number;
  id?: number | undefined;
  by?: Person | null | undefined;
  at: string;
}

export interface ThreadRecord {
  version: 1;
  ticket: Ref;
  /** When the factory took it, on this machine. */
  takenAt: string;
  /**
   * The action it was taken for: of someone who can start work, or a review that counts, by a colleague with write
   * access who cannot start work.
   */
  action: { key: string; kind: Vouch['kind']; by: Person | null; at: string };
  /**
   * GitHub's time of the latest action of someone who can start work. Comments of others after it are held back. A
   * colleague's review does not move it. Missing in a record of a version before the review loop: then the action's time.
   */
  vouchedAt?: string | undefined;
  title: string;
  text: string;
  /** Says when the title and text may not be what was vouched for. */
  textNote?: string | undefined;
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
}

export interface RecordedLabel {
  name: string;
  /** Whether someone who can start work added it last. False when GitHub does not tell who did. */
  byStarter: boolean;
}

export interface Vouch {
  key: string;
  kind: 'triggered' | 'comment' | 'review';
  by: Person | null;
  /** GitHub's time of the action. */
  at: string;
}

export interface RecordOptions {
  gitHub: GitHub;
  store: Store;
  layout: Pick<Layout, 'tickets'>;
  repo: string;
  who: Who;
  /** Asked before each call to GitHub. Throws when the watcher is stopped. */
  checkStop?: (() => void) | undefined;
}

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
  if (record.version !== 1) throw new Error(`${path} was written by another version of the factory`);
  return record;
}

const person = (account: Person | null | undefined): Person | null => (account ? { id: account.id, ...(account.login !== undefined && { login: account.login }) } : null);

/**
 * Reads the ticket's issue and the comments of each of its threads, and writes the record for this action. Comments
 * of others after the action, and edits of others after it, are held back. A changed text is taken only when GitHub
 * shows no change to the issue after the action.
 */
export async function takeRecord(options: RecordOptions, ticket: Ref, action: Vouch): Promise<ThreadRecord> {
  const { gitHub, store, repo, who, checkStop = () => {} } = options;
  const previous = readRecord(options, ticket);
  // A colleague's review vouches for itself only: the cut-off for the text of others stays where it was.
  const vouchedAt = action.kind !== 'review' || canStart(who, action.by) ? action.at : (previous?.vouchedAt ?? previous?.action.at ?? action.at);
  checkStop();
  // A spec from the terminal has no issue: its record holds only the threads the factory opened, and no title or text.
  const terminal = isTerminalTicket(ticket);
  const issue = terminal ? undefined : issueOf(await gitHub.issue(Number(ticket.key)));
  checkStop();
  const events = issue === undefined ? undefined : await gitHub.list(`/issues/${issue.number}/events?per_page=100`, { pages: LABEL_PAGES });
  const labels = issue === undefined ? [] : labelsOf(issue.labels, events!.modified ? events!.items.map(item => issueEventOf(item, issue)) : [], who);
  const comments: VouchedComment[] = [];
  const heldBack: HeldBack[] = [];
  const earlier = new Map((previous?.comments ?? []).map(comment => [`${comment.thread}#${comment.id}`, comment]));
  const numbers = new Set([...(terminal ? [] : [Number(ticket.key)]), ...threadsOf(store, ticket).filter(({ tracker }) => tracker.toLowerCase() === repo.toLowerCase()).map(({ key }) => Number(key))]);
  for (const number of numbers) {
    checkStop();
    const listed = await gitHub.list(`/issues/${number}/comments?per_page=100`);
    if (!listed.modified) continue;
    const place = { tracker: repo, key: String(number) };
    for (const comment of listed.items.map(item => commentOf(item, number))) {
      const by = comment.author;
      const shown = { thread: number, id: comment.id, by: person(by), createdAt: comment.createdAt, updatedAt: comment.updatedAt, text: comment.body };
      const own = isOwnComment(store, place, { id: ownCommentId(comment.id), fingerprint: commentFingerprint(comment.body) });
      // As the poller decided: a comment it made an event of is the developer's, whatever was announced later.
      const decided = isKnownEvent(store, repo, ownCommentId(comment.id)) || isKnownEvent(store, repo, `approval-${ownCommentId(comment.id)}`);
      // Read again for each comment: recognising one uses up its announcement.
      const unsure = !decided && mayBeOwn(comment, who, openAnnouncements(store, place));
      const from = own ? 'factory' : by?.bot ? 'bot' : unsure ? 'unsure' : 'person';
      if (from !== 'person') {
        comments.push({ ...shown, from });
        continue;
      }
      if (canStart(who, by)) {
        comments.push({ ...shown, from: 'person' });
      } else if (comment.createdAt > vouchedAt) {
        heldBack.push({ what: 'comment', thread: number, id: comment.id, by: person(by), at: comment.createdAt });
      } else if (comment.updatedAt > vouchedAt) {
        const before = earlier.get(`${number}#${comment.id}`);
        if (before !== undefined) comments.push({ ...before, from: 'person' });
        heldBack.push({ what: 'edit', thread: number, id: comment.id, by: person(by), at: comment.updatedAt });
      } else {
        comments.push({ ...shown, from: 'person' });
      }
    }
    if (listed.more) heldBack.push({ what: 'comment', thread: number, at: vouchedAt });
  }
  const { reviews, reviewComments } = await reviewsOf(options, ticket, heldBack);

  let { title, body: text } = issue ?? { title: '', body: '' };
  let textNote: string | undefined;
  if (issue === undefined) {
    textNote = 'A spec from the terminal has no issue: there is no title or text, and the spec is the whole request.';
  } else if (previous === undefined) {
    textNote = 'The title and text are as read after the action. A change made between the action and the reading cannot be seen.';
  } else if ((previous.title !== title || previous.text !== text) && issue.updatedAt > vouchedAt) {
    heldBack.push({ what: 'text', thread: issue.number, at: issue.updatedAt });
    ({ title, text } = previous);
  }
  const record: ThreadRecord = {
    version: 1, ticket: { tracker: ticket.tracker, key: ticket.key }, takenAt: new Date().toISOString(),
    action: { key: action.key, kind: action.kind, by: person(action.by), at: action.at }, vouchedAt,
    title, text, ...(textNote !== undefined && { textNote }), comments, heldBack, labels, pullRequest: issue?.isPull ?? false, reviews, reviewComments,
  };
  writeRecord(recordPath(options, ticket), record);
  return record;
}

/**
 * The submitted reviews of each pull request of the ticket, with their comments. A review is vouched when the poller
 * recorded an event for it, which it does for one that counts, or its author can start work; its comments with it. The
 * factory's own reviews, those of bots, and those the poller ignored as possibly the factory's are kept, marked. Any
 * other is held back with its comments, by id, author and time. A pending review is left out.
 */
async function reviewsOf(options: RecordOptions, ticket: Ref, heldBack: HeldBack[]): Promise<{ reviews: VouchedReview[]; reviewComments: VouchedReviewComment[] }> {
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
      const decided = isKnownEvent(store, repo, ownReviewId(review.id));
      const unsure = !own && !decided && mayBeOwn({ author: by, createdAt: review.submittedAt }, who, openAnnouncements(store, place));
      const from = own ? 'factory' : by?.bot ? 'bot' : unsure ? 'unsure' : 'person';
      if (from === 'person' && !decided && !canStart(who, by)) {
        marks.set(review.id, 'held');
        heldBack.push({ what: 'review', thread: number, id: review.id, by: person(by), at: review.submittedAt });
        continue;
      }
      marks.set(review.id, from);
      reviews.push({ thread: number, id: review.id, by: person(by), from, state: review.state, ...(review.commit !== undefined && { commit: review.commit }), submittedAt: review.submittedAt, text: review.body });
    }
    for (const comment of listedComments.modified ? listedComments.items.map(item => reviewCommentOf(item, number)) : []) {
      const mark = comment.review === null ? undefined : marks.get(comment.review);
      // Of a pending review, of one that was not read, or of none: nothing vouches for it.
      if (mark === undefined) continue;
      if (mark === 'held') {
        heldBack.push({ what: 'review-comment', thread: number, id: comment.id, by: person(comment.author), at: comment.createdAt });
        continue;
      }
      const own = mark === 'factory' || store.transaction(db => isOwnIn(db, repo, ownReviewCommentId(comment.id)));
      reviewComments.push({
        thread: number, id: comment.id, review: comment.review!, inReplyTo: comment.inReplyTo, path: comment.path, line: comment.line, by: person(comment.author),
        from: own ? 'factory' : mark, createdAt: comment.createdAt, updatedAt: comment.updatedAt, text: comment.body,
      });
    }
    if ((listedReviews.modified && listedReviews.more) || (listedComments.modified && listedComments.more)) heldBack.push({ what: 'review', thread: number, at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') });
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
  if (record.heldBack.some(({ what, thread, id, at }) => what === item.what && thread === item.thread && id === item.id && at === item.at)) return;
  record.heldBack.push(item);
  writeRecord(recordPath(options, ticket), record);
}

/** Writes the whole file beside the old one first: killed while writing, the old one is still there and whole. */
function writeRecord(path: string, record: ThreadRecord): void {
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
