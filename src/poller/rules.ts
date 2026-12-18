import type { TriggerMode } from '../config/machine.ts';
import type { Account, Rights } from '../github/api.ts';
import type { EventKind } from '../state/events.ts';
import type { ThreadKind } from '../state/threads.ts';
import type { CommentItem, IssueEventItem, IssueItem, ReviewItem } from './items.ts';

// Who counts: docs/poller.md. Each rule takes what was read and returns what to do with it. Nothing here calls GitHub
// or the store, so each rule is tested on plain data. Who did something is decided by GitHub's numeric id only.

/** The people of one project. */
export interface Who {
  /** The owner of the tokens. */
  developer: number;
  /** The ids of the people on the project's list. */
  people: ReadonlySet<number>;
}

export interface Labels {
  trigger: string;
  approved: string;
  mode: TriggerMode;
}

/** Whether this person can start work: the developer or someone on the list. Somebody GitHub does not name cannot. */
export function canStart(who: Who, account: Account | null | undefined): boolean {
  return account !== null && account !== undefined && (account.id === who.developer || who.people.has(account.id));
}

export type Decision =
  | { result: 'event'; kind: EventKind; key: string; actor: Account | null; at: string; thread: number; commit?: string | undefined }
  /** Nothing for the factory, and said why. */
  | { result: 'ignored'; why: string; thread: number; by?: Account | null | undefined }
  /** Text of someone who cannot start work, kept from agents until someone who can acts again. */
  | { result: 'held'; why: string; thread: number; by?: Account | null | undefined }
  | { result: 'none' };

const NONE: Decision = { result: 'none' };
const sameLabel = (a: string | undefined, b: string) => a !== undefined && a.toLowerCase() === b.toLowerCase();
const loginOf = (account: Account | null | undefined) => account?.login ?? 'a person GitHub does not name';

/** What an event of the repo's list asks for: a look at a possible trigger, or nothing. */
export function wantsTriggerLook(event: IssueEventItem, who: Who, labels: Labels): boolean {
  if (event.event === 'labeled') return sameLabel(event.label, labels.trigger);
  return event.event === 'assigned' && labels.mode === 'label+assignee' && event.assignee?.id === who.developer;
}

/**
 * The trigger rule, for an issue or pull request that is no ticket yet, from what it is now and from its own events.
 * Label plus assignee: it carries the label and is assigned to the developer, and the last label and the last
 * assignment to the developer were both made by someone who can start work. Label only: the label alone.
 */
export function triggerOf(issue: IssueItem, events: readonly IssueEventItem[], who: Who, labels: Labels): Decision {
  const last = <T>(items: readonly T[]) => items[items.length - 1];
  const ordered = [...events].sort((a, b) => a.id - b.id);
  const labelled = last(ordered.filter(event => event.event === 'labeled' && sameLabel(event.label, labels.trigger)));
  if (!issue.labels.some(name => sameLabel(name, labels.trigger)) || labelled === undefined) return NONE;
  if (!canStart(who, labelled.actor)) {
    return { result: 'ignored', why: `the trigger label was added by ${loginOf(labelled.actor)}, who cannot start work`, thread: issue.number, by: labelled.actor };
  }
  let at = labelled.at;
  let actor = labelled.actor;
  if (labels.mode === 'label+assignee') {
    if (!issue.assignees.includes(who.developer)) return NONE;
    const assigned = last(ordered.filter(event => event.event === 'assigned' && event.assignee?.id === who.developer));
    if (assigned === undefined) return NONE;
    const assigner = assigned.assigner ?? assigned.actor;
    if (!canStart(who, assigner)) {
      return { result: 'ignored', why: `it was assigned to the developer by ${loginOf(assigner)}, who cannot start work`, thread: issue.number, by: assigner };
    }
    if (assigned.id > labelled.id) [at, actor] = [assigned.at, assigner];
  }
  return { result: 'event', kind: 'triggered', key: `trigger-${issue.id}`, actor, at, thread: issue.number };
}

