import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { exec, SYSTEM_PATH } from '../exec.ts';
import type { Author, Git } from '../git.ts';
import type { Layout } from '../layout.ts';
import { Outgoing } from '../outgoing/text.ts';
import { issueOf } from '../state/jira.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { assertBranchFree, findWorktree, forgetWorktree, recordWorktree, setWorktreeState, type WorktreeRecord } from '../state/worktrees.ts';
import { forkBranchOf } from '../pull/records.ts';
import { Clone, type CloneOptions, isOfTicket } from './clone.ts';
import { checkedRepo, newBranch, ticketFolder } from './names.ts';

/** The points at which a test can interrupt a call. */
export type Step =
  | 'recorded' | 'added' | 'ready'
  | 'merged' | 'updating' | 'moved' | 'updated'
  | 'merge kept' | 'merging' | 'conflict written' | 'merge undone'
  | 'removing' | 'folder gone' | 'data gone' | 'branch gone'
  | 'followed';

export interface WorktreeOptions extends CloneOptions {
  layout: Pick<Layout, 'repos' | 'worktrees'>;
  store: Store;
  onStep?: ((step: Step) => void) | undefined;
}

export interface Wanted {
  repo: string;
  /** The title of the ticket. Only a new worktree uses it, for the name of its branch. */
  title: string;
  /** The branch to start from and to stay up to date with. By default the repo's default branch. */
  base?: string | undefined;
  /** An existing branch of the repo to work on, in place of a new one. With `follow`, the worktree's own branch. */
  branch?: string | undefined;
  /**
   * For a pull request: the ref of GitHub to start from, and to follow at the start of each run. `refs/heads/<branch>` for
   * a branch of the repo, or `refs/pull/<n>/head` for a fork's pull request, whose worktree is then on `wozka/pr-<n>`.
   */
  follow?: string | undefined;
  /**
   * For a developer's spec: the commit a new worktree starts from, on a new branch of the factory's own, and the ref of
   * GitHub it is fetched from. The commit itself is fetched when the ref no longer holds it. Not with `branch` or
   * `follow`, and nothing is followed later: the branch is the factory's. The ref's own branch is never checked out.
   */
  start?: Start | undefined;
  /** The run is continued: its own commits and files stay, so the branch is not followed this time. */
  continuing?: boolean | undefined;
}

export interface Start {
  /** `refs/heads/<branch>` for a branch of the repo, or `refs/pull/<n>/head` for a fork's pull request. */
  ref: string;
  /** The full id of the commit. */
  commit: string;
}

export interface Worktree {
  /** The full path of its folder. */
  folder: string;
  branch: string;
  base: string;
  /** The latest commit of the base branch the factory has fetched. */
  baseCommit: string;
  /** This call finished an update that was interrupted, so the files are not what they were last tested with. */
  updated: boolean;
  /**
   * The commits that following the pull request's branch dropped, newest first: commits of an earlier run that GitHub
   * does not have. Only when there were some.
   */
  dropped?: string[] | undefined;
}

export type UpdateResult =
  | { result: 'current' | 'updated' }
  /**
   * `updated` as in `Worktree`. Without `leaveConflict` the conflict itself changed nothing. With it, `waiting` is true:
   * the merged files are in the worktree, and the merge waits for its commit.
   */
  | { result: 'conflict'; files: string[]; updated: boolean; waiting?: boolean };

export interface UpdateOptions {
  /** On a conflict, leave the merged files with their conflict markers in the worktree, for an agent to resolve. */
  leaveConflict?: boolean | undefined;
}

/** A merge with a conflict that waits for its commit: docs/worktrees.md. */
export interface WaitingMerge {
  /** The branch's last commit when the merge was made. */
  ours: string;
  /** The commit of the base branch that is merged. */
  theirs: string;
  /** A commit of the files as merged, with their markers, whose parents are the two above. Never on a branch. */
  merged: string;
  /** The conflicting files, as git finds them again from the two commits. */
  files: string[];
}

/**
 * Returns the worktree of a recorded ticket with everything in it, or makes it when there is none. Every
 * run begins with this call, because it also finishes what was interrupted.
 */
