import type { Layout } from '../layout.ts';
import { isIn, readRecord, type ThreadRecord, type VouchedComment, type VouchedReview, type VouchedReviewComment } from '../poller/thread.ts';
import { openCodePulls } from '../close/pulls.ts';
import { SPEC_FIX_WORKFLOW } from '../spec/input.ts';
import { findSpec } from '../spec/records.ts';
import { eventsOf, type RecordedEvent } from '../state/events.ts';
import type { RunRecord } from '../state/runs.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { worktreesOf } from '../state/worktrees.ts';
import { BOT_COMMENT_CHARACTERS, INPUT_CHARACTERS } from '../triage/input.ts';
import { prepareWork, writeInputFile } from '../work/input.ts';

// What the agent of a fix run reads besides the ticket: docs/workflows.md. Everything comes from the vouched record,
// and the factory never reads it back: the step `reply` takes the ids it may answer from the record.

export const REVIEW_FILE = 'review.json';

type Mark = VouchedComment['from'];

export interface ReviewInput {
  /** The ticket's pull request, the latest the factory recorded. Left out for a ticket with several repos. */
  pullRequest?: number | null;
  /** For a ticket with several repos: its open pull requests, the oldest first. Each item below then names its `repo` too. */
  pullRequests?: { repo: string; number: number }[];
  /** What the run was started for and done with: `review-<id>` or `comment-<id>`, with several repos as `review-<id> in <repo>`. */
  started: string[];
  reviews: { repo?: string | undefined; id: number; thread: number; author: string | null; mark: Mark; state: string; commit?: string | undefined; at: string; text: string; note?: string | undefined }[];
  reviewComments: {
    repo?: string | undefined; id: number; thread: number; review: number; inReplyTo: number | null; path: string; line: number | null; author: string | null; mark: Mark; at: string; text: string; note?: string | undefined;
  }[];
  /** Those on a Jira issue have ids as text, and the ticket's key as `thread`. */
  comments: { repo?: string | undefined; id: number | string; thread: number | string; author: string | null; mark: Mark; at: string; text: string; note?: string | undefined }[];
  /** How many comments, reviews, review comments or edits are held back, because nobody who can start work vouched for them. */
  heldBack: number;
  /** What was cut or left out. */
  notes: string[];
}

/** A bot's text cut as for triage, with a note. */
function cut<T extends { mark: Mark; text: string }>(item: T): T & { note?: string } {
  if (item.mark !== 'bot' || item.text.length <= BOT_COMMENT_CHARACTERS) return item;
  return { ...item, text: item.text.slice(0, BOT_COMMENT_CHARACTERS), note: `Cut at ${BOT_COMMENT_CHARACTERS} of its ${item.text.length} characters.` };
}

const reviewOf = (review: VouchedReview): ReviewInput['reviews'][number] =>
  cut({ id: review.id, thread: review.thread, author: review.by?.login ?? null, mark: review.from, state: review.state, ...(review.commit !== undefined && { commit: review.commit }), at: review.submittedAt, text: review.text });

const reviewCommentOf = (comment: VouchedReviewComment): ReviewInput['reviewComments'][number] =>
  cut({
    id: comment.id, thread: comment.thread, review: comment.review, inReplyTo: comment.inReplyTo, path: comment.path, line: comment.line, author: comment.by?.login ?? null,
    mark: comment.from, at: comment.createdAt, text: comment.text,
  });

const commentOf = (comment: VouchedComment): ReviewInput['comments'][number] =>
  cut({ id: comment.id, thread: comment.thread, author: comment.by?.login ?? null, mark: comment.from, at: comment.createdAt, text: comment.text });

/** What a run was started for: the id of a review or comment, and where it is. Each repo numbers its own pull requests. */
export interface Started {
  id: string;
  repo: string;
}

/**
 * The input of a fix run from the ticket's vouched record. `started` names the events the run was started for and done
 * with. Over the cap, the oldest items are left out first, never one that started the run, nor a review comment of a
 * review that did.
 */
export function reviewInput(record: ThreadRecord, pullRequest: number | null, started: readonly string[]): ReviewInput {
  const startedSet = new Set(started);
  // Only those of the open pull request: they are the ones a reply can answer. A closed one's stay in the record.
  const input: ReviewInput = {
    pullRequest, started: [...started], reviews: (record.reviews ?? []).filter(({ thread }) => thread === pullRequest).map(reviewOf),
    reviewComments: (record.reviewComments ?? []).filter(({ thread }) => thread === pullRequest).map(reviewCommentOf), comments: record.comments.map(commentOf),
    heldBack: record.heldBack.length, notes: [],
  };
  return cutToFit(input, id => startedSet.has(id));
}

