import type { TriggerMode } from '../config/machine.ts';
import type { Account, Rights, TextEdits } from '../github/api.ts';
import type { EventKind, Via } from '../state/events.ts';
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
  /** The accounts of the GitHub Apps that post for the factory. What they do decides nothing, whatever rights they have. */
  apps?: ReadonlySet<number> | undefined;
}

/** Whether this is the account of an app that posts for the factory. */
export const isApp = (who: Who, account: Pick<Account, 'id'> | null | undefined): boolean => account !== null && account !== undefined && who.apps?.has(account.id) === true;

export interface Labels {
  trigger: string;
  approved: string;
  mode: TriggerMode;
}

/** Whether this person can start work: the developer or someone on the list. Somebody GitHub does not name cannot. */
export function canStart(who: Who, account: Pick<Account, 'id'> | null | undefined): boolean {
  return account !== null && account !== undefined && (account.id === who.developer || who.people.has(account.id));
}

export type Decision =
  | {
      result: 'event'; kind: EventKind; key: string; actor: Account | null; at: string; thread: number; commit?: string | undefined;
      /** How it came, and the comment that caused it, in the form of the factory's own comments. */
      via: Via; comment?: string | undefined;
    }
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
  let via: Via = 'label';
  if (labels.mode === 'label+assignee') {
    if (!issue.assignees.includes(who.developer)) return NONE;
    const assigned = last(ordered.filter(event => event.event === 'assigned' && event.assignee?.id === who.developer));
    if (assigned === undefined) return NONE;
    const assigner = assigned.assigner ?? assigned.actor;
    if (!canStart(who, assigner)) {
      return { result: 'ignored', why: `it was assigned to the developer by ${loginOf(assigner)}, who cannot start work`, thread: issue.number, by: assigner };
    }
    if (assigned.id > labelled.id) [at, actor, via] = [assigned.at, assigner, 'assignment'];
  }
  return { result: 'event', kind: 'triggered', key: `trigger-${issue.id}`, actor, at, thread: issue.number, via };
}

/** What an event of the repo's list means for a thread of a ticket: an approval, a merge, a close, or a draft marked ready. */
export function threadEventOf(event: IssueEventItem, thread: ThreadKind, who: Who, labels: Labels): Decision {
  const base = { actor: event.actor, at: event.at, thread: event.number };
  if (event.event === 'labeled' && sameLabel(event.label, labels.approved) && thread === 'pull-request') {
    if (!canStart(who, event.actor)) {
      return { result: 'ignored', why: `the approval label was added by ${loginOf(event.actor)}, who cannot start work`, thread: event.number, by: event.actor };
    }
    return { result: 'event', kind: 'approval', key: `approval-label-${event.id}`, ...base, via: 'label' };
  }
  if (event.event === 'merged' && thread === 'pull-request') return { result: 'event', kind: 'merged', key: `merged-${event.id}`, ...base, via: 'merge' };
  // Whoever marked it: it only moves the ticket to review. Back to a draft is nothing.
  if (event.event === 'ready_for_review' && thread === 'pull-request') return { result: 'event', kind: 'ready', key: `ready-${event.id}`, ...base, via: 'ready' };
  if (event.event === 'closed') {
    // A merge comes with a close; the merge says it all.
    if (thread === 'pull-request') return event.merged ? NONE : { result: 'event', kind: 'closed', key: `closed-${event.id}`, ...base, via: 'close' };
    return { result: 'event', kind: 'ticket-closed', key: `ticket-closed-${event.id}`, ...base, via: 'close' };
  }
  return NONE;
}

/** What GitHub says of who changed the title and the text of a ticket. */
export interface TextHistory {
  /** Undefined when GitHub does not show who edited the text. */
  edits: TextEdits | undefined;
  /** The events of the issue or pull request: `renamed` is a change of its title. */
  events: readonly IssueEventItem[];
  /** There were more events than were read. */
  moreEvents: boolean;
  /** GitHub's time of the last change of any kind. */
  updatedAt: string;
}

