import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import { assertConfirmed, readRecord, type ThreadRecord } from '../poller/thread.ts';
import { isTerminalTicket } from '../spec/developer.ts';
import { type RoutedBy, routedRun } from '../state/runs.ts';
import { isJiraTicket } from '../state/jira.ts';
import { repoOf } from '../state/repo.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { type PartRecord, worktreesOf } from '../state/worktrees.ts';
import { Clone } from '../worktree/clone.ts';
import { capped, commentOf, type InputComment } from '../triage/input.ts';

// What the factory gives the agents of a run for work: docs/workflows.md. Files in `.wozka/in/` of the ticket's
// worktree, written while nothing runs in its sandbox. The factory never reads them back, and they are never committed.

/** Where the factory's input is, from the root of the worktree. */
export const IN = '.wozka/in';
export const TICKET_FILE = 'ticket.json';
export const CHANGE_FILE = 'change.diff';
export const CONFLICT_FILE = 'conflict.json';
export const REPOS_FILE = 'repos.json';
/** Only there when the run is continued. */
export const CONTINUED_FILE = 'continued.json';

export interface WorkInput {
  /** `number` for an issue or a pull request on GitHub, `key` for an issue in Jira, such as `PLAT-7`. The other one is null. */
  ticket: { repo: string; number: number | null; key: string | null };
  title: string;
  text: string;
  comments: InputComment[];
  /** How many comments or edits are held back, because nobody who can start work vouched for them. */
  heldBack: number;
  /** What was left out or cut, and when the title and text may not be what was vouched for. */
  notes: string[];
  /** The workflow that runs, and how triage chose it, when it did. */
  workflow: { name: string; by: RoutedBy | null };
}

/** The input of a run for work from the ticket's vouched record, with the caps of triage. Throws for a record whose text waits for a confirmation. */
export function workInput(record: ThreadRecord, repo: string, workflow: WorkInput['workflow']): WorkInput {
  assertConfirmed(record);
  return capped({
    ticket: { repo, ...(isJiraTicket(record.ticket) ? { number: null, key: record.ticket.key } : { number: Number(record.ticket.key), key: null }) },
    title: record.title,
    text: record.text,
    comments: record.comments.map(commentOf),
    heldBack: record.heldBack.length,
    notes: record.textNote === undefined ? [] : [record.textNote],
    workflow,
  });
}

/**
 * Empties `.wozka/in/` of the worktree and writes the ticket into it, for a run of `workflow`. Throws when the ticket has
 * no vouched record, or one whose text waits for a confirmation. A developer's spec from the terminal has no ticket text: its folder is only emptied, so that no
 * `ticket.json` is there, also not one written in the worktree before, and the spec is the whole request. With
 * `continuing`, `continued.json` says that an earlier run was cut off, whatever ended it. Nothing may run in the
 * ticket's sandbox meanwhile.
 */
export function prepareWork(options: { store: Store; layout: Pick<Layout, 'tickets'> }, ticket: Ref, folder: string, workflow: string, { continuing = false } = {}): void {
  const writeContinued = () => void (continuing && writeInputFile(folder, CONTINUED_FILE, `${JSON.stringify({ workflow }, null, 2)}\n`));
  if (isTerminalTicket(ticket)) {
    clearInput(folder);
    return writeContinued();
  }
  const record = readRecord(options, ticket);
  if (record === undefined) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has no vouched record, so its agent would have nothing to read. Nothing was started.`);
  const routed = routedRun(options.store, ticket);
  const input = workInput(record, repoOf(options.store, ticket), { name: workflow, by: routed?.routedTo === workflow ? routed.routedBy : null });
  clearInput(folder);
  writeInputFile(folder, TICKET_FILE, `${JSON.stringify(input, null, 2)}\n`);
  writeContinued();
}

/** What the agent of a ticket with several repos is told of them: design decision 8 of superprojects. */
export interface ReposInput {
  /** The superproject first, in the folder `.`. */
  repos: { repo: string; folder: string; mayChange: boolean }[];
  /** The folders of submodules whose code is not there. */
  empty: string[];
}

export const reposInput = (parts: readonly Pick<PartRecord, 'repo' | 'path' | 'readOnly'>[], empty: readonly string[]): ReposInput => ({
  repos: parts.map(({ repo, path, readOnly }) => ({ repo, folder: path === '' ? '.' : path, mayChange: !readOnly })),
  empty: [...empty],
});

/** Writes `.wozka/in/repos.json` before a run of a ticket with several repos, after what `prepareWork` wrote. For another it writes nothing. */
export async function writeRepos(options: { store: Store; layout: Layout }, ticket: Ref, folder: string): Promise<void> {
  const parts = worktreesOf(options.store, ticket);
  if (parts.length < 2) return;
  // From the index of the worktree, which is in the factory's clone.
  const index = await Clone.reader(options.layout, parts[0]!.repo).worktree(folder).text(['ls-files', '--stage', '-z']);
  const all = index.split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1));
  writeInputFile(folder, REPOS_FILE, `${JSON.stringify(reposInput(parts, all.filter(path => !parts.some(part => part.path === path))), null, 2)}\n`);
}

/** Makes `.wozka/in/` a real and empty folder of the worktree. A link or a file in the place of a folder is removed, never followed. */
export function clearInput(folder: string): void {
  const dir = inputFolder(folder);
  // Each entry by its name: a link is removed as a link.
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
}

/** Writes one file into `.wozka/in/`, in the place of one that is there, without following a link. */
export function writeInputFile(folder: string, name: string, content: string): void {
  if (name === '' || name === '.' || name === '..' || /[/\0]/.test(name)) throw new Error(`"${name}" is no name of a file directly in ${IN}/`);
  const dir = inputFolder(folder);
  const path = join(dir, name);
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) rmSync(path, { recursive: true, force: true });
  // Exclusive and without following: a link put there meanwhile is refused, not followed.
  const file = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    if (!fstatSync(file).isFile()) throw new Error(`${path} is not a plain file, so nothing was written`);
    writeSync(file, content);
  } finally {
    closeSync(file);
  }
  assertFolder(dir);
}

/** Removes one file from `.wozka/in/`, whatever is in its place. A link on the way is removed as a link, and never followed. */
export function removeInputFile(folder: string, name: string): void {
  const [outer, dir] = [join(folder, '.wozka'), join(folder, IN)];
  for (const path of [outer, dir]) {
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) return;
    // What the link led to would be read in the place of the input.
    if (!found.isDirectory()) return unlinkSync(path);
  }
  rmSync(join(dir, name), { recursive: true, force: true });
}

/** `.wozka/in/` as a real folder, each part checked before it is used, with no link followed. */
function inputFolder(folder: string): string {
  let dir = folder;
  for (const part of ['.wozka', 'in']) {
    dir = join(dir, part);
    const found = lstatSync(dir, { throwIfNoEntry: false });
    if (found?.isDirectory() !== true) {
      // A link or a file is removed by its name: what a link led to stays as it was.
      if (found !== undefined) unlinkSync(dir);
      mkdirSync(dir, { mode: 0o755 });
    }
    assertFolder(dir);
  }
  return dir;
}

function assertFolder(dir: string): void {
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) throw new Error(`${dir} is no folder of the worktree any more, so nothing was written`);
}