export async function ensureWorktree(options: WorktreeOptions, ticket: Ref, wanted: Wanted): Promise<Worktree> {
  const { layout, store } = options;
  const repo = checkedRepo(wanted.repo);
  const folder = ticketFolder(ticket);
  if (wanted.start !== undefined && (wanted.branch !== undefined || wanted.follow !== undefined)) {
    throw new Error('A worktree that starts from a commit is on a new branch of the factory\'s, so it cannot also work on a branch or follow one. Nothing was changed.');
  }
  // Before anything is made for a ticket that is not recorded, or for one that works on another repo.
  assertSame(ticket, findWorktree(store, ticket), wanted);
  return await Clone.use(layout, repo, options, async clone => {
    const known = findWorktree(store, ticket);
    assertSame(ticket, known, wanted);
    if (known?.state === 'removing') throw beingRemoved(ticket);
    if (known?.state === 'creating') await undoCreation(options, clone, ticket, known);
    else if (known !== undefined) {
      const path = existingFolder(options, ticket, known);
      const updated = known.state === 'updating';
      if (updated) await finishUpdate(options, clone, ticket, known);
      // A run that ended while a merge waited: its files go back to the branch's last commit, and the next update merges again.
      if (known.state === 'merging') await undoMerge(options, clone, ticket, known);
      const dropped = wanted.follow === undefined || wanted.continuing === true ? [] : await follow(options, clone, ticket, known, wanted.follow);
      return { folder: path, branch: known.branch, base: known.base, baseCommit: await clone.fetched(known.base), updated, ...(dropped.length > 0 && { dropped }) };
    }
    return await create(options, clone, ticket, folder, wanted);
  });
}

/**
 * Merges the latest commit of the base branch into the ticket's branch. A conflict changes nothing, unless
 * `leaveConflict` asks for it to be left in the worktree. No program may be running in the ticket's sandbox.
 */
export async function updateWorktree(options: WorktreeOptions, ticket: Ref, author: Author, { leaveConflict = false }: UpdateOptions = {}): Promise<UpdateResult> {
  const { layout, store, onStep } = options;
  const { repo } = recorded(ticket, findWorktree(store, ticket));
  return await Clone.use(layout, repo, options, async clone => {
    const known = recorded(ticket, findWorktree(store, ticket));
    assertIn(clone, ticket, known);
    if (known.state === 'removing') throw beingRemoved(ticket);
    if (known.state === 'creating') {
      await undoCreation(options, clone, ticket, known);
      throw noWorktree(ticket);
    }
    if (known.state === 'merging') throw mergeWaits(ticket, 'it was not updated again');
    const folder = existingFolder(options, ticket, known);
    const { branch, base } = known;
    // An interrupted update is continued from its commit, and finished last. When something fails before
    // that, the next call still knows that the files have to change.
    const interrupted = known.state === 'updating';
    if (!interrupted) {
      const worktree = clone.worktree(folder);
      await assertOnBranch(worktree, folder, branch);
      const changes = await changesIn(worktree, folder);
      if (changes.length > 0) throw new Error(`${folder} has changes that are not committed, so it was not updated:\n${changes.join('\n')}`);
    }

    await clone.fetch(base);
    const [ours, theirs] = [await clone.commitOf(interrupted ? pendingUpdate(known) : `refs/heads/${branch}`), await clone.fetched(base)];
    const contained = await clone.git.run(['merge-base', '--is-ancestor', theirs, ours], { accept: [0, 1] });
    if (contained.code === 0) {
      if (interrupted) await finishUpdate(options, clone, ticket, known);
      return { result: interrupted ? 'updated' : 'current' };
    }

    const message = mergeMessage(store, ticket, base, branch);
    // In the clone and not in the worktree. The rules for merging come from the commit, not from a file there.
    const merge = await clone.git.run(
      ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', ours, theirs],
      { accept: [0, 1], attributesFrom: ours }
    );
    const [tree, ...files] = merge.stdout.split('\0').filter(part => part !== '');
    if (merge.code === 1) {
      if (interrupted) await finishUpdate(options, clone, ticket, known);
      if (!leaveConflict) return { result: 'conflict', files, updated: interrupted };
      // `ours` is the branch's last commit by now, also after a finished update.
      await leave(options, clone, ticket, known, { mine: ours, theirs, tree: tree!, author, message });
      return { result: 'conflict', files, updated: interrupted, waiting: true };
    }
    const commit = (await clone.git.text(['commit-tree', tree!, '-p', ours, '-p', theirs, '-m', message], { author })).trim();
    await clone.assertNamesFit(commit);
    await clone.fetchLfs(commit);
    await clone.git.text(['update-ref', pendingUpdate(known), commit]);
    onStep?.('merged');
    setWorktreeState(store, ticket, 'updating');
    onStep?.('updating');
    await finishUpdate(options, clone, ticket, known);
    return { result: 'updated' };
  });
}

