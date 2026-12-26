import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree, type WorktreeRecord } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone, type CloneOptions } from '../worktree/clone.ts';
import { deleteFolder, inFolders, waitingMerge } from '../worktree/worktrees.ts';
import { findPull } from './records.ts';

// The instruction files of agents on a pull request ticket: docs/sandboxes.md, "Instruction files of a pull request".
// While an agent works on a pull request the factory did not open, they hold what the base branch holds, so that the
// branch cannot tell the agent what to do. The host swaps them while the sandbox is stopped, and puts the branch's
// versions back from its own git afterwards. Nothing here follows a link or runs a program of the repo.

/**
 * The files that tell an agent what to do, Claude Code or Codex: these names in any folder, and these at the root only. Of
 * any spelling. All of them for both agents: a link in `.claude/skills/` can lead into `.agents/`.
 */
export const INSTRUCTION_FILES = {
  anyFolder: ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'CLAUDE.local.md', 'WOZKA.md'],
  root: ['.claude/', '.codex/', '.agents/', '.mcp.json'],
} as const;

const ANY_FOLDER = INSTRUCTION_FILES.anyFolder.map(name => name.toLowerCase());
const ROOT_FILES = ['.mcp.json'];
const ROOT_FOLDERS = ['.claude', '.codex', '.agents'];

/** Whether a path of the worktree is, or is in, an instruction file of agents. Of any spelling, as the disk of a Mac takes them. */
export function isInstructionPath(name: string): boolean {
  const lower = name.toLowerCase();
  const top = lower.split('/')[0]!;
  return ANY_FOLDER.includes(lower.slice(lower.lastIndexOf('/') + 1)) || ROOT_FILES.includes(lower) || ROOT_FOLDERS.includes(top);
}

/** How git is asked for them in a worktree: by its own patterns, in any spelling. */
const PATHSPECS = [...ANY_FOLDER.map(name => `:(glob,icase)**/${name}`), ...[...ROOT_FILES, ...ROOT_FOLDERS].map(name => `:(icase)${name}`)];

export interface InstructionOptions extends CloneOptions {
  layout: Pick<Layout, 'repos' | 'worktrees' | 'tmp' | 'credentials'>;
  store: Store;
}

/** What the worktree held in those places after the swap: each path with its content, by a fingerprint. */
export interface Swapped {
  fingerprints: ReadonlyMap<string, string>;
}

/** Where a ticket's instruction files are swapped: only a pull request ticket with a worktree that is complete. */
interface Swap {
  clone: Clone;
  folder: string;
  known: WorktreeRecord;
  base: string;
  /** The commit whose files the worktree holds: the branch's last one, or the merge that waits for its commit. */
  head: string;
  /** The files of a merge that waits and that conflict. */
  conflicts: readonly string[];
}

async function swapOf(options: InstructionOptions, ticket: Ref): Promise<Swap | undefined> {
  const pull = findPull(options.store, ticket);
  const known = findWorktree(options.store, ticket);
  if (pull === undefined || known === undefined || (known.state !== 'ready' && known.state !== 'merging')) return undefined;
  const folder = join(options.layout.worktrees, known.folder);
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) return undefined;
  // Not stopped by the signal of a step: the restore after an agent step that was ended has to happen all the same.
  const clone = Clone.reader(options.layout, known.repo, { ...options, signal: undefined });
  const merge = await waitingMerge(clone, known);
  const head = merge?.merged ?? (await clone.commitOf(`refs/heads/${known.branch}`));
  return { clone, folder, known, base: pull.base, head, conflicts: merge?.files ?? [] };
}

/**
 * Before an agent step of a pull request ticket, with its sandbox stopped: removes the instruction files from the
 * worktree, and writes the base branch's versions in their place. Returns what is there then, or undefined for a ticket
 * that is no pull request. Throws before anything changes when one of them is part of a conflict that waits for its
 * commit: the branch's version is then not one file, and the agent may not see the branch's.
 */
export async function swapInstructions(options: InstructionOptions, ticket: Ref): Promise<Swapped | undefined> {
  const swap = await swapOf(options, ticket);
  if (swap === undefined) return undefined;
  const conflicting = swap.conflicts.filter(isInstructionPath);
  if (conflicting.length > 0) {
    throw new Error(
      `A merge of the base branch left a conflict in ${conflicting.map(visibleName).join(', ')}. On a pull request, agents read the base branch's instruction files and never the branch's, ` +
        'so no agent can resolve this conflict. A person has to resolve it on the branch. Nothing was started.'
    );
  }
  const base = await swap.clone.fetched(swap.base);
  await replace(options, swap, base);
  return { fingerprints: fingerprintsOf(swap.folder, await onDisk(swap)) };
}

/** What the restore found: the paths an agent changed since the swap, or that were not the branch's when nobody swapped. */
export interface Restored {
  changed: string[];
  /** Whether a file was put back or removed. */
  restored: boolean;
}

/**
 * With the sandbox stopped: puts the branch's versions of the instruction files back from the factory's git, and removes
 * every other file in their places. `swapped` is what the swap before the step left: the paths that differ from it are
 * those an agent changed. Without it, as after a kill between the two halves, the paths that differed from the branch.
 * Does nothing for a ticket that is no pull request, and nothing when the worktree holds the branch's versions already.
 */
