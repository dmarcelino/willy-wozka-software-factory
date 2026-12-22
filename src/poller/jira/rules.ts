import { canStartInJira, type FoundIssue, type JiraAccount, type JiraChange, type JiraChangeItem, type JiraComment, type JiraIssue, type JiraWho, type StatusCategory } from '../../jira/types.ts';
import type { EventKind, Via } from '../../state/events.ts';
import { visibleName } from '../../visible.ts';
import { type Labels, ownCommentId, UNSURE_AFTER_MS, UNSURE_BEFORE_MS } from '../rules.ts';

// Who counts in Jira: docs/poller.md, "Jira". The twin of `../rules.ts`: each rule takes what was read and returns what to
// do with it, and nothing here calls Jira or the store. Who did something is decided by the Jira account id only, and who set
// a value comes from the issue's change history. Every time is in the form of `src/jira/types.ts`, so two compare as text.

export type JiraDecision =
  | {
      result: 'event'; kind: EventKind; key: string; by: JiraAccount | null; at: string; via: Via;
      /** The comment that caused it, in the form of the factory's own comments. */
      comment?: string | undefined;
    }
  /** Nothing for the factory, and said why. */
  | { result: 'ignored'; why: string }
  /** A comment that Jira shows only to some people: said, and nothing of it is kept. */
  | { result: 'left-out'; why: string }
  /** Text of someone who cannot start work: the record lists it as held back. */
  | { result: 'held' }
  | { result: 'none' };

const NONE: JiraDecision = { result: 'none' };
const same = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** The display name, for a line. Its owner chooses it freely, so what could mislead is shown as its code, and it is cut. */
export function nameOf(account: Pick<JiraAccount, 'name'> | null | undefined): string {
  if (account === null || account === undefined) return 'a person Jira does not name';
  return account.name.trim() === '' ? 'a person without a name' : visibleName(account.name.slice(0, 100));
}

// --- Who set a value ---

/** The fields whose changes are read, by Jira's ids of them. */
type Field = 'labels' | 'assignee' | 'summary' | 'description' | 'issuetype' | 'components' | 'status';
/** Jira names two of them otherwise where it gives no id. */
const NAMES: Partial<Record<Field, string>> = { components: 'component' };

/** The names of fields vary in case, and somebody can give a field of their own such a name: the id decides where there is one. */
function isOf(item: JiraChangeItem, field: Field): boolean {
  return item.fieldId !== undefined ? item.fieldId === field : same(item.field, field) || same(item.field, NAMES[field] ?? field);
}

/** Who set a value, and when. Null when Jira does not name whoever made the change. */
export interface Setter {
  by: JiraAccount | null;
  at: string;
}

/** The whole value of a field before or after a change: every label, or the one assignee. */
const labelsIn = (text: string | null): Set<string> => new Set((text ?? '').split(/\s+/).filter(label => label !== '').map(label => label.toLowerCase()));
const accountIn = (id: string | null): Set<string> => new Set(id === null || id === '' ? [] : [id]);
const equal = (one: ReadonlySet<string>, other: ReadonlySet<string>): boolean => one.size === other.size && [...one].every(value => other.has(value));

/**
 * Who set a label, or made this account the assignee: the author of the last change that added it. The history is walked
 * from its end, and each change is undone from the current value. When no change added the value and it was there from the
 * start, it was the creator, at the creation. Undefined, so nobody, when a change does not fit the value that it should have
 * led to, or the value is not there. `current` is every label of the issue, or the id of its assignee. `history` is oldest first.
 */
export function setterOf(value: { label: string } | { assignee: string }, current: readonly string[], creator: JiraAccount | null, created: string, history: readonly JiraChange[]): Setter | undefined {
  const label = 'label' in value;
  const wanted = label ? value.label.toLowerCase() : value.assignee;
  let state = new Set(label ? current.map(name => name.toLowerCase()) : current);
  if (!state.has(wanted)) return undefined;
  for (const { at, author, items } of [...history].reverse()) {
    for (const item of [...items].reverse()) {
      if (!isOf(item, label ? 'labels' : 'assignee')) continue;
      const [before, after] = label ? [labelsIn(item.fromText), labelsIn(item.toText)] : [accountIn(item.from), accountIn(item.to)];
      if (!equal(after, state)) return undefined;
      if (after.has(wanted) && !before.has(wanted)) return { by: author, at };
      state = before;
    }
  }
  return state.has(wanted) ? { by: creator, at: created } : undefined;
}

// --- The trigger ---