/**
 * Removes the worktree of a ticket with its local branch and whatever was not committed or pushed. Does
 * nothing when there is none. The ticket's sandbox has to be gone.
 */
export async function removeWorktree(options: WorktreeOptions, ticket: Ref): Promise<void> {
  const { layout, store, onStep } = options;
  const first = findWorktree(store, ticket);
  if (first === undefined) return;
  await Clone.use(layout, first.repo, options, async clone => {
    const known = findWorktree(store, ticket);
    if (known === undefined) return;
    assertIn(clone, ticket, known);
    setWorktreeState(store, ticket, 'removing');
    onStep?.('removing');
    await deleteAll(options, clone, ticket, known);
  });
}

async function create(options: WorktreeOptions, clone: Clone, ticket: Ref, folder: string, wanted: Wanted): Promise<Worktree> {
  const { layout, store, onStep } = options;
  const { repo } = clone;
  const branch = wanted.branch ?? newBranch(ticket.key, wanted.title);
  if (wanted.follow !== undefined) assertFollows(branch, wanted.follow, wanted.branch !== undefined);
  // A fork's pull request has no branch in the repo: its head is only at `refs/pull/<n>/head`.
  const fork = wanted.follow?.startsWith('refs/pull/') === true;
  for (const name of [branch, ...(wanted.base === undefined ? [] : [wanted.base])]) await checkBranchName(clone, name);

  const path = join(layout.worktrees, folder);
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error(`${path} is there already, but the factory has no record of it. It was left as it is. Move it away to work on this ticket.`);
  }

  // Before it is recorded: undoing a creation deletes the folder and the branch.
  assertBranchFree(store, repo, branch);
  const inClone = await clone.branches();
  const taken = inClone.find(name => clash(name, branch));
  if (taken?.toLowerCase() === branch.toLowerCase()) {
    throw new Error(`The factory's clone of ${repo} has a branch ${branch} already, but no record of it. It was left as it is.`);
  }
  if (taken !== undefined) {
    throw new Error(`Git cannot keep the branches ${branch} and ${taken} side by side, and the factory's clone of ${repo} has ${taken}. Remove the worktree on it first.`);
  }

  const { main, names } = await clone.remoteBranches(...[wanted.base, fork ? undefined : wanted.branch].filter(name => name !== undefined));
  const base = wanted.base ?? main;
  if (base === undefined) throw new Error(`${repo} has no default branch. It may be empty.`);
  if (wanted.base !== undefined && !names.includes(base)) throw new Error(`${repo} has no branch ${base} to start from`);
  if (wanted.branch === undefined) {
    const left = [...names, ...inClone].find(name => isOfTicket(name, ticket.key));
    if (left !== undefined) {
      // Two trackers can use the same key.
      assertBranchFree(store, repo, left);
      throw new Error(`${repo} has a branch ${left} already, but the factory has no record of it. It was left as it is. Delete or rename it to work on this ticket.`);
    }
  } else if (!fork) {
    if (branch.toLowerCase() === base.toLowerCase()) throw new Error(`${branch} is the base branch of ${repo}, so no ticket can work on it`);
    if (!names.includes(branch)) throw new Error(`${repo} has no branch ${branch}`);
  }

  await clone.fetch(...new Set([base, ...(fork ? [] : [wanted.branch ?? base])]));
  if (fork) await clone.fetchRef(wanted.follow!);
  // A developer's spec: the commit that was checked, whatever its ref holds now. Its branch stays a tracking ref of the clone.
  if (wanted.start !== undefined) await clone.fetchCommit(wanted.start.ref, wanted.start.commit);
  const start = wanted.start?.commit ?? (fork ? await clone.fetchedRef(wanted.follow!) : await clone.fetched(wanted.branch ?? base));
  await clone.assertNamesFit(start);
  await clone.fetchLfs(start);

  // A branch the ticket started from is someone else's: the close never deletes it on GitHub.
  recordWorktree(store, ticket, { repo, branch, base, folder, ownBranch: wanted.branch === undefined });
  const known = recorded(ticket, findWorktree(store, ticket));
  try {
    onStep?.('recorded');
    // Locked, or git would drop its data on the worktree some time after an agent has deleted the .git file.
    await clone.git.text(['worktree', 'add', '--quiet', '--lock', '-b', branch, path, start]);
    // The branch holds the spec's commit now: the ref that kept it until then would only build up in the clone.
    if (wanted.start !== undefined) await clone.deleteRef(`refs/wozka/commits/${wanted.start.commit}`);
    onStep?.('added');
    setWorktreeState(store, ticket, 'ready');
    onStep?.('ready');
  } catch (error) {
    await undoCreation(options, clone, ticket, known);
    throw error;
  }
  return { folder: path, branch, base, baseCommit: await clone.fetched(base), updated: false };
}

