import { GitHubError } from '../../github/api.ts';
import { adfFingerprint, markdownOf } from '../../jira/adf.ts';
import type { Jira } from '../../jira/api.ts';
import { canStartInJira, type JiraAccount, type JiraChange, type JiraComment, type JiraIssue, type JiraWho } from '../../jira/types.ts';
import type { Layout } from '../../layout.ts';
import { isOwnComment, openAnnouncements } from '../../state/comments.ts';
import { eventsOf, isKnownEvent, type RecordedEvent } from '../../state/events.ts';
import { repoIfChosen } from '../../state/repo.ts';
import type { Store } from '../../state/store.ts';
import { threadsOf } from '../../state/threads.ts';
import type { Ref } from '../../state/tickets.ts';
import { worktreesOf } from '../../state/worktrees.ts';
import { canStart, ownCommentId } from '../rules.ts';
import { byRepo, type HeldBack, isTakenFor, keptOf, type OnGitHub, type Person, type RecordedLabel, readOnGitHub, readRecord, recordPath, type RepoSide, type ThreadRecord, vouches, type VouchedComment, writeRecord } from '../thread.ts';
import { type Act, changesOf, componentChanges, type FieldChange, mayBeOwnInJira, setterOf, valueAfter, vouchedProperty, vouchedText } from './rules.ts';

// The record of a Jira ticket: docs/poller.md, "Jira". The same file as for a ticket on GitHub, with the issue from Jira and
// the pull requests from GitHub. Jira tells who changed what and when, so the record is worked out anew each time from the
// issue, its history and the ticket's events; from the record before it takes only texts that Jira no longer has.

export interface JiraRecordOptions {
  site: string;
  jira: Jira;
  store: Store;
  layout: Pick<Layout, 'tickets'>;
  who: JiraWho;
  /** The repos that the one repo of its entry has as submodules. A ticket can have pull requests there too. */
  submodules?: readonly string[] | undefined;
  /** What reads a repo on GitHub, or undefined for one that is not watched now. Throws while GitHub asked to wait. */
  gitHubOf: (repo: string) => RepoSide | undefined;
  /** Told why reading a repo failed, before the error is thrown on: which repo it was is not in the error. */
  gitHubFailed?: ((repo: string, error: GitHubError) => void) | undefined;
  /** Asked before each call. Throws when the watcher is stopped. */
  checkStop?: (() => void) | undefined;
}

/** What Jira says of an issue. */
export interface JiraThread {
  issue: JiraIssue;
  history: JiraChange[];
  comments: JiraComment[];
}

/**
 * Reads an issue by its id, each part from its own endpoint. The issue comes before its history: a change made in between is
 * then in the history, with whose it was, and never only in the value. Undefined when Jira does not show the issue.
 */
export async function readThread({ jira, checkStop = () => {} }: Pick<JiraRecordOptions, 'jira' | 'checkStop'>, issueId: string): Promise<JiraThread | undefined> {
  checkStop();
  const issue = await jira.issue(issueId);
  if (issue === undefined) return undefined;
  checkStop();
  const history = await jira.history(issueId);
  checkStop();
  return { issue, history, comments: await jira.comments(issueId) };
}

/**
 * Whether the factory posted a comment, by its id or by the text it announced. The factory posts as the developer, so the
 * text of nobody else is compared. Recognising one uses up its announcement.
 */
export function isOwnInJira(store: Store, ticket: Ref, { id, author, body, restricted }: JiraComment, who: JiraWho): boolean {
  return !restricted && author?.id === who.developer && isOwnComment(store, ticket, { id: ownCommentId(id), fingerprint: adfFingerprint(body) });
}

const personOf = (account: JiraAccount | null | undefined): Person | null => (account ? { id: account.id, login: account.name } : null);
/** GitHub's times have no milliseconds, and as text `08:00:00Z` comes after `08:00:00.500Z`. */
const inMs = (time: string): string => new Date(time).toISOString();
const later = (one: string, other: string): string => (one > other ? one : other);

/**
 * Takes the record of a Jira ticket for its last action, from what Jira says of the issue now and, when that action is
 * new, what GitHub says of its pull requests. `offset` is what Jira's clock is ahead of this machine's, in milliseconds.
 * Written only when it says something new. Undefined when nothing vouches for the ticket.
 */