/** Whether an issue may be triggered, from its values now: only then its history is read. */
export function wantsTriggerLook({ labels: held = [], assignee }: Pick<FoundIssue, 'labels' | 'assignee'>, who: JiraWho, labels: Labels): boolean {
  return held.some(name => same(name, labels.trigger)) && (labels.mode === 'label' || assignee?.id === who.developer);
}

/**
 * The trigger rule, for an issue that is no ticket yet, from what it is now and its whole history. Label plus assignee: it
 * carries the label and is assigned to the developer, and each was set by someone who can start work. Label only: the label
 * alone. The later of the two is the trigger, and it counts only after `from`, when the factory began to read the project.
 */
export function triggerOf(issue: Pick<JiraIssue, 'id' | 'labels' | 'assignee' | 'creator' | 'created'>, history: readonly JiraChange[], who: JiraWho, labels: Labels, from: string): JiraDecision {
  if (!wantsTriggerLook(issue, who, labels)) return NONE;
  const labelled = setterOf({ label: labels.trigger }, issue.labels, issue.creator, issue.created, history);
  const both = labels.mode === 'label+assignee';
  const assigned = both ? setterOf({ assignee: who.developer }, [issue.assignee!.id], issue.creator, issue.created, history) : undefined;
  const late = (setter: Setter | undefined) => setter !== undefined && setter.at > from;
  // Everything was set before the project was read: nothing is said of it either.
  if (labelled !== undefined && (!both || assigned !== undefined) && !late(labelled) && !late(assigned)) return NONE;
  if (labelled === undefined) return { result: 'ignored', why: 'the trigger label, because Jira does not tell who added it' };
  if (!canStartInJira(who, labelled.by)) return { result: 'ignored', why: `the trigger label, added by ${nameOf(labelled.by)}, who cannot start work` };
  if (both && assigned === undefined) return { result: 'ignored', why: 'the assignment to the developer, because Jira does not tell who made it' };
  if (assigned !== undefined && !canStartInJira(who, assigned.by)) return { result: 'ignored', why: `the assignment to the developer, made by ${nameOf(assigned.by)}, who cannot start work` };
  const later = assigned !== undefined && assigned.at > labelled.at ? { ...assigned, via: 'assignment' as const } : { ...labelled, via: 'label' as const };
  return { result: 'event', kind: 'triggered', key: `trigger-${issue.id}`, ...later };
}

// --- Comments ---

export interface JiraCommentPlace {
  /** The factory posted it. */
  own: boolean;
  /** The factory may have posted it: see `mayBeOwnInJira`. */
  unsure: boolean;
  /** An event is recorded for it. */
  known: boolean;
  /** Jira's time of the ticket's trigger. */
  since: string;
  /** While triage waits for answers: Jira's time from which a comment can be one. */
  asked?: string | undefined;
  /** Whether its author can inform, once Jira was asked. */
  informs?: boolean | undefined;
}

/**
 * Whether the factory may have written a comment it does not know as its own, as `mayBeOwn` for GitHub: from the developer's
 * account, around an announcement that nobody resolved. `announcedAt` are those times by Jira's clock, in milliseconds.
 */
export function mayBeOwnInJira({ author, createdAt }: Pick<JiraComment, 'author' | 'createdAt'>, who: JiraWho, announcedAt: readonly number[]): boolean {
  const created = Date.parse(createdAt);
  return author?.id === who.developer && announcedAt.some(at => created >= at - UNSURE_BEFORE_MS && created <= at + UNSURE_AFTER_MS);
}

/** Whether Jira has to be asked if the author of a comment can inform. Never for an app or a customer: they do not count. */
export function needsInform(comment: JiraComment, { own, unsure, known, since, asked }: JiraCommentPlace, who: JiraWho): boolean {
  if (comment.restricted || own || unsure || known || asked === undefined || comment.createdAt <= since || comment.createdAt <= asked) return false;
  return comment.author?.type === 'atlassian' && !canStartInJira(who, comment.author);
}

/** A comment on the issue of a ticket. The word `approved` is a comment like any other: nothing is approved in Jira. */
export function commentDecision(comment: JiraComment, place: JiraCommentPlace, who: JiraWho): JiraDecision {
  if (comment.restricted) return { result: 'left-out', why: 'a comment that Jira shows only to some people' };
  const { own, unsure, known, since, informs } = place;
  if (own || comment.createdAt <= since) return NONE;
  const by = comment.author;
  if (by?.type === 'app') return { result: 'ignored', why: `a comment by ${nameOf(by)}, which is an app` };
  if (known) return NONE;
  if (unsure) return { result: 'ignored', why: "a comment that may be the factory's own" };
  if (!canStartInJira(who, by) && !(informs === true && needsInform(comment, place, who))) return { result: 'held' };
  return { result: 'event', kind: 'comment', key: ownCommentId(comment.id), by, at: comment.createdAt, via: 'comment', comment: ownCommentId(comment.id) };
}