/** Git's own message, with the ticket's issue in Jira on its last line as any commit of it has: docs/jira.md. */
function mergeMessage(store: Store, ticket: Ref, base: string, branch: string): string {
  const message = `Merge branch '${base}' into ${branch}`;
  const key = issueOf(store, ticket)?.key;
  return key === undefined ? message : Outgoing.message(message, key).text;
}

/**
 * Keeps the merged files as a commit under a ref of the factory's, and then writes them into the worktree without moving
 * the branch. The index holds the merged files, so that what an agent changes after them is what differs from the index,
 * and every file of the merge reaches its commit: also one that the repo ignores but keeps, and a submodule's commit.
 */
async function leave(
  options: WorktreeOptions,
  clone: Clone,
  ticket: Ref,
  known: WorktreeRecord,
  { mine, theirs, tree, author, message }: { mine: string; theirs: string; tree: string; author: Author; message: string }
): Promise<void> {
  const merged = (await clone.git.text(['commit-tree', tree, '-p', mine, '-p', theirs, '-m', message], { author })).trim();
  await clone.assertNamesFit(merged);
  await clone.fetchLfs(merged);
  const { store, onStep } = options;
  await clone.git.text(['update-ref', pendingMerge(known), merged]);
  onStep?.('merge kept');
  setWorktreeState(store, ticket, 'merging');
  onStep?.('merging');
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  await worktree.text(['read-tree', '--reset', '-u', merged]);
  onStep?.('conflict written');
}

/**
 * The merge that waits in a worktree in the state `merging`, or undefined when it was committed already: the branch then
 * has the merge as its last commit, and only the state is left to finish.
 */
export async function waitingMerge(clone: Clone, known: WorktreeRecord): Promise<WaitingMerge | undefined> {
  if (known.state !== 'merging') return undefined;
  const merged = await clone.commitOf(pendingMerge(known));
  const [ours, theirs] = (await clone.git.text(['rev-list', '--parents', '-n', '1', merged])).trim().split(' ').slice(1) as [string, string];
  const head = await clone.commitOf(`refs/heads/${known.branch}`);
  if (head !== ours) return undefined;
  const found = await clone.git.run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', ours, theirs], { accept: [0, 1], attributesFrom: ours });
  const files = found.stdout.split('\0').filter(part => part !== '').slice(1);
  return { ours, theirs, merged, files };
}

/** Ends the state `merging` once its merge was committed or undone. Doing it again gives the same. */
export async function forgetMerge({ store, onStep }: Pick<WorktreeOptions, 'store' | 'onStep'>, clone: Clone, ticket: Ref, known: WorktreeRecord): Promise<void> {
  setWorktreeState(store, ticket, 'ready');
  onStep?.('updated');
  await clone.deleteRef(pendingMerge(known));
}