export async function takeJiraRecord(options: JiraRecordOptions, ticket: Ref, { issue, history, comments: posted }: JiraThread, offset = 0): Promise<ThreadRecord | undefined> {
  const { store, who, gitHubOf } = options;
  const events = eventsOf(store, ticket).filter(vouches);
  const last = events.at(-1);
  const acts = events.flatMap(event => actOf(event, options)).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const vouchedAt = acts.filter(({ informer }) => informer === undefined).at(-1)?.at;
  if (last === undefined || vouchedAt === undefined) return undefined;
  const previous = readRecord(options, ticket);
  /** The action of the record before still counts. When it was set aside, what it vouched for does not. */
  const stands = previous !== undefined && events.some(event => isTakenFor(previous, event));
  const heldBack: HeldBack[] = [];
  const comments = jiraComments(options, ticket, posted, { acts, vouchedAt, offset, previous, stands }, heldBack);

  // The pull requests, on GitHub. For the action of the record before, nothing new of them is vouched.
  const pulls = threadsOf(store, ticket).filter(({ kind }) => kind === 'pull-request');
  // While no repo is chosen, as after a start over, those of the last one. Not those of a repo that the ticket was in
  // before: no work is done there now. The submodules of its repo belong to it.
  const repo = repoIfChosen(store, ticket) ?? pulls.at(-1)?.tracker;
  const theirs = new Set([...(repo === undefined ? [] : [repo]), ...worktreesOf(store, ticket).map(part => part.repo), ...(options.submodules ?? [])].map(name => name.toLowerCase()));
  const repos = byRepo(pulls.filter(({ tracker }) => theirs.has(tracker.toLowerCase())));
  const found: OnGitHub[] = [];
  if (repos.size === 0 || (previous !== undefined && isTakenFor(previous, last))) found.push(keptOf(previous));
  else for (const [name, numbers] of repos) {
    const side = gitHubOf(name);
    if (side === undefined) {
      found.push(keptOf(previous, name));
      continue;
    }
    const there = { gitHub: side.gitHub, who: side.who, store, layout: options.layout, repo: name, checkStop: options.checkStop };
    try {
      found.push(await readOnGitHub(there, ticket, numbers, vouchedAt.replace('.000Z', 'Z'), previous));
    } catch (error) {
      if (error instanceof GitHubError) options.gitHubFailed?.(name, error);
      throw error;
    }
  }
  comments.push(...found.flatMap(one => one.comments));
  heldBack.push(...found.flatMap(one => one.heldBack));
  const [reviews, reviewComments] = [found.flatMap(one => one.reviews), found.flatMap(one => one.reviewComments)];

  const titles = changesOf(history, 'summary');
  const texts = changesOf(history, 'description');
  const [title, text] = [vouchedText(titles, acts, who), vouchedText(texts, acts, who)];
  const unvouched = [...titles.slice(title), ...texts.slice(text)].sort((a, b) => (a.at < b.at ? -1 : 1)).at(-1);
  if (unvouched !== undefined) heldBack.push({ what: 'text', thread: ticket.key, by: personOf(unvouched.by), at: unvouched.at });
  const types = changesOf(history, 'issuetype');
  const components = componentChanges(issue.components, history);

  const record: ThreadRecord = {
    version: 3, ticket: { tracker: ticket.tracker, key: ticket.key }, takenAt: new Date().toISOString(),
    action: { key: last.key, kind: last.kind === 'triggered' ? 'triggered' : last.kind === 'review' ? 'review' : 'comment', by: actorOf(last, { issue, history, comments: posted }, [...comments, ...reviews]), at: last.happenedAt, tracker: last.tracker },
    vouchedAt, title: valueAfter(titles, title, issue.summary), ...textAfter(texts, text, issue.description, previous), comments, heldBack,
    labels: stands && previous.labels !== undefined && previous.vouchedAt === vouchedAt ? previous.labels : jiraLabels(issue, history, who),
    pullRequest: false, reviews, reviewComments,
    type: valueAfter(types, vouchedProperty(types, acts, who), issue.type), components: valueAfter(components, vouchedProperty(components, acts, who), issue.components),
  };
  if (previous === undefined || JSON.stringify({ ...previous, takenAt: '' }) !== JSON.stringify({ ...record, takenAt: '' })) writeRecord(recordPath(options, ticket), record);
  return record;
}

/** What an event vouches for. A colleague's review vouches for itself only, which `reviewsOf` sees by its event. */
function actOf({ tracker, kind, actor, account, happenedAt }: RecordedEvent, { site, who, gitHubOf }: JiraRecordOptions): Act[] {
  const at = inMs(happenedAt);
  if (tracker !== site) return kind !== 'review' || (actor !== null && canStart(gitHubOf(tracker)?.who ?? { developer: 0, people: new Set() }, { id: actor })) ? [{ at }] : [];
  // Only someone who can start work triggers. A comment of anybody else was recorded as the answer of someone who can inform.
  if (kind === 'triggered' || account === who.developer || (account !== undefined && who.people.has(account))) return [{ at }];
  return account === undefined ? [] : [{ at, informer: account }];
}

