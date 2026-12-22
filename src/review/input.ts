import type { Layout } from '../layout.ts';
import { readRecord, type ThreadRecord, type VouchedComment, type VouchedReview, type VouchedReviewComment } from '../poller/thread.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import type { Ref } from '../state/tickets.ts';
import { BOT_COMMENT_CHARACTERS, INPUT_CHARACTERS } from '../triage/input.ts';
import { prepareWork, writeInputFile } from '../work/input.ts';

// What the agent of a fix run reads besides the ticket: docs/workflows.md. Everything comes from the vouched record,
// and the factory never reads it back: the step `reply` takes the ids it may answer from the record.

export const REVIEW_FILE = 'review.json';

type Mark = VouchedComment['from'];

export interface ReviewInput {
  /** The ticket's pull request, the latest the factory recorded. */
  pullRequest: number | null;
  /** What the run was started for and done with: `review-<id>` or `comment-<id>`. */
  started: string[];
  reviews: { id: number; thread: number; author: string | null; mark: Mark; state: string; commit?: string | undefined; at: string; text: string; note?: string | undefined }[];
  reviewComments: {
    id: number; thread: number; review: number; inReplyTo: number | null; path: string; line: number | null; author: string | null; mark: Mark; at: string; text: string; note?: string | undefined;
  }[];
  /** Those on a Jira issue have ids as text, and the ticket's key as `thread`. */
  comments: { id: number | string; thread: number | string; author: string | null; mark: Mark; at: string; text: string; note?: string | undefined }[];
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

/**
 * The input of a fix run from the ticket's vouched record. `started` names the events the run was started for and done
 * with. Over the cap, the oldest items are left out first, never one that started the run, nor a review comment of a
 * review that did.
 */
export function reviewInput(record: ThreadRecord, pullRequest: number | null, started: readonly string[]): ReviewInput {
  const startedSet = new Set(started);
  // Only those of the open pull request: they are the ones a reply can answer. A closed one's stay in the record.
  const reviews = (record.reviews ?? []).filter(({ thread }) => thread === pullRequest).map(reviewOf);
  const startedReviews = new Set(reviews.filter(({ id }) => startedSet.has(`review-${id}`)).map(({ id }) => id));
  const input: ReviewInput = {
    pullRequest, started: [...started], reviews, reviewComments: (record.reviewComments ?? []).filter(({ thread }) => thread === pullRequest).map(reviewCommentOf), comments: record.comments.map(commentOf),
    heldBack: record.heldBack.length, notes: [],
  };
  const fits = () => JSON.stringify(input).length <= INPUT_CHARACTERS;
  if (fits()) return input;
  // Every item that may go, oldest first.
  type Item = { at: string; drop: () => void };
  const items: Item[] = [
    ...input.reviews.filter(({ id }) => !startedReviews.has(id)).map(review => ({ at: review.at, drop: () => void (input.reviews = input.reviews.filter(other => other !== review)) })),
    ...input.reviewComments.filter(({ review }) => !startedReviews.has(review)).map(comment => ({ at: comment.at, drop: () => void (input.reviewComments = input.reviewComments.filter(other => other !== comment)) })),
    ...input.comments.filter(({ id }) => !startedSet.has(`comment-${id}`)).map(comment => ({ at: comment.at, drop: () => void (input.comments = input.comments.filter(other => other !== comment)) })),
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
 * Writes the input of a fix run: `ticket.json` as for any run for work, and `review.json`. Throws when the ticket has no
 * vouched record. Nothing may run in the ticket's sandbox meanwhile.
 */
export function prepareReviewFix(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref, folder: string, workflow: string, started: readonly string[]): void {
  prepareWork(options, ticket, folder, workflow);
  const record = readRecord(options, ticket)!;
  const pull = threadsOf(options.store, ticket).filter(({ kind }) => kind === 'pull-request').at(-1);
  writeInputFile(folder, REVIEW_FILE, `${JSON.stringify(reviewInput(record, pull === undefined ? null : Number(pull.key), started), null, 2)}\n`);
}