/**
 * Brings the worktree of a pull request to the commit GitHub has at `ref` now: the branch is moved there, and files that
 * are not committed are removed, also those the repo ignores, such as build output. Returns the commits of the branch
 * that GitHub does not have, newest first: those of an earlier run that were never pushed. A waiting merge was undone
 * before. Its branch on GitHub is what the factory works on, so only such commits are lost.
 */
async function follow(options: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord, ref: string): Promise<string[]> {
  assertFollows(known.branch, ref, true);
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  await clone.fetchRef(ref);
  const [ours, theirs] = [await clone.commitOf(`refs/heads/${known.branch}`), await clone.fetchedRef(ref)];
  const dropped = ours === theirs ? [] : (await clone.git.text(['rev-list', ours, '--not', theirs])).split('\n').filter(line => line !== '');
  if (ours !== theirs) {
    await clone.assertNamesFit(theirs);
    await clone.fetchLfs(theirs);
  }
  // Untracked files first, as one could stand where the new commit has a file. Git removes a link as a link.
  await worktree.text(['clean', '-ffdxq']);
  await worktree.text(['reset', '--quiet', '--hard', theirs]);
  options.onStep?.('followed');
  return dropped;
}

/** A pull request's own branch follows itself; a fork's, on `wozka/pr-<n>`, the head GitHub keeps for it. */
function assertFollows(branch: string, ref: string, named: boolean): void {
  const pull = /^refs\/pull\/([1-9]\d{0,9})\/head$/.exec(ref);
  if (named && (pull === null ? ref === `refs/heads/${branch}` : branch === forkBranchOf(Number(pull[1])))) return;
  throw new Error(`A worktree on ${named ? branch : 'a new branch'} cannot follow "${ref}", so nothing was changed`);
}

/** Brings the files of the branch's last commit back, and removes those that only the merge added. Doing it again gives the same. */
async function undoMerge(options: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord): Promise<void> {
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  const waiting = await waitingMerge(clone, known);
  if (waiting !== undefined) {
    const added = (await clone.git.text(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', waiting.ours, waiting.merged])).split('\0').filter(name => name !== '');
    await worktree.text(['reset', '--quiet', '--hard', waiting.ours]);
    // Each by its name in the worktree, a link removed as a link. Git has reset what it tracks. Nothing behind a link that
    // an agent put in the place of a folder: that would remove a file outside the worktree.
    for (const name of added) {
      if (!/(^|\/)\.\.?(\/|$)/.test(name) && inFolders(folder, name)) rmSync(join(folder, name), { force: true, recursive: true });
    }
  }
  options.onStep?.('merge undone');
  await forgetMerge(options, clone, ticket, known);
}

/** Whether every folder on the way to this name in the worktree is a folder, and none is a link or missing. */
export function inFolders(folder: string, name: string): boolean {
  const parts = name.split('/');
  for (let i = 1; i < parts.length; i++) {
    if (lstatSync(join(folder, ...parts.slice(0, i)), { throwIfNoEntry: false })?.isDirectory() !== true) return false;
  }
  return true;
}

/** Nothing was given to an agent yet, and neither folder nor branch was there before. */
async function undoCreation(options: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord): Promise<void> {
  await deleteAll({ ...options, onStep: undefined }, clone, ticket, known);
}

/** Moves the branch and the files to the merge. Doing it again, from wherever it stopped, gives the same. */
async function finishUpdate({ layout, store, onStep }: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord): Promise<void> {
  const folder = join(layout.worktrees, known.folder);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  // Again, because git-lfs can be gone since the update was interrupted. Git would then write pointers without an error.
  await clone.fetchLfs(await clone.commitOf(pendingUpdate(known)));
  await worktree.text(['reset', '--quiet', '--hard', pendingUpdate(known)]);
  onStep?.('moved');
  setWorktreeState(store, ticket, 'ready');
  onStep?.('updated');
  await clone.deleteRef(pendingUpdate(known));
}

/** Each part can be gone already. */
async function deleteAll({ layout, store, onStep }: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord): Promise<void> {
  const folder = join(layout.worktrees, known.folder);
  await deleteFolder(folder);
  onStep?.('folder gone');
  // Git does this only once the folder is gone. Before that it wants the .git file an agent may have changed.
  if (clone.worktreeData(folder) !== undefined) await clone.git.text(['worktree', 'remove', '--force', '--force', folder]);
  onStep?.('data gone');
  for (const ref of [`refs/heads/${known.branch}`, pendingUpdate(known), pendingMerge(known)]) await clone.deleteRef(ref);
  onStep?.('branch gone');
  forgetWorktree(store, ticket);
}

/** Deletes a folder, a file or a link, and follows no link. Does nothing when it is not there. */
export async function deleteFolder(folder: string): Promise<void> {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Some tools make folders nobody may write to, such as the module cache of Go.
    await exec('/bin/chmod', ['-R', '-P', 'u+rwX', folder], { cwd: '/', env: { PATH: SYSTEM_PATH }, timeoutMs: 5 * 60_000 });
    rmSync(folder, { recursive: true, force: true });
  }
}

const pendingUpdate = ({ ticket }: WorktreeRecord): string => `refs/wozka/update/${ticket}`;
const pendingMerge = ({ ticket }: WorktreeRecord): string => `refs/wozka/merge/${ticket}`;

async function checkBranchName(clone: Clone, name: string): Promise<void> {
  const answer = await clone.git.run(['check-ref-format', '--branch', name], { accept: [0, 1, 128] });
  // Git also takes `@{-1}`, for the branch before this one.
  if (answer.code !== 0 || answer.stdout.trimEnd() !== name) throw new Error(`"${name}" is not the name of a branch`);
}

export function existingFolder({ layout }: Pick<WorktreeOptions, 'layout'>, { tracker, key }: Ref, known: WorktreeRecord): string {
  const folder = join(layout.worktrees, known.folder);
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new Error(`The worktree of ticket ${key} of ${tracker} should be in ${folder}, but that folder is not there. No new one was made in its place.`);
  }
  return folder;
}

