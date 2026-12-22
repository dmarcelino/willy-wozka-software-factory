import { type Account, GitHubError } from '../github/api.ts';

// What the poller reads of GitHub's answers, checked. Anything that does not have the form GitHub documents is an
// error for that pass, never a guess.

export interface IssueEventItem {
  id: number;
  event: string;
  actor: Account | null;
  at: string;
  /** The number of the issue or pull request. */
  number: number;
  /** GitHub's id of the issue or pull request, which stays when it moves. */
  issueId: number;
  isPull: boolean;
  /** For a pull request: whether it is merged. */
  merged: boolean;
  label?: string | undefined;
  assignee?: Account | undefined;
  /** Who assigned, where GitHub says; else the actor did. */
  assigner?: Account | undefined;
}

export interface CommentItem {
  id: number;
  number: number;
  author: Account | null;
  createdAt: string;
  updatedAt: string;
  body: string;
}

export interface ReviewItem {
  id: number;
  number: number;
  author: Account | null;
  state: string;
  commit: string | undefined;
  /** Missing for a review that is pending. */
  submittedAt: string | undefined;
  /** Its text, empty when it has none. */
  body: string;
}

export interface ReviewCommentItem {
  id: number;
  /** The pull request. */
  number: number;
  /** Its review. GitHub documents it as nullable; such a comment is left out of the record. */
  review: number | null;
  /** The first comment of the thread it replies in, or null. */
  inReplyTo: number | null;
  path: string;
  line: number | null;
  author: Account | null;
  createdAt: string;
  updatedAt: string;
  body: string;
}

export interface IssueItem {
  id: number;
  number: number;
  isPull: boolean;
  title: string;
  body: string;
  author: Account | null;
  labels: string[];
  assignees: number[];
  state: string;
  updatedAt: string;
}

const unreadable = (what: string) => new GitHubError(`GitHub gave ${what} that cannot be read.`);
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;

function id(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw unreadable(what);
  return value;
}

function time(value: unknown, what: string): string {
  if (typeof value !== 'string' || !TIME.test(value)) throw unreadable(what);
  return value;
}

/** A person, or null when GitHub gives none, as for a deleted account. */
export function accountIn(value: unknown, what: string): Account | null {
  if (value === null || value === undefined) return null;
  const { id: number, login, type } = value as { id?: unknown; login?: unknown; type?: unknown };
  if (typeof login !== 'string') throw unreadable(what);
  return { id: id(number, what), login, bot: type === 'Bot' };
}

/**
 * An event of the repo's list, which names its issue, or, with `of`, of the list of that one issue, whose events do not
 * name it on GitHub.
 */
export function issueEventOf(value: unknown, of?: Pick<IssueItem, 'id' | 'number' | 'isPull'> & { merged?: boolean }): IssueEventItem {
  const what = 'an event of an issue';
  const item = (value ?? {}) as Record<string, any>;
  if (typeof item.event !== 'string') throw unreadable(what);
  const issue = (item.issue ?? {}) as Record<string, any>;
  const pull = issue.pull_request as Record<string, unknown> | undefined | null;
  const named = of === undefined
    ? { number: id(issue.number, what), issueId: id(issue.id, what), isPull: pull !== undefined && pull !== null, merged: typeof pull?.merged_at === 'string' }
    : { number: of.number, issueId: of.id, isPull: of.isPull, merged: of.merged ?? false };
  return {
    id: id(item.id, what), event: item.event, actor: accountIn(item.actor, what), at: time(item.created_at, what), ...named,
    label: typeof item.label?.name === 'string' ? item.label.name : undefined,
    assignee: accountIn(item.assignee, what) ?? undefined, assigner: accountIn(item.assigner, what) ?? undefined,
  };
}

/** The number in an address such as `https://api.github.com/repos/acme/webshop/issues/12`. */
function numberOfIssueUrl(value: unknown, what: string): number {
  const found = typeof value === 'string' ? /\/issues\/([1-9]\d{0,9})$/.exec(value) : null;
  if (found === null) throw unreadable(what);
  return Number(found[1]);
}

export function commentOf(value: unknown, number?: number): CommentItem {
  const what = 'a comment';
  const item = (value ?? {}) as Record<string, any>;
  if (typeof item.body !== 'string' && item.body !== null) throw unreadable(what);
  return {
    id: id(item.id, what), number: number ?? numberOfIssueUrl(item.issue_url, what), author: accountIn(item.user, what),
    createdAt: time(item.created_at, what), updatedAt: time(item.updated_at, what), body: item.body ?? '',
  };
}

export function reviewOf(value: unknown, number: number): ReviewItem {
  const what = 'a review';
  const item = (value ?? {}) as Record<string, any>;
  if (typeof item.state !== 'string') throw unreadable(what);
  return {
    id: id(item.id, what), number, author: accountIn(item.user, what), state: item.state,
    commit: typeof item.commit_id === 'string' && /^[0-9a-f]{40}$/.test(item.commit_id) ? item.commit_id : undefined,
    submittedAt: item.submitted_at === undefined || item.submitted_at === null ? undefined : time(item.submitted_at, what),
    body: typeof item.body === 'string' ? item.body : '',
  };
}

/** A comment of a review, from `GET /pulls/{n}/comments`, of the pull request `number`. */
export function reviewCommentOf(value: unknown, number: number): ReviewCommentItem {
  const what = 'a review comment';
  const item = (value ?? {}) as Record<string, any>;
  if ((typeof item.body !== 'string' && item.body !== null) || typeof item.path !== 'string') throw unreadable(what);
  const line = item.line ?? item.original_line ?? null;
  return {
    id: id(item.id, what), number, review: item.pull_request_review_id === null || item.pull_request_review_id === undefined ? null : id(item.pull_request_review_id, what),
    inReplyTo: item.in_reply_to_id === undefined || item.in_reply_to_id === null ? null : id(item.in_reply_to_id, what), path: item.path,
    line: typeof line === 'number' && Number.isSafeInteger(line) && line > 0 ? line : null, author: accountIn(item.user, what),
    createdAt: time(item.created_at, what), updatedAt: time(item.updated_at, what), body: item.body ?? '',
  };
}

export function issueOf(value: unknown): IssueItem {
  const what = 'an issue';
  const item = (value ?? {}) as Record<string, any>;
  if (typeof item.title !== 'string' || !Array.isArray(item.labels) || !Array.isArray(item.assignees) || typeof item.state !== 'string') throw unreadable(what);
  return {
    id: id(item.id, what), number: id(item.number, what), isPull: item.pull_request !== undefined && item.pull_request !== null, title: item.title,
    body: typeof item.body === 'string' ? item.body : '', author: accountIn(item.user, what), state: item.state, updatedAt: time(item.updated_at, what),
    labels: item.labels.map((label: unknown) => (typeof label === 'string' ? label : (label as { name?: unknown })?.name)).filter((name: unknown): name is string => typeof name === 'string'),
    assignees: item.assignees.map((person: unknown) => accountIn(person, what)?.id).filter((one: unknown): one is number => typeof one === 'number'),
  };
}

/**
 * A pull request as GitHub gives it, read as its issue. GitHub gives it the same labels, assignees and author, but its own
 * id: the id of its issue comes from an event that names it. `github-contract.ts` tries this.
 */
export function pullAsIssueOf(value: unknown, issueId: number): IssueItem {
  return { ...issueOf(value), id: id(issueId, 'an issue'), isPull: true };
}

/** The head commit of a pull request. */
export function headOf(value: Record<string, unknown>): string {
  const sha = (value.head as { sha?: unknown } | undefined)?.sha;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw unreadable('a pull request');
  return sha;
}
