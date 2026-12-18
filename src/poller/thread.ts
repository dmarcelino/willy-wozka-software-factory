import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentFingerprint, type GitHub } from '../github/api.ts';
import type { Layout } from '../layout.ts';
import { isOwnComment, openAnnouncements } from '../state/comments.ts';
import { isKnownEvent } from '../state/events.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { type Ref, ticketId } from '../state/tickets.ts';
import { commentOf, issueOf } from './items.ts';
import { canStart, mayBeOwn, ownCommentId, type Who } from './rules.ts';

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

/** Something written or changed after the action by someone who cannot start work. Its text is not kept. */
export interface HeldBack {
  what: 'comment' | 'edit' | 'text';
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
  /** The action of someone who can start work that vouched for it. */
  action: { key: string; kind: 'triggered' | 'comment'; by: Person | null; at: string };
  title: string;
  text: string;
  /** Says when the title and text may not be what was vouched for. */
  textNote?: string | undefined;
  comments: VouchedComment[];
  heldBack: HeldBack[];
}

export interface Vouch {
  key: string;
  kind: 'triggered' | 'comment';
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
  const record = JSON.parse(readFileSync(path, 'utf8')) as ThreadRecord;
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
  checkStop();
  const issue = issueOf(await gitHub.issue(Number(ticket.key)));
  const comments: VouchedComment[] = [];
  const heldBack: HeldBack[] = [];
  const earlier = new Map((previous?.comments ?? []).map(comment => [`${comment.thread}#${comment.id}`, comment]));
  const numbers = new Set([Number(ticket.key), ...threadsOf(store, ticket).filter(({ tracker }) => tracker.toLowerCase() === repo.toLowerCase()).map(({ key }) => Number(key))]);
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
      } else if (comment.createdAt > action.at) {
        heldBack.push({ what: 'comment', thread: number, id: comment.id, by: person(by), at: comment.createdAt });
      } else if (comment.updatedAt > action.at) {
        const before = earlier.get(`${number}#${comment.id}`);
        if (before !== undefined) comments.push({ ...before, from: 'person' });
        heldBack.push({ what: 'edit', thread: number, id: comment.id, by: person(by), at: comment.updatedAt });
      } else {
        comments.push({ ...shown, from: 'person' });
      }
    }
    if (listed.more) heldBack.push({ what: 'comment', thread: number, at: action.at });
  }

  let { title, body: text } = issue;
  let textNote: string | undefined;
  if (previous === undefined) {
    textNote = 'The title and text are as read after the action. A change made between the action and the reading cannot be seen.';
  } else if ((previous.title !== title || previous.text !== text) && issue.updatedAt > action.at) {
    heldBack.push({ what: 'text', thread: issue.number, at: issue.updatedAt });
    ({ title, text } = previous);
  }
  const record: ThreadRecord = {
    version: 1, ticket: { tracker: ticket.tracker, key: ticket.key }, takenAt: new Date().toISOString(),
    action: { key: action.key, kind: action.kind, by: person(action.by), at: action.at },
    title, text, ...(textNote !== undefined && { textNote }), comments, heldBack,
  };
  writeRecord(recordPath(options, ticket), record);
  return record;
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