function assertSame({ tracker, key }: Ref, known: WorktreeRecord | undefined, { repo, base, branch }: Wanted): void {
  if (known === undefined) return;
  const differs = (a: string | undefined, b: string) => a !== undefined && a.toLowerCase() !== b.toLowerCase();
  if (differs(repo, known.repo) || differs(base, known.base) || differs(branch, known.branch)) {
    throw new Error(`Ticket ${key} of ${tracker} has a worktree already: ${known.branch}, from ${known.base} of ${known.repo}`);
  }
}

export function recorded(ticket: Ref, known: WorktreeRecord | undefined): WorktreeRecord {
  if (known === undefined) throw noWorktree(ticket);
  return known;
}

/** Whether git cannot keep both: the same name, or one is the start of the path of the other. macOS sees no upper and lower case. */
function clash(one: string, other: string): boolean {
  const [a, b] = [`${one}/`.toLowerCase(), `${other}/`.toLowerCase()];
  return a.startsWith(b) || b.startsWith(a);
}

/** In whatever spelling, because the disk of a Mac takes them for one. The texts for host steps, and the factory's input. */
const FOR_HOST_STEPS = /^\.wozka\/(?:out|in)(?:\/|$)/i;

/**
 * What was changed in a worktree and not committed, in the form of git's short status. Git also shows files that
 * nobody touched, when the repo holds them in another form than its own rules ask for: without LFS, or with
 * the line endings of Windows. Those have exactly the content and the mode that was committed, and are left out. So are
 * submodules, and the texts that agents write for the steps of the factory.
 */