/** The name of who did an event, as far as what was read shows it: the state store has only the id. */
function actorOf({ actor, account, tracker }: RecordedEvent, { issue, history, comments }: JiraThread, read: readonly { by: Person | null }[]): Person | null {
  if (tracker.includes('/')) return actor === null ? null : (read.find(({ by }) => by?.id === actor)?.by ?? { id: actor });
  if (account === undefined) return null;
  const known = [...comments.map(({ author }) => author), ...history.map(({ author }) => author), issue.creator].find(one => one?.id === account);
  return known ? personOf(known) : { id: account };
}

interface Vouched {
  acts: readonly Act[];
  vouchedAt: string;
  offset: number;
  previous: ThreadRecord | undefined;
  stands: boolean;
}

/**
 * The vouched comments of the issue, marked. One that was changed after the last action counts by who changed it last. An
 * answer of someone who can inform vouches for what they wrote themselves until then. A restricted comment is not there.
 */
function jiraComments({ store, site, who }: JiraRecordOptions, ticket: Ref, posted: readonly JiraComment[], { acts, vouchedAt, offset, previous, stands }: Vouched, heldBack: HeldBack[]): VouchedComment[] {
  const comments: VouchedComment[] = [];
  const shown = posted.filter(({ restricted }) => !restricted);
  const own = new Set(shown.filter(comment => isOwnInJira(store, ticket, comment, who)).map(({ id }) => id));
  const announced = openAnnouncements(store, ticket).map(at => Date.parse(at) + offset);
  const informed = new Map<string, string>();
  for (const { at, informer } of acts) if (informer !== undefined) informed.set(informer, later(at, informed.get(informer) ?? ''));
  const earlier = new Map((previous?.comments ?? []).filter(({ thread, updatedAt }) => typeof thread === 'string' && (stands || updatedAt <= vouchedAt)).map(comment => [comment.id, comment]));
  for (const comment of shown) {
    const { id, author, createdAt, updatedAt } = comment;
    const unsure = !own.has(id) && !isKnownEvent(store, site, ownCommentId(id)) && mayBeOwnInJira(comment, who, announced);
    const from = own.has(id) ? 'factory' : author?.type === 'app' ? 'bot' : unsure ? 'unsure' : 'person';
    const edited = updatedAt > createdAt;
    const writer = edited ? comment.updatedBy : author;
    const theirs = writer !== null && writer.id === author?.id;
    if (updatedAt <= vouchedAt || canStartInJira(who, writer) || (theirs && (from !== 'person' || updatedAt <= (informed.get(writer.id) ?? '')))) {
      comments.push({ thread: ticket.key, id, by: personOf(author), from, createdAt, updatedAt, text: markdownOf(comment.body) });
      continue;
    }
    const before = edited ? earlier.get(id) : undefined;
    if (before !== undefined) comments.push(before);
    // Known from before, or written by someone who counts: what is held back is the change.
    const change = edited && (before !== undefined || createdAt <= vouchedAt || canStartInJira(who, author));
    heldBack.push({ what: change ? 'edit' : 'comment', thread: ticket.key, id, by: personOf(change ? writer : author), at: change ? updatedAt : createdAt });
  }
  return comments;
}

/** Each label on the issue, with whether someone who can start work added it last. */
export const jiraLabels = ({ labels, creator, created }: Pick<JiraIssue, 'labels' | 'creator' | 'created'>, history: readonly JiraChange[], who: JiraWho): RecordedLabel[] =>
  labels.map(name => ({ name, byStarter: canStartInJira(who, setterOf({ label: name }, labels, creator, created, history)?.by) }));

/** The description after that many of its changes. Jira keeps an older one only in its plain form, so the record before is better. */
function textAfter(changes: readonly FieldChange[], vouched: number, current: unknown, previous: ThreadRecord | undefined): Pick<ThreadRecord, 'text' | 'textNote' | 'textChange'> {
  const textChange = changes[vouched - 1]?.id ?? null;
  if (vouched === changes.length) return { text: markdownOf(current), textChange };
  if (previous?.textChange === textChange) return { text: previous.text, ...(previous.textNote !== undefined && { textNote: previous.textNote }), textChange };
  return { text: changes[vouched]!.before, textNote: "The text is the one from before a change by someone who cannot start work. It is in the plain form of Jira's history, so parts such as tables and links can look different.", textChange };
}