export async function restoreInstructions(options: InstructionOptions, ticket: Ref, swapped?: Swapped): Promise<Restored> {
  const swap = await swapOf(options, ticket);
  if (swap === undefined) return { changed: [], restored: false };
  const now = fingerprintsOf(swap.folder, await onDisk(swap));
  const names = await namesIn(swap.clone, swap.head);
  const wanted = await written(options, swap.clone, swap.head, names, dir => fingerprintsOf(dir, names));
  // A file of a conflict that waits stays as the merge left it: the step before refused to start.
  const differs = [...new Set([...now.keys(), ...wanted.keys()])].filter(name => !isConflict(swap, name) && now.get(name) !== wanted.get(name));
  const changed = swapped === undefined ? differs : [...new Set([...now.keys(), ...swapped.fingerprints.keys()])].filter(name => now.get(name) !== swapped.fingerprints.get(name));
  if (differs.length > 0) await replace(options, swap, swap.head);
  return { changed: changed.sort(), restored: differs.length > 0 };
}

const isConflict = ({ conflicts }: Swap, name: string) => conflicts.some(file => file.toLowerCase() === name.toLowerCase());

/** Removes every instruction file from the worktree and writes those of `commit` in their places. */
async function replace(options: InstructionOptions, swap: Swap, commit: string): Promise<void> {
  const { folder } = swap;
  const keep = (name: string) => isConflict(swap, name);
  // The folders at the root as a whole, also what git does not see in them, unless a conflict waits in one. Each by its
  // name: a link is removed as a link.
  for (const name of readdirSync(folder)) {
    const lower = name.toLowerCase();
    const waits = swap.conflicts.some(file => file.toLowerCase().startsWith(`${lower}/`));
    if ((ROOT_FOLDERS.includes(lower) || ROOT_FILES.includes(lower)) && !keep(name) && !waits) await deleteFolder(join(folder, name));
  }
  for (const name of await onDisk(swap)) {
    if (keep(name) || !inFolders(folder, name)) continue;
    const found = lstatSync(join(folder, name), { throwIfNoEntry: false });
    if (found !== undefined && !found.isDirectory()) unlinkSync(join(folder, name));
  }
  const names = (await namesIn(swap.clone, commit)).filter(name => !keep(name));
  await written(options, swap.clone, commit, names, dir => {
    for (const name of names) place(dir, folder, name);
  });
}

/**
 * Moves one file that git wrote into `from` to the same place in the worktree. Makes the folders on the way, and goes
 * through none that is a link or a file: then the file is left out, as git would not see it there either.
 */
function place(from: string, folder: string, name: string): void {
  const parts = name.split('/');
  for (let i = 1; i < parts.length; i++) {
    const path = join(folder, ...parts.slice(0, i));
    const found = lstatSync(path, { throwIfNoEntry: false });
    if (found === undefined) mkdirSync(path, { mode: 0o755 });
    else if (!found.isDirectory()) return;
  }
  const to = join(folder, name);
  const found = lstatSync(to, { throwIfNoEntry: false });
  if (found?.isDirectory() === true) return;
  if (found !== undefined) unlinkSync(to);
  // A rename replaces a link put there meanwhile, and never writes through it.
  renameSync(join(from, name), to);
}

/** Lets git write some files of a commit into a new folder, as a worktree has them, and hands the folder to `use`. */
async function written<T>(options: InstructionOptions, clone: Clone, commit: string, names: readonly string[], use: (dir: string) => T): Promise<T> {
  mkdirSync(options.layout.tmp, { recursive: true, mode: 0o700 });
  const dir = join(options.layout.tmp, `instructions-${randomBytes(6).toString('hex')}`);
  try {
    if (names.length > 0) await clone.writeFiles(commit, names, dir);
    else mkdirSync(dir, { mode: 0o700 });
    return use(dir);
  } finally {
    await deleteFolder(dir);
  }
}

/** The instruction files of a commit, from the factory's git. */
async function namesIn(clone: Clone, commit: string): Promise<string[]> {
  const names = (await clone.git.text(['ls-tree', '-r', '-z', '--name-only', commit])).split('\0');
  return names.filter(name => name !== '' && isInstructionPath(name));
}

/**
 * The instruction files that git finds in the worktree: those it keeps, and every other, also those the repo ignores.
 * None behind a link, and none in a repo an agent made in a folder.
 */
async function onDisk({ clone, folder }: Swap): Promise<string[]> {
  const listed = await clone.worktree(folder).text(['ls-files', '-z', '--cached', '--others', '--', ...PATHSPECS], { exactNames: true });
  return [...new Set(listed.split('\0'))].filter(name => name !== '' && !name.endsWith('/') && isInstructionPath(name));
}

/** What each path holds: a file by its content, a link by where it leads. Missing paths are left out. */
function fingerprintsOf(folder: string, names: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of names) {
    if (!inFolders(folder, name)) continue;
    const path = join(folder, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat === undefined || stat.isDirectory()) continue;
    const content = stat.isSymbolicLink() ? `link ${readlinkSync(path)}` : `file ${stat.mode & 0o111 ? 'x' : '-'} ${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
    found.set(name, content);
  }
  return found;
}