/** A change that nobody who can start work is known to have made. */
export interface TextChange {
  at: string;
  /** Null when GitHub names nobody. Missing when GitHub did not show who changed what: then it may not be a change of the title or text at all. */
  by?: Account | null | undefined;
}

/**
 * The first change that speaks against taking the title and text as vouched by an action at `since`, or undefined when
 * they can be taken. Each change in the second of the action or later has to be by someone who can start work: GitHub's
 * times do not say which of two in one second came first.
 */
export function textChanges({ edits, events, moreEvents, updatedAt }: TextHistory, since: string, who: Who): TextChange | undefined {
  const from = Date.parse(since);
  const mayVouch = (by: Account | null) => by !== null && !by.bot && !isApp(who, by) && canStart(who, by);
  const titles = events.filter(({ event }) => event === 'renamed').map(({ actor: by, at }) => ({ by, at }));
  const others = [...(edits?.edits ?? []), ...titles].filter(({ at, by }) => Date.parse(at) >= from && !mayVouch(by)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (others.length > 0) return { at: others[0]!.at, by: others[0]!.by };
  // Without the edits, or with events that were not read, which can hold a change of the title, any later change counts.
  if ((moreEvents || edits === undefined) && Date.parse(updatedAt) > from) return { at: updatedAt };
  if (edits === undefined) return undefined;
  if (!edits.more) return undefined;
  // What was not read is older than what was, as long as GitHub lists the newest first.
  const times = edits.edits.map(({ at }) => Date.parse(at));
  const newestFirst = times.every((time, index) => index === 0 || times[index - 1]! >= time);
  return newestFirst && times.length > 0 && times.at(-1)! < from ? undefined : { at: updatedAt };
}

export interface CommentPlace {
  thread: ThreadKind;
  /** The factory posted it. */
  own: boolean;
  /** The factory may have posted it: see `mayBeOwn`. */
  unsure: boolean;
  /** An event is recorded for it: this is an edit. */
  known: boolean;
  /**
   * GitHub's time from which the thread is the factory's: the later of the ticket's trigger and when the thread was
   * recorded.
   */
  since: string;
}

/** How far around an announcement a comment of the developer may be the factory's: the clocks, and a call's minute. */
export const UNSURE_BEFORE_MS = 60_000;
export const UNSURE_AFTER_MS = 300_000;

/**
 * Whether the factory may have written a comment that it does not know as its own: it is from the developer's
 * account, for which the announcements in `announcedAt` were made, and was created from a minute before to five minutes after an
 * announcement in its thread that nobody resolved. `announcedAt` are those times, by this machine's clock.
 */
export function mayBeOwn(comment: Pick<CommentItem, 'author' | 'createdAt'>, who: Who, announcedAt: readonly string[]): boolean {
  if (comment.author?.id !== who.developer) return false;
  const created = Date.parse(comment.createdAt);
  return announcedAt.some(at => {
    const announced = Date.parse(at);
    return created >= announced - UNSURE_BEFORE_MS && created <= announced + UNSURE_AFTER_MS;
  });
}

/** A comment that approves: exactly the word, apart from white space at its ends. GitHub sends no other change of it. */
export const isApprovalText = (body: string): boolean => body.trim() === 'approved';

/** A comment on a thread of a ticket. */
export function commentDecision(comment: CommentItem, place: CommentPlace, who: Who): Decision {
  const { own, unsure, known, since, thread } = place;
  if (own) return NONE;
  const by = comment.author;
  if (by?.bot || isApp(who, by)) return { result: 'ignored', why: `${loginOf(by)} is ${by?.bot ? 'a bot' : 'the app of the factory'}`, thread: comment.number, by };
  // An edit is never an event. One of someone who cannot start work is held back.
  if (known) return NONE;
  // When unsure whose it is, ignore it: neither an event nor held back.
  if (unsure) return { result: 'ignored', why: "a comment that may be the factory's own", thread: comment.number, by };
  if (comment.createdAt <= since) {
    return comment.updatedAt > since && !canStart(who, by) ? { result: 'held', why: 'an edit by someone who cannot start work', thread: comment.number, by } : NONE;
  }
  if (!canStart(who, by)) return { result: 'held', why: `a comment by ${loginOf(by)}, who cannot start work`, thread: comment.number, by };
  const caused = { via: 'comment' as const, comment: ownCommentId(comment.id) };
  if (thread === 'pull-request' && isApprovalText(comment.body)) {
    return { result: 'event', kind: 'approval', key: `approval-comment-${comment.id}`, actor: by, at: comment.createdAt, thread: comment.number, ...caused };
  }
  return { result: 'event', kind: 'comment', key: `comment-${comment.id}`, actor: by, at: comment.createdAt, thread: comment.number, ...caused };
}

/** Whether the rights of the review's author have to be asked for. */
export function reviewNeedsRights(review: ReviewItem, who: Who, since: string): boolean {
  return review.submittedAt !== undefined && review.submittedAt > since && review.author !== null && !isApp(who, review.author) && !canStart(who, review.author);
}

/** Whose a review may be: the factory's own (GitHub makes one for each reply it posts), or perhaps, as for comments. */
export interface ReviewPlace {
  /** The state store knows it as the factory's: `review-<id>`. */
  own: boolean;
  /** From the developer's account, submitted within the unsure window of an open announcement in its thread. */
  unsure: boolean;
  /** Its pull request is the open spec pull request that the factory opened for the ticket: an approving review approves the spec. */
  ofSpec?: boolean | undefined;
}

/**
 * A review of a pull request of a ticket. It counts when it was submitted after the ticket started, and its author can
 * start work or has write access, unless it is the factory's own or may be. `rights` is GitHub's answer, or the reason
 * why there is none. Its event names the review as its cause. An approving review of the spec by someone who can start
 * work is an approval of the commit that they reviewed.
 */
export function reviewDecision(review: ReviewItem, since: string, who: Who, rights: Rights | { failed: string } | undefined, place: ReviewPlace = { own: false, unsure: false }): Decision {
  if (review.submittedAt === undefined || review.state === 'PENDING' || review.submittedAt <= since) return NONE;
  const by = review.author;
  if (place.own || isApp(who, by)) return NONE;
  if (place.unsure) return { result: 'ignored', why: "a review that may be the factory's own", thread: review.number, by };
  const event: Decision = {
    result: 'event', kind: 'review', key: `review-${review.id}`, actor: by, at: review.submittedAt, thread: review.number, commit: review.commit, via: 'review', comment: ownReviewId(review.id),
  };
  if (canStart(who, by)) return place.ofSpec === true && review.state === 'APPROVED' ? { ...event, kind: 'approval', key: approvalReviewKey(review.id) } : event;
  if (by === null) return { result: 'ignored', why: 'a review by a person GitHub does not name', thread: review.number, by };
  if (rights === 'admin' || rights === 'write') return event;
  if (rights === undefined || typeof rights === 'object') {
    return { result: 'ignored', why: `a review by ${by.login}, whose rights GitHub did not tell${rights === undefined ? '' : ` (${rights.failed})`}`, thread: review.number, by };
  }
  return { result: 'ignored', why: `a review by ${by.login}, who has ${rights === 'none' ? 'no' : 'only read'} access`, thread: review.number, by };
}

/** The key of the event of a review that approves a spec. */
export const approvalReviewKey = (id: number): string => `approval-review-${id}`;

/** The id by which the factory knows a comment of GitHub's issues and pull requests as its own, and as a cause. */
export const ownCommentId = (id: number | string): string => `comment-${id}`;

/** The same for a review, which GitHub numbers on its own. */
export const ownReviewId = (id: number): string => `review-${id}`;

/** The same for a review comment, numbered on their own too. */
export const ownReviewCommentId = (id: number): string => `review-comment-${id}`;