/** The same for a ticket with several repos, with the items of all its open pull requests `pulls`, each with its repo. */
export function reviewInputOfSeveral(record: ThreadRecord, pulls: readonly Ref[], started: readonly Started[]): ReviewInput {
  // A comment on a Jira issue names no repo, and its event is of the ticket's site.
  const nameOf = (id: string, repo = record.ticket.tracker) => `${id} in ${repo.toLowerCase()}`;
  const startedSet = new Set(started.map(({ id, repo }) => nameOf(id, repo)));
  const isOpen = (item: { repo?: string | undefined; thread: number | string }) => pulls.some(pull => isIn(item, pull));
  const placed = <T extends { repo?: string | undefined }, R>(items: readonly T[] = [], as: (item: T) => R) => items.map(item => ({ ...(item.repo !== undefined && { repo: item.repo }), ...as(item) }));
  const input: ReviewInput = {
    pullRequests: pulls.map(({ tracker, key }) => ({ repo: tracker, number: Number(key) })), started: started.map(({ id, repo }) => `${id} in ${repo}`),
    reviews: placed(record.reviews?.filter(isOpen), reviewOf), reviewComments: placed(record.reviewComments?.filter(isOpen), reviewCommentOf), comments: placed(record.comments, commentOf),
    heldBack: record.heldBack.length, notes: [],
  };
  return cutToFit(input, (id, repo) => startedSet.has(nameOf(id, repo)));
}

function cutToFit(input: ReviewInput, isStarted: (id: string, repo: string | undefined) => boolean): ReviewInput {
  const startedReviews = input.reviews.filter(({ id, repo }) => isStarted(`review-${id}`, repo));
  const isOfStarted = ({ review, repo }: ReviewInput['reviewComments'][number]) => startedReviews.some(started => started.id === review && started.repo === repo);
  const fits = () => JSON.stringify(input).length <= INPUT_CHARACTERS;
  if (fits()) return input;
  // Every item that may go, oldest first.
  type Item = { at: string; drop: () => void };
  const items: Item[] = [
    ...input.reviews.filter(review => !startedReviews.includes(review)).map(review => ({ at: review.at, drop: () => void (input.reviews = input.reviews.filter(other => other !== review)) })),
    ...input.reviewComments.filter(comment => !isOfStarted(comment)).map(comment => ({ at: comment.at, drop: () => void (input.reviewComments = input.reviewComments.filter(other => other !== comment)) })),
    ...input.comments.filter(({ id, repo }) => !isStarted(`comment-${id}`, repo)).map(comment => ({ at: comment.at, drop: () => void (input.comments = input.comments.filter(other => other !== comment)) })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // The note is counted in the size too.
  const note = (left: number) => `The ${left} oldest reviews, review comments and comments were left out, to keep the input under ${INPUT_CHARACTERS} characters. None that started the run was.`;
  input.notes.push(note(items.length));
  let left = 0;
  for (const item of items) {
    if (fits()) break;
    item.drop();
    left++;
  }
  input.notes[0] = note(left);
  if (left === 0) input.notes = [];
  if (!fits()) input.notes.push(`What started the run is larger than ${INPUT_CHARACTERS} characters, and was kept whole.`);
  return input;
}

/**
 * Writes the input of a fix run: `ticket.json` and `continued.json` as for any run for work, and `review.json`. Throws
 * when the ticket has no vouched record. Nothing may run in the ticket's sandbox meanwhile.
 */
export function prepareReviewFix(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref, folder: string, workflow: string, started: readonly Started[], { continuing = false } = {}): void {
  prepareWork(options, ticket, folder, workflow, { continuing });
  const record = readRecord(options, ticket)!;
  const spec = findSpec(options.store, ticket);
  const write = (input: ReviewInput) => writeInputFile(folder, REVIEW_FILE, `${JSON.stringify(input, null, 2)}\n`);
  // A spec is in one repo, also when its ticket has several.
  if (workflow !== SPEC_FIX_WORKFLOW && worktreesOf(options.store, ticket).length > 1) return write(reviewInputOfSeveral(record, openCodePulls(options.store, ticket, spec), started));
  const pull = threadsOf(options.store, ticket).filter(({ kind }) => kind === 'pull-request').at(-1);
  write(reviewInput(record, pull === undefined ? null : Number(pull.key), started.map(({ id }) => id)));
}

/**
 * What a fix run was started for: its event, and the reviews and comments it covered then, which are those done after the
 * event of the fix run before it. The store does not link covered events to their run.
 */
export function coveredBy(store: Store, ticket: Ref, run: Pick<RunRecord, 'event' | 'workflow'>): RecordedEvent[] {
  const { event } = run;
  if (event === null) return [];
  const earlier = store.transaction(db =>
    db
      .query<{ event: number | null }, [string, string, string, number]>(
        'SELECT max(event_id) AS event FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) AND workflow = ? AND event_id < ?'
      )
      .get(ticket.tracker, ticket.key, run.workflow, event)?.event ?? 0
  );
  return eventsOf(store, ticket).filter(
    ({ id, kind, state }) => id === event || (id > earlier && id < event && state === 'done' && (kind === 'review' || kind === 'comment'))
  );
}