// --- Closes ---

/** A move to another status after the trigger, with the id of the status it went to. */
export interface Move {
  change: string;
  by: JiraAccount | null;
  at: string;
  to: string | null;
}

/** The moves of an issue after `since`, oldest first. */
export function movesOf(history: readonly JiraChange[], since: string): Move[] {
  return history.filter(({ at }) => at > since).flatMap(({ id, at, author, items }) => items.filter(item => isOf(item, 'status')).map(({ to }) => ({ change: id, by: author, at, to })));
}

/** A move to a status of the category "Done" closes the ticket, whoever made it. Any other is nothing. */
export function moveDecision({ change, by, at }: Move, category: StatusCategory | undefined): JiraDecision {
  return category === 'done' ? { result: 'event', kind: 'ticket-closed', key: `ticket-closed-${change}`, by, at, via: 'close' } : NONE;
}

// --- What was vouched for, for the record ---

/** One change of a field, with its value before. */
export interface FieldChange<T = string> {
  id: string;
  at: string;
  by: JiraAccount | null;
  before: T;
}

/** The changes of a field with one value, oldest first. The older texts of a description are in Jira's plain form. */
export function changesOf(history: readonly JiraChange[], field: 'summary' | 'description' | 'issuetype'): FieldChange[] {
  return history.flatMap(({ id, at, author, items }) => items.filter(item => isOf(item, field)).map(({ fromText }) => ({ id, at, by: author, before: fromText ?? '' })));
}

/** The changes of the components. Jira names one component in each item, added or removed, so the list is undone from what it is now. */
export function componentChanges(current: readonly string[], history: readonly JiraChange[]): FieldChange<string[]>[] {
  let state = [...current];
  const changes: FieldChange<string[]>[] = [];
  for (const { id, at, author, items } of [...history].reverse()) {
    const ours = items.filter(item => isOf(item, 'components'));
    if (ours.length === 0) continue;
    for (const { fromText, toText } of [...ours].reverse()) {
      if (toText !== null) state = state.filter(name => name !== toText);
      if (fromText !== null && !state.includes(fromText)) state = [...state, fromText];
    }
    changes.unshift({ id, at, by: author, before: state });
  }
  return changes;
}

/** An action that vouches: of someone who can start work, or the answer of someone who can inform, by their account id. */
export interface Act {
  at: string;
  informer?: string | undefined;
}

/** How many of the changes had been made at a time. */
const until = (changes: readonly FieldChange<unknown>[], at: string): number => changes.filter(change => change.at <= at).length;

/**
 * How many of the changes of a text are vouched, so its vouched value is the one before the next. An action of someone who
 * can start work vouches for the text as it stood then. The answer of someone who can inform does so only when each change
 * since was made by them or by someone who can start work. A change by someone who can start work of a text that was vouched
 * is vouched itself. `acts` are oldest first.
 */
export function vouchedText(changes: readonly FieldChange<unknown>[], acts: readonly Act[], who: JiraWho): number {
  let vouched = 0;
  const own = () => {
    while (vouched < changes.length && canStartInJira(who, changes[vouched]!.by)) vouched++;
  };
  for (const { at, informer } of acts) {
    const then = Math.max(vouched, until(changes, at));
    if (informer === undefined || changes.slice(vouched, then).every(({ by }) => by?.id === informer || canStartInJira(who, by))) vouched = then;
    own();
  }
  return vouched;
}

/**
 * The same for the issue type and the components. Whoever changes one sets the whole of it, so the last change by someone
 * who can start work is vouched, also after one by somebody else. An answer of someone who can inform changes nothing here.
 */
export function vouchedProperty(changes: readonly FieldChange<unknown>[], acts: readonly Act[], who: JiraWho): number {
  const acted = Math.max(0, ...acts.filter(({ informer }) => informer === undefined).map(({ at }) => until(changes, at)));
  return Math.max(acted, changes.findLastIndex(({ by }) => canStartInJira(who, by)) + 1);
}

/** The value after that many of the changes. */
export const valueAfter = <T>(changes: readonly FieldChange<T>[], vouched: number, current: T): T => (vouched < changes.length ? changes[vouched]!.before : current);