/** What an event of the repo's list means for a thread of a ticket: an approval, a merge or a close. */
export function threadEventOf(event: IssueEventItem, thread: ThreadKind, who: Who, labels: Labels): Decision {
  const base = { actor: event.actor, at: event.at, thread: event.number };
  if (event.event === 'labeled' && sameLabel(event.label, labels.approved) && thread === 'pull-request') {
    if (!canStart(who, event.actor)) {
      return { result: 'ignored', why: `the approval label was added by ${loginOf(event.actor)}, who cannot start work`, thread: event.number, by: event.actor };
    }
    return { result: 'event', kind: 'approval', key: `approval-label-${event.id}`, ...base };
  }
  if (event.event === 'merged' && thread === 'pull-request') return { result: 'event', kind: 'merged', key: `merged-${event.id}`, ...base };
  if (event.event === 'closed') {
    // A merge comes with a close; the merge says it all.
    if (thread === 'pull-request') return event.merged ? NONE : { result: 'event', kind: 'closed', key: `closed-${event.id}`, ...base };
    return { result: 'event', kind: 'ticket-closed', key: `ticket-closed-${event.id}`, ...base };
  }
  return NONE;
}

export interface CommentPlace {
  thread: ThreadKind;
  /** The factory posted it. */
  own: boolean;
  /** An event is recorded for it: this is an edit. */
  known: boolean;
  /** GitHub's time from which the thread is the factory's: the trigger, or the start of the ticket. */
  since: string;
}

/** A comment on a thread of a ticket. */
export function commentDecision(comment: CommentItem, place: CommentPlace, who: Who): Decision {
  const { own, known, since, thread } = place;
  if (own) return NONE;
  const by = comment.author;
  if (by?.bot) return { result: 'ignored', why: `${by.login} is a bot`, thread: comment.number, by };
  // An edit is never an event. One of someone who cannot start work is held back.
  if (known) return NONE;
  if (comment.createdAt <= since) {
    return comment.updatedAt > since && !canStart(who, by) ? { result: 'held', why: 'an edit by someone who cannot start work', thread: comment.number, by } : NONE;
  }
  if (!canStart(who, by)) return { result: 'held', why: `a comment by ${loginOf(by)}, who cannot start work`, thread: comment.number, by };
  // Exactly the word, apart from white space at its ends. GitHub sends no other change of it.
  if (thread === 'pull-request' && comment.body.trim() === 'approved') {
    return { result: 'event', kind: 'approval', key: `approval-comment-${comment.id}`, actor: by, at: comment.createdAt, thread: comment.number };
  }
  return { result: 'event', kind: 'comment', key: `comment-${comment.id}`, actor: by, at: comment.createdAt, thread: comment.number };
}

/** Whether the rights of the review's author have to be asked for. */
export function reviewNeedsRights(review: ReviewItem, who: Who, since: string): boolean {
  return review.submittedAt !== undefined && review.submittedAt > since && review.author !== null && !canStart(who, review.author);
}

/**
 * A review of a pull request of a ticket. It counts when it was submitted after the ticket started, and its author can
 * start work or has write access. `rights` is GitHub's answer, or the reason why there is none.
 */
export function reviewDecision(review: ReviewItem, since: string, who: Who, rights: Rights | { failed: string } | undefined): Decision {
  if (review.submittedAt === undefined || review.state === 'PENDING' || review.submittedAt <= since) return NONE;
  const by = review.author;
  const event: Decision = { result: 'event', kind: 'review', key: `review-${review.id}`, actor: by, at: review.submittedAt, thread: review.number, commit: review.commit };
  if (canStart(who, by)) return event;
  if (by === null) return { result: 'ignored', why: 'a review by a person GitHub does not name', thread: review.number, by };
  if (rights === 'admin' || rights === 'write') return event;
  if (rights === undefined || typeof rights === 'object') {
    return { result: 'ignored', why: `a review by ${by.login}, whose rights GitHub did not tell${rights === undefined ? '' : ` (${rights.failed})`}`, thread: review.number, by };
  }
  return { result: 'ignored', why: `a review by ${by.login}, who has ${rights === 'none' ? 'no' : 'only read'} access`, thread: review.number, by };
}