export async function changesIn(worktree: Git, folder: string): Promise<string[]> {
  // Not into submodules: git would follow the configuration an agent can write there.
  const ignore = '--ignore-submodules=all';
  // With the names as they are on disk. Otherwise git on a Mac takes an accent in another form for a new file.
  const found = (await worktree.text(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', ignore], { exactNames: true })).split('\0');
  const respelled = respelledIn(folder, (await worktree.text(['ls-files', '-z'])).split('\0'));
  const seen = new Set(respelled.flat());
  const shown = [...found.filter(line => !seen.has(line.slice(3))), ...respelled.flatMap(([before, now]) => [` D ${before}`, `?? ${now}`])]
    .filter(line => line !== '' && !FOR_HOST_STEPS.test(line.slice(3)));
  if (!shown.some(line => line.startsWith(' M '))) return shown;
  // `:<mode before> <mode now> <id before> <zeros> M`, and then the name.
  const parts = (await worktree.text(['diff-files', '--raw', '--no-abbrev', '-z', ignore], { exactNames: true })).split('\0');
  const before = new Map<string, string[]>();
  for (let i = 0; i + 1 < parts.length; i += 2) before.set(parts[i + 1]!, parts[i]!.slice(1).split(' '));
  return shown.filter(line => {
    const name = line.slice(3);
    const [oldMode, mode, id] = before.get(name) ?? [];
    const path = join(folder, name);
    if (!line.startsWith(' M ') || id === undefined || oldMode !== mode || !lstatSync(path).isFile()) return true;
    const content = readFileSync(path);
    return createHash(id.length === 40 ? 'sha1' : 'sha256').update(`blob ${content.length}\0`).update(content).digest('hex') !== id;
  });
}

/**
 * The tracked names that are on disk in another spelling, such as `cart.ts` that became `Cart.ts`, each with that one.
 * Git does not see this where the disk takes both for one name.
 */
function respelledIn(folder: string, tracked: readonly string[]): [before: string, now: string][] {
  const fold = (name: string) => name.normalize('NFC').toLowerCase();
  const listed = new Map<string, Map<string, string>>();
  /** What is in a folder, by its names and by those without a spelling. Nothing behind a link. */
  const list = (path: string) => {
    let names = listed.get(path);
    if (names === undefined) {
      const there = lstatSync(join(folder, path), { throwIfNoEntry: false })?.isDirectory() ? readdirSync(join(folder, path)) : [];
      listed.set(path, (names = new Map([...there.map(name => [fold(name), name] as const), ...there.map(name => [name, name] as const)])));
    }
    return names;
  };
  const known = new Map<string, string | undefined>([['', '']]);
  const onDisk = (name: string): string | undefined => {
    if (known.has(name)) return known.get(name);
    const cut = name.lastIndexOf('/');
    const parent = onDisk(name.slice(0, Math.max(0, cut)));
    const own = name.slice(cut + 1);
    const names = parent === undefined ? undefined : list(parent);
    const now = names?.get(own) ?? names?.get(fold(own));
    const path = now === undefined ? undefined : parent === '' ? now : `${parent}/${now}`;
    known.set(name, path);
    return path;
  };
  return tracked.flatMap(name => {
    const now = onDisk(name);
    return now === undefined || now === name ? [] : [[name, now] as [string, string]];
  });
}

/** A hard reset moves the branch the worktree is on, whichever that is. */
/** The worktree is on another branch than its ticket's, or on none. */
export class WrongBranch extends Error {}

export async function assertOnBranch(worktree: Git, folder: string, branch: string): Promise<void> {
  const ref = (await worktree.run(['symbolic-ref', '--quiet', 'HEAD'], { accept: [0, 1] })).stdout.trim();
  if (ref === `refs/heads/${branch}`) return;
  throw new WrongBranch(`${folder} is on ${ref || 'no branch'} and not on the branch of its ticket, ${branch}, so nothing was changed`);
}

/** While a call waited for the clone, another can have replaced the worktree with one of another repo. */
export function assertIn(clone: Clone, { tracker, key }: Ref, { repo }: WorktreeRecord): void {
  if (repo.toLowerCase() === clone.repo.toLowerCase()) return;
  throw new Error(`Ticket ${key} of ${tracker} now has a worktree of ${repo}, and not of ${clone.repo} any more. Nothing was changed.`);
}

const noWorktree = ({ tracker, key }: Ref) => new Error(`Ticket ${key} of ${tracker} has no worktree`);
export const mergeWaits = ({ tracker, key }: Ref, what: string) =>
  new Error(`A merge of the base branch waits for its commit in the worktree of ticket ${key} of ${tracker}, so ${what}. Commit it first.`);
const beingRemoved = ({ tracker, key }: Ref) => new Error(`The worktree of ticket ${key} of ${tracker} is being removed. Remove it again to finish that.`);
