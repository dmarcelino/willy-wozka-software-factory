import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec, SYSTEM_PATH } from '../exec.ts';
import type { Author, Git } from '../git.ts';
import type { Layout } from '../layout.ts';
import { Outgoing } from '../outgoing/text.ts';
import { issueOf } from '../state/jira.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { assertBranchFree, findWorktree, forgetWorktree, type NewWorktree, type PartRecord, recordWorktrees, setWorktreeState, type WorktreeRecord, worktreesOf } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { forkBranchOf } from '../pull/records.ts';
import { Clone, type CloneOptions, gitFileFor, isOfTicket } from './clone.ts';
import { PlaceRefused, placesOf } from './gitmodules.ts';
import { checkedRepo, newBranch, ticketFolder } from './names.ts';

/** The points at which a test can interrupt a call. */
export type Step =
  | 'recorded' | 'added' | 'ready'
  | 'merged' | 'updating' | 'moved' | 'updated'
  | 'merge kept' | 'merging' | 'conflict written' | 'merge undone'
  | 'removing' | 'folder gone' | 'data gone' | 'branch gone'
  | 'followed' | 'made again';

export interface WorktreeOptions extends CloneOptions {
  layout: Pick<Layout, 'repos' | 'worktrees' | 'credentials'>;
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
   * With `follow`: a branch of the factory's own where a fix for the pull request waits. While GitHub has it and it holds the
   * latest commit of `follow`, the run starts from it.
   */
  fix?: string | undefined;
  /**
   * For a developer's spec: the commit a new worktree starts from, on a new branch of the factory's own, and the ref of
   * GitHub it is fetched from. The commit itself is fetched when the ref no longer holds it. Not with `branch` or
   * `follow`, and nothing is followed later: the branch is the factory's. The ref's own branch is never checked out.
   */
  start?: Start | undefined;
  /**
   * The submodules of `repo` that a new worktree gets worktrees of too, in their own folders. Not with `branch` or `follow`.
   * Those of a worktree that is there already stay as they are: docs/superprojects.md.
   */
  submodules?: readonly Submodule[] | undefined;
  /** The run is continued: its own commits and files stay, so the branch is not followed this time. */
  continuing?: boolean | undefined;
}

export interface Submodule {
  repo: string;
  /** Nothing of it is ever committed or pushed. */
  readOnly: boolean;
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
  /** The branch of a fix that waits and that the worktree does not hold, because the pull request's branch has newer commits. */
  leftFix?: string | undefined;
  /** The worktrees of the submodules, in their folders within this one. Absent for a ticket with one repo. */
  submodules?: SubmoduleWorktree[] | undefined;
}

export interface SubmoduleWorktree extends Submodule {
  /** Its folder within the ticket's, such as `libs/api`, and the full path of it. */
  path: string;
  folder: string;
  branch: string;
  base: string;
  baseCommit: string;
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
 * run begins with this call, because it also finishes what was interrupted. With submodules, it does so for each repo in
 * turn, and never holds two clones at once: two tickets that share some cannot wait for each other.
 */
export async function ensureWorktree(options: WorktreeOptions, ticket: Ref, wanted: Wanted): Promise<Worktree> {
  const { layout, store } = options;
  const repo = checkedRepo(wanted.repo);
  const folder = ticketFolder(ticket);
  const { submodules = [] } = wanted;
  if (wanted.start !== undefined && (wanted.branch !== undefined || wanted.follow !== undefined)) {
    throw new Error('A worktree that starts from a commit is on a new branch of the factory\'s, so it cannot also work on a branch or follow one. Nothing was changed.');
  }
  if (submodules.length > 0 && (wanted.branch !== undefined || wanted.follow !== undefined)) {
    throw new Error('A worktree on a branch of the repo gets no worktrees of its submodules. Nothing was changed.');
  }
  // Before anything is made for a ticket that is not recorded, or for one that works on another repo.
  assertSame(ticket, findWorktree(store, ticket), wanted);
  const first = await Clone.use(layout, repo, options, async (clone): Promise<Worktree | First> => {
    const known = findWorktree(store, ticket);
    assertSame(ticket, known, wanted);
    if (known?.state === 'removing') throw beingRemoved(ticket);
    // Its submodules' worktrees are only recorded by then: the first one is made first.
    if (known?.state === 'creating') await undoCreation(options, clone, ticket, { ...known, path: '', readOnly: false });
    else if (known !== undefined) {
      const path = existingFolder(options, ticket, known);
      const updated = await finishInterrupted(options, clone, ticket, { ...known, path: '', readOnly: false });
      const { dropped, leftFix } = wanted.follow === undefined || wanted.continuing === true ? { dropped: [] } : await follow(options, clone, ticket, known, wanted.follow, wanted.fix);
      // Also for one that an earlier version made, or whose call was killed before it came to this.
      await passOverSubmodules(clone.worktree(path));
      return { folder: path, branch: known.branch, base: known.base, baseCommit: await clone.fetched(known.base), updated, ...(dropped.length > 0 && { dropped }), ...(leftFix !== undefined && { leftFix }) };
    }
    const plan = await planFirst(options, clone, ticket, folder, wanted);
    return submodules.length === 0 ? { ...(await makeFirst(options, clone, ticket, [plan])), ...(plan.leftFix !== undefined && { leftFix: plan.leftFix }) } : plan;
  });
  if (!('places' in first)) return await withSubmodules(options, ticket, first);

  // Every repo is looked at before anything is recorded or made.
  const plans: Planned[] = [first];
  for (const { repo: name, path } of first.places) {
    const { readOnly } = submodules.find(({ repo }) => repo === name)!;
    try {
      plans.push(await Clone.use(layout, name, options, async clone => await planSubmodule(options, clone, ticket, { path, folder: `${folder}/${path}`, branch: first.branch, readOnly })));
    } catch (error) {
      // Another process made them in the meantime, and the branch that is taken is the ticket's own.
      if (findWorktree(store, ticket) !== undefined) return await ensureWorktree(options, ticket, wanted);
      throw error;
    }
  }
  const made = await Clone.use(layout, repo, options, async clone => (findWorktree(store, ticket) === undefined ? await makeFirst(options, clone, ticket, plans) : undefined));
  // Another process made it in the meantime.
  if (made === undefined) return await ensureWorktree(options, ticket, wanted);
  return await withSubmodules(options, ticket, made);
}

/** Makes, finishes or opens the worktrees of the submodules that are recorded for the ticket. */
async function withSubmodules(options: WorktreeOptions, ticket: Ref, first: Worktree): Promise<Worktree> {
  const submodules: SubmoduleWorktree[] = [];
  let { updated } = first;
  let again = false;
  for (const { repo, path } of submodulesOf(options.store, ticket)) {
    await Clone.use(options.layout, repo, options, async clone => {
      const known = partIn(options.store, clone, ticket, path);
      if (known.state === 'removing') throw beingRemoved(ticket);
      if (known.state === 'creating') {
        await deleteData(options, clone, ticket, known);
        await clone.fetch(known.base);
        await makePart(options, clone, ticket, known, await clone.fetched(known.base));
      } else if (known.state === 'broken') {
        await makeAgain(options, clone, ticket, known);
        again = true;
      } else updated = (await finishInterrupted(options, clone, ticket, known)) || updated;
      const folder = existingFolder(options, ticket, known);
      await passOverSubmodules(clone.worktree(folder));
      submodules.push({ repo, path, folder, branch: known.branch, base: known.base, baseCommit: await clone.fetched(known.base), readOnly: known.readOnly });
    });
  }
  if (again) await Clone.use(options.layout, partOf(options.store, ticket, '').repo, options, async clone => await makeEmptyFolders(options, clone, ticket));
  return submodules.length === 0 ? first : { ...first, updated, submodules };
}

/** The empty folders of the submodules that are not the ticket's: they went with the folder above them, and a commit needs them. */
async function makeEmptyFolders(options: WorktreeOptions, clone: Clone, ticket: Ref): Promise<void> {
  const root = existingFolder(options, ticket, partIn(options.store, clone, ticket, ''));
  const entries = (await clone.worktree(root).text(['ls-files', '--stage', '-z'])).split('\0').filter(line => line.startsWith('160000 '));
  for (const path of entries.map(line => line.slice(line.indexOf('\t') + 1))) {
    if (noFolderOn(root, path) === undefined) mkdirSync(join(root, path), { recursive: true });
  }
}

/** Finishes an update that was interrupted, and returns whether there was one. */
async function finishInterrupted(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<boolean> {
  if (known.state === 'updating') await finishUpdate(options, clone, ticket, known);
  // A run that ended while a merge waited: its files go back to the branch's last commit, and the next update merges again.
  if (known.state === 'merging') await undoMerge(options, clone, ticket, known);
  return known.state === 'updating';
}

/**
 * Merges the latest commit of the base branch into the ticket's branch, in each of its repos. A conflict changes nothing in
 * its repo, unless `leaveConflict` asks for it to be left in the worktree, and does not keep the others from being merged.
 * No program may be running in the ticket's sandbox.
 */
export async function updateWorktree(options: WorktreeOptions, ticket: Ref, author: Author, how: UpdateOptions = {}): Promise<UpdateResult> {
  const { layout, store } = options;
  const { repo } = recorded(ticket, findWorktree(store, ticket));
  assertFolders(options, ticket);
  const submodules = submodulesOf(store, ticket);
  if (submodules.length === 0) return await Clone.use(layout, repo, options, async clone => await updatePart(options, clone, ticket, '', author, how));

  // Every repo is looked at before one is changed.
  for (const part of worktreesOf(store, ticket)) {
    await Clone.use(layout, part.repo, options, async clone => {
      const known = partIn(store, clone, ticket, part.path);
      await assertCanUpdate(options, clone, ticket, known);
      if (known.path === '') {
        await clone.fetch(known.base);
        await assertNotMoved(clone, ticket, await clone.fetched(known.base), submodules);
      }
    });
  }
  const results: { path: string; result: UpdateResult }[] = [];
  for (const { repo: name, path } of worktreesOf(store, ticket)) results.push({ path, result: await Clone.use(layout, name, options, async clone => await updatePart(options, clone, ticket, path, author, how, true)) });
  const updated = results.some(({ result }) => result.result === 'updated' || (result.result === 'conflict' && result.updated));
  const files = results.flatMap(({ path, result }) => (result.result === 'conflict' ? result.files.map(name => within(path, name)) : []));
  if (files.length > 0) return { result: 'conflict', files, updated, ...(how.leaveConflict === true && { waiting: true }) };
  return { result: updated ? 'updated' : 'current' };
}

/** Throws when the superproject's new base commit no longer has the ticket's submodules where the ticket works with them. */
async function assertNotMoved(clone: Clone, ticket: Ref, commit: string, submodules: readonly PartRecord[]): Promise<void> {
  for (const { repo, path } of submodules) {
    let why = 'it is not there any more';
    try {
      const [place] = (await placesOf(clone, commit, [repo])).places;
      if (place!.path === path) continue;
      why = `it is in ${visibleName(place!.path)} now`;
    } catch (error) {
      if (!(error instanceof PlaceRefused)) throw error;
      why += ` as it was. ${error.message}`;
    }
    throw new Error(`The base branch of ${clone.repo} moved the submodule ${repo}, with which ticket ${ticket.key} of ${ticket.tracker} works in ${visibleName(path)}: ${why}. Nothing was updated. The ticket has to start over for it.`);
  }
}

/** Throws when a worktree is not complete, holds a merge that waits, or has changes that are not committed. */
async function assertCanUpdate(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<string> {
  if (known.state === 'removing') throw beingRemoved(ticket);
  if (known.state === 'merging') throw mergeWaits(ticket, 'it was not updated again');
  // Those of submodules only: the caller has undone the creation of a first one.
  if (known.state === 'creating' || known.state === 'broken') throw notComplete(ticket, known);
  const folder = existingFolder(options, ticket, known);
  // An interrupted update has its files half written.
  if (known.state === 'updating') return folder;
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  const changes = await changesIn(worktree, folder);
  if (changes.length > 0) throw new Error(`${folder} has changes that are not committed, so it was not updated:\n${changes.join('\n')}`);
  return folder;
}

/** With `several`, a branch without a commit of its own is moved to the base commit, so that the repo never looks changed. */
async function updatePart(options: WorktreeOptions, clone: Clone, ticket: Ref, path: string, author: Author, { leaveConflict = false }: UpdateOptions, several = false): Promise<UpdateResult> {
  const { store, onStep } = options;
  const known = partIn(store, clone, ticket, path);
  if (known.state === 'creating' && path === '') {
    await undoCreation(options, clone, ticket, known);
    throw noWorktree(ticket);
  }
  // An interrupted update is continued from its commit, and finished last. When something fails before
  // that, the next call still knows that the files have to change.
  const interrupted = known.state === 'updating';
  await assertCanUpdate(options, clone, ticket, known);
  const { branch, base } = known;

  await clone.fetch(base);
  const [ours, theirs] = [await clone.commitOf(interrupted ? pendingUpdate(known) : `refs/heads/${branch}`), await clone.fetched(base)];
  const isIn = async (one: string, other: string) => (await clone.git.run(['merge-base', '--is-ancestor', one, other], { accept: [0, 1] })).code === 0;
  if (await isIn(theirs, ours)) {
    if (interrupted) await finishUpdate(options, clone, ticket, known);
    return { result: interrupted ? 'updated' : 'current' };
  }

  let commit = theirs;
  if (!several || !(await isIn(ours, theirs))) {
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
    commit = (await clone.git.text(['commit-tree', tree!, '-p', ours, '-p', theirs, '-m', message], { author })).trim();
  }
  await clone.assertNamesFit(commit);
  await clone.fetchLfs(commit);
  await clone.git.text(['update-ref', pendingUpdate(known), commit]);
  onStep?.('merged');
  setWorktreeState(store, ticket, 'updating', path);
  onStep?.('updating');
  await finishUpdate(options, clone, ticket, known);
  return { result: 'updated' };
}

/**
 * Removes the worktrees of a ticket with their local branches and whatever was not committed or pushed, those of its
 * submodules first. Does nothing when there is none. The ticket's sandbox has to be gone.
 */
export async function removeWorktree(options: WorktreeOptions, ticket: Ref): Promise<void> {
  const { layout, store, onStep } = options;
  const submodules = submodulesOf(store, ticket);
  // At once, so that nothing opens a ticket that has lost a part of its worktrees.
  if (submodules.length > 0) setWorktreeState(store, ticket, 'removing');
  for (const { repo, path } of [...submodules, ...worktreesOf(store, ticket).filter(({ path }) => path === '')]) {
    await Clone.use(layout, repo, options, async clone => {
      const known = worktreesOf(store, ticket).find(part => part.path === path);
      if (known === undefined) return;
      assertIn(clone, ticket, known);
      setWorktreeState(store, ticket, 'removing', path);
      onStep?.('removing');
      await deleteAll(options, clone, ticket, known);
    });
  }
}

/**
 * Takes back what the ticket has in one of its repos: the branch and the files go to the latest commit of the base branch,
 * and what was not committed is gone. For a repo whose pull request was merged or closed while others are open. With
 * `merged`, the commit that was merged, a branch with later commits is `kept` as it is. No program may be running in the
 * ticket's sandbox. Doing it again gives the same.
 */
export async function resetPart(options: WorktreeOptions, ticket: Ref, path: string, { merged }: { merged?: string | undefined } = {}): Promise<'reset' | 'kept'> {
  const { layout, store, onStep } = options;
  return await Clone.use(layout, partOf(store, ticket, path).repo, options, async clone => {
    let known = partIn(store, clone, ticket, path);
    if (known.state === 'removing') throw beingRemoved(ticket);
    if (known.state === 'creating') throw notComplete(ticket, known);
    // Before the comparison: it moves the branch.
    if (known.state === 'updating') await finishUpdate(options, clone, ticket, known);
    await clone.fetch(known.base);
    const [ours, base] = [await clone.commitOf(`refs/heads/${known.branch}`), await clone.fetched(known.base)];
    const done = (await clone.git.run(['merge-base', '--is-ancestor', ours, base], { accept: [0, 1] })).code === 0;
    if (merged !== undefined && ours !== merged && !done) return 'kept';
    if (known.state === 'broken') await makeAgain(options, clone, ticket, known);
    if (known.state === 'merging') await undoMerge(options, clone, ticket, known);
    known = partIn(store, clone, ticket, path);
    const folder = existingFolder(options, ticket, known);
    const worktree = clone.worktree(folder);
    await assertOnBranch(worktree, folder, known.branch);
    await worktree.text(['reset', '--quiet', '--hard', `refs/heads/${known.branch}`]);
    // What is left is in no commit. The names are git's, which goes through no link.
    for (const line of await changesIn(worktree, folder)) await deleteFolder(join(folder, line.slice(3)));
    await clone.assertNamesFit(base);
    await clone.git.text(['update-ref', pendingUpdate(known), base]);
    setWorktreeState(store, ticket, 'updating', path);
    onStep?.('updating');
    await finishUpdate(options, clone, ticket, known);
    return 'reset';
  });
}

/** A worktree that can be made: everything about its repo was looked at, and the commit is in the clone. */
interface Planned extends NewWorktree {
  start: string;
}

interface First extends Planned {
  places: { repo: string; path: string }[];
  leftFix?: string | undefined;
}

async function planFirst(options: WorktreeOptions, clone: Clone, ticket: Ref, folder: string, wanted: Wanted): Promise<First> {
  const { store } = options;
  const { repo } = clone;
  const branch = wanted.branch ?? newBranch(ticket.key, wanted.title);
  if (wanted.follow !== undefined) assertFollows(branch, wanted.follow, wanted.branch !== undefined);
  // A fork's pull request has no branch in the repo: its head is only at `refs/pull/<n>/head`.
  const fork = wanted.follow?.startsWith('refs/pull/') === true;
  for (const name of [branch, ...(wanted.base === undefined ? [] : [wanted.base])]) await checkBranchName(clone, name);
  assertNothingAt(options, folder);
  const inClone = await assertCanMake(store, clone, branch);

  const { main, names } = await clone.remoteBranches(...[wanted.base, fork ? undefined : wanted.branch].filter(name => name !== undefined));
  const base = wanted.base ?? main;
  if (base === undefined) throw new Error(`${repo} has no default branch. It may be empty.`);
  if (wanted.base !== undefined && !names.includes(base)) throw new Error(`${repo} has no branch ${base} to start from`);
  if (wanted.branch === undefined) assertNoneLeft(store, clone, ticket, [...names, ...inClone]);
  else if (!fork) {
    if (branch.toLowerCase() === base.toLowerCase()) throw new Error(`${branch} is the base branch of ${repo}, so no ticket can work on it`);
    if (!names.includes(branch)) throw new Error(`${repo} has no branch ${branch}`);
  }

  await clone.fetch(...new Set([base, ...(fork ? [] : [wanted.branch ?? base])]));
  if (fork) await clone.fetchRef(wanted.follow!);
  const followed = wanted.follow === undefined ? undefined : await startOf(clone, wanted.follow, wanted.fix);
  // A developer's spec: the commit that was checked, whatever its ref holds now. Its branch stays a tracking ref of the clone.
  if (wanted.start !== undefined) await clone.fetchCommit(wanted.start.ref, wanted.start.commit);
  const start = wanted.start?.commit ?? followed?.commit ?? (await clone.fetched(wanted.branch ?? base));
  const { submodules = [] } = wanted;
  // From the base branch, also when the worktree starts from the commit of a spec.
  const listed = submodules.map(({ repo }) => repo);
  const places = listed.length === 0 ? [] : (await placesOf(clone, await clone.fetched(base), listed)).places;
  if (wanted.start !== undefined) {
    const there = listed.length === 0 ? [] : (await placesOf(clone, start, listed)).places;
    const moved = places.find(({ repo, path }) => !there.some(place => place.repo === repo && place.path === path));
    if (moved !== undefined) throw new PlaceRefused(`The commit ${start} of ${repo} has the submodule ${moved.repo} in another folder than the base branch, so nothing was made. Bring the spec's branch up to date first.`);
  }
  await clone.assertNamesFit(start);
  await clone.fetchLfs(start);
  // A branch the ticket started from is someone else's: the close never deletes it on GitHub.
  return { repo, branch, base, folder, ownBranch: wanted.branch === undefined, start, places, leftFix: followed?.leftFix };
}

/** A submodule's worktree starts from the latest commit of its own base branch, on a branch with the name of the ticket's. */
async function planSubmodule(options: WorktreeOptions, clone: Clone, ticket: Ref, { path, folder, branch, readOnly }: { path: string; folder: string; branch: string; readOnly: boolean }): Promise<Planned> {
  const { repo } = clone;
  const inClone = await assertCanMake(options.store, clone, branch);
  const { main: base, names } = await clone.remoteBranches();
  if (base === undefined) throw new Error(`${repo} has no default branch. It may be empty.`);
  assertNoneLeft(options.store, clone, ticket, [...names, ...inClone]);
  await clone.fetch(base);
  const start = await clone.fetched(base);
  await clone.assertNamesFit(start);
  await clone.fetchLfs(start);
  return { repo, branch, base, folder, ownBranch: true, path, readOnly, start };
}

function assertNothingAt({ layout }: WorktreeOptions, folder: string): void {
  const path = join(layout.worktrees, folder);
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error(`${path} is there already, but the factory has no record of it. It was left as it is. Move it away to work on this ticket.`);
  }
}

/** Throws when the clone cannot have a new branch of this name. Returns its branches. */
async function assertCanMake(store: Store, clone: Clone, branch: string): Promise<string[]> {
  const { repo } = clone;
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
  return inClone;
}

/** Throws when one of these is a branch that the factory could have made for the ticket, with whatever title. */
function assertNoneLeft(store: Store, { repo }: Clone, ticket: Ref, names: readonly string[]): void {
  const left = names.find(name => isOfTicket(name, ticket.key));
  if (left === undefined) return;
  // Two trackers can use the same key.
  assertBranchFree(store, repo, left);
  throw new Error(`${repo} has a branch ${left} already, but the factory has no record of it. It was left as it is. Delete or rename it to work on this ticket.`);
}

/** Records the ticket's worktrees, and makes the first. Those of its submodules go into folders that it brings along. */
async function makeFirst(options: WorktreeOptions, clone: Clone, ticket: Ref, plans: readonly Planned[]): Promise<Worktree> {
  const { store, layout } = options;
  const [{ branch, base, folder, start }] = plans as [Planned];
  assertNothingAt(options, folder);
  recordWorktrees(store, ticket, plans);
  const known = partIn(store, clone, ticket, '');
  try {
    options.onStep?.('recorded');
    await makePart(options, clone, ticket, known, start);
  } catch (error) {
    await undoCreation(options, clone, ticket, known);
    throw error;
  }
  return { folder: join(layout.worktrees, folder), branch, base, baseCommit: await clone.fetched(base), updated: false };
}

async function makePart({ layout, store, onStep }: WorktreeOptions, clone: Clone, ticket: Ref, { branch, folder, path }: PartRecord, start: string): Promise<void> {
  const full = join(layout.worktrees, folder);
  // Locked, or git would drop its data on the worktree some time after an agent has deleted the .git file.
  await clone.git.text(['worktree', 'add', '--quiet', '--lock', '-b', branch, full, start]);
  // The branch holds a spec's commit now: the ref that kept it until then would only build up in the clone.
  await clone.deleteRef(`refs/wozka/commits/${start}`);
  onStep?.('added');
  await passOverSubmodules(clone.worktree(full));
  setWorktreeState(store, ticket, 'ready', path);
  onStep?.('ready');
}

/**
 * Makes the folder of a submodule again whose place an agent took: whatever stands on the way is removed, a link as a link,
 * and the files are those of the branch's last commit. Git's data on the worktree is in the clone and was never touched.
 */
async function makeAgain(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  const folder = join(options.layout.worktrees, known.folder);
  // Before git's data is looked up: through an agent's link that would be the data of another folder, or none.
  clearWay(options, known);
  const data = clone.worktreeData(folder);
  if (data === undefined) throw new Error(`Git has no data on the worktree ${folder}`);
  await deleteFolder(folder);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.git'), gitFileFor(data), { flag: 'wx', mode: 0o644 });
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  await worktree.text(['reset', '--quiet', '--hard', `refs/heads/${known.branch}`]);
  await passOverSubmodules(worktree);
  options.onStep?.('made again');
  setWorktreeState(options.store, ticket, 'ready', known.path);
  // Of an update or a merge that it was in the middle of. The next one begins anew.
  for (const ref of [pendingUpdate(known), pendingMerge(known)]) await clone.deleteRef(ref);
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
  known: PartRecord,
  { mine, theirs, tree, author, message }: { mine: string; theirs: string; tree: string; author: Author; message: string }
): Promise<void> {
  const merged = (await clone.git.text(['commit-tree', tree, '-p', mine, '-p', theirs, '-m', message], { author })).trim();
  await clone.assertNamesFit(merged);
  await clone.fetchLfs(merged);
  const { store, onStep } = options;
  await clone.git.text(['update-ref', pendingMerge(known), merged]);
  onStep?.('merge kept');
  setWorktreeState(store, ticket, 'merging', known.path);
  onStep?.('merging');
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  await worktree.text(['read-tree', '--reset', '-u', merged]);
  await passOverSubmodules(worktree);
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
export async function forgetMerge({ store, onStep }: Pick<WorktreeOptions, 'store' | 'onStep'>, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  setWorktreeState(store, ticket, 'ready', known.path);
  onStep?.('updated');
  await clone.deleteRef(pendingMerge(known));
}

/**
 * The commit a run of a pull request starts from, of what was fetched of `ref`: that one, or the commit of the branch where
 * a fix waits, while that holds it. Once the pull request's branch got another commit, was rebased or took the fix as one
 * commit, it does not, and `leftFix` names it. A fix that the pull request's branch holds is not left.
 */
async function startOf(clone: Clone, ref: string, fix: Wanted['fix']): Promise<{ commit: string; leftFix?: string }> {
  const head = await clone.fetchedRef(ref);
  if (fix === undefined || !(await clone.remoteBranches(fix)).commits.has(fix)) return { commit: head };
  await clone.fetch(fix);
  const waiting = await clone.fetched(fix);
  const holds = async (commit: string, other: string) => (await clone.git.run(['merge-base', '--is-ancestor', other, commit], { accept: [0, 1] })).code === 0;
  if (await holds(waiting, head)) return { commit: waiting };
  return { commit: head, ...(!(await holds(head, waiting)) && { leftFix: fix }) };
}

/**
 * Brings the worktree of a pull request to the commit GitHub has at `ref` now, or to the `fix` that waits for it: the
 * branch is moved there, and files that are not committed are removed, also those the repo ignores, such as build output. Returns the commits of the branch
 * that GitHub does not have, newest first: those of an earlier run that were never pushed. A waiting merge was undone
 * before. Its branch on GitHub is what the factory works on, so only such commits are lost.
 */
async function follow(options: WorktreeOptions, clone: Clone, ticket: Ref, known: WorktreeRecord, ref: string, fix?: Wanted['fix']): Promise<{ dropped: string[]; leftFix?: string | undefined }> {
  assertFollows(known.branch, ref, true);
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  await clone.fetchRef(ref);
  const { commit: theirs, leftFix } = await startOf(clone, ref, fix);
  const ours = await clone.commitOf(`refs/heads/${known.branch}`);
  // What was pushed to the fix branch was not lost, also when it is not started from and when GitHub has deleted the branch.
  const pushed = fix === undefined ? undefined : await clone.lastKnown(fix);
  const dropped = ours === theirs ? [] : (await clone.git.text(['rev-list', ours, '--not', theirs, ...(pushed === undefined ? [] : [pushed])])).split('\n').filter(line => line !== '');
  if (ours !== theirs) {
    await clone.assertNamesFit(theirs);
    await clone.fetchLfs(theirs);
  }
  // Untracked files first, as one could stand where the new commit has a file. Git removes a link as a link.
  await worktree.text(['clean', '-ffdxq']);
  await worktree.text(['reset', '--quiet', '--hard', theirs]);
  await passOverSubmodules(worktree);
  options.onStep?.('followed');
  return { dropped, leftFix };
}

/** A pull request's own branch follows itself; a fork's, on `wozka/pr-<n>`, the head GitHub keeps for it. */
function assertFollows(branch: string, ref: string, named: boolean): void {
  const pull = /^refs\/pull\/([1-9]\d{0,9})\/head$/.exec(ref);
  if (named && (pull === null ? ref === `refs/heads/${branch}` : branch === forkBranchOf(Number(pull[1])))) return;
  throw new Error(`A worktree on ${named ? branch : 'a new branch'} cannot follow "${ref}", so nothing was changed`);
}

/** Brings the files of the branch's last commit back, and removes those that only the merge added. Doing it again gives the same. */
async function undoMerge(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  const waiting = await waitingMerge(clone, known);
  if (waiting !== undefined) {
    const added = (await clone.git.text(['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', waiting.ours, waiting.merged])).split('\0').filter(name => name !== '');
    await worktree.text(['reset', '--quiet', '--hard', waiting.ours]);
    await passOverSubmodules(worktree);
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

/** Nothing was given to an agent yet, and neither folder nor branch was there before. Those of its submodules were not begun. */
async function undoCreation(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  for (const { path } of submodulesOf(options.store, ticket)) forgetWorktree(options.store, ticket, path);
  await deleteAll({ ...options, onStep: undefined }, clone, ticket, known);
}

/**
 * Marks every submodule in the index so that git takes its folder for unchanged and never looks into it. Archon runs
 * git on the host with `--ignore-submodules=none`, between the steps of a run, and with parallel steps also while an agent
 * works. Git would then start the programs that the settings of a repo there name, and an agent can make one there. No
 * setting stops that, but the mark does: the index is in the factory's clone, where no agent can write.
 */
async function passOverSubmodules(worktree: Git): Promise<void> {
  const submodules = (await worktree.text(['ls-files', '--stage', '-z'])).split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1));
  if (submodules.length > 0) await worktree.feed(['update-index', '-z', '--skip-worktree', '--stdin'], submodules.map(name => `${name}\0`).join(''), undefined, { exactNames: true });
}

/** Moves the branch and the files to the merge. Doing it again, from wherever it stopped, gives the same. */
async function finishUpdate(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  const { store, onStep } = options;
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  // Again, because git-lfs can be gone since the update was interrupted. Git would then write pointers without an error.
  await clone.fetchLfs(await clone.commitOf(pendingUpdate(known)));
  await worktree.text(['reset', '--quiet', '--hard', pendingUpdate(known)]);
  await passOverSubmodules(worktree);
  onStep?.('moved');
  setWorktreeState(store, ticket, 'ready', known.path);
  onStep?.('updated');
  await clone.deleteRef(pendingUpdate(known));
}

/** Each part can be gone already. */
async function deleteAll(options: WorktreeOptions, clone: Clone, ticket: Ref, known: PartRecord): Promise<void> {
  await deleteData(options, clone, ticket, known);
  forgetWorktree(options.store, ticket, known.path);
}

/** The same without the record. */
async function deleteData(options: WorktreeOptions, clone: Clone, _ticket: Ref, known: PartRecord): Promise<void> {
  const { layout, onStep } = options;
  const folder = join(layout.worktrees, known.folder);
  // Or the folder that a link leads to would be deleted, and git would do the same.
  clearWay(options, known);
  await deleteFolder(folder);
  onStep?.('folder gone');
  // Git does this only once the folder is gone. Before that it wants the .git file an agent may have changed.
  if (clone.worktreeData(folder) !== undefined) await clone.git.text(['worktree', 'remove', '--force', '--force', folder]);
  onStep?.('data gone');
  for (const ref of [`refs/heads/${known.branch}`, pendingUpdate(known), pendingMerge(known)]) await clone.deleteRef(ref);
  onStep?.('branch gone');
}

/** Removes the first thing on the way to a submodule's folder that is no folder, a link as a link. */
function clearWay({ layout }: WorktreeOptions, { folder, path }: PartRecord): void {
  const root = join(layout.worktrees, rootOf(folder, path));
  const found = path === '' ? undefined : noFolderOn(root, path);
  if (found !== undefined) rmSync(join(root, found), { force: true });
}

/** The ticket's own folder. */
const rootOf = (folder: string, path: string): string => (path === '' ? folder : folder.slice(0, -path.length - 1));

/** The first part of a path that is there and is no folder, or undefined. Looks through no link. */
function noFolderOn(root: string, path: string): string | undefined {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const name = parts.slice(0, i).join('/');
    const found = lstatSync(join(root, name), { throwIfNoEntry: false });
    if (found === undefined) return undefined;
    if (!found.isDirectory()) return name;
  }
  return undefined;
}

/** Deletes a folder, a file or a link, and follows no link. Does nothing when it is not there. */
export async function deleteFolder(folder: string): Promise<void> {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Some tools make folders nobody may write to, such as the module cache of Go. The system's program opens them, because
    // an agent can nest folders so deep that no path reaches the last one. It follows no link that it finds, on macOS and
    // on Linux, but on Linux one that is its argument. Nothing runs in the sandbox meanwhile, so none can take the place.
    if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true) {
      await exec('/bin/chmod', ['-R', 'u+rwX', folder], { cwd: '/', env: { PATH: SYSTEM_PATH }, timeoutMs: 5 * 60_000 });
    }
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

/** A submodule's folder in the ticket's worktree is not what the factory made: something on its path is no folder. */
export class FolderReplaced extends Error {}

/**
 * The full path of a worktree's folder. For that of a submodule every part of the path within the ticket's has to be a
 * folder and no link, or what an agent put there would lead the factory out of the worktree. Then it is recorded as
 * `broken`, and the next `ensureWorktree` makes it again.
 */
export function existingFolder({ layout, store }: Pick<WorktreeOptions, 'store'> & { layout: Pick<Layout, 'worktrees'> }, ticket: Ref, known: WorktreeRecord & { path?: string }): string {
  const { path = '' } = known;
  const root = join(layout.worktrees, rootOf(known.folder, path));
  if (lstatSync(root, { throwIfNoEntry: false })?.isDirectory() !== true) {
    throw new Error(`The worktree of ticket ${ticket.key} of ${ticket.tracker} should be in ${root}, but that folder is not there. No new one was made in its place.`);
  }
  if (path === '' || inFolders(root, `${path}/.`)) return join(layout.worktrees, known.folder);
  const found = noFolderOn(root, path);
  setWorktreeState(store, ticket, 'broken', path);
  throw new FolderReplaced(
    `The submodule ${known.repo} belongs in ${visibleName(path)} of the worktree of ticket ${ticket.key} of ${ticket.tracker}, but ${found === undefined ? 'that folder is gone' : `${visibleName(found)} is no folder any more`}. Nothing behind it was read or written. The next run begins with that folder made again from the ticket's branch.`
  );
}

/**
 * Throws when the folder of one of the ticket's submodules is not reached through folders only. Before any of its repos is
 * looked at: what stands in the way shows as a change of the superproject too.
 */
export function assertFolders(options: Parameters<typeof existingFolder>[0], ticket: Ref): void {
  for (const known of submodulesOf(options.store, ticket)) {
    if (!['creating', 'removing', 'broken'].includes(known.state)) existingFolder(options, ticket, known);
  }
}

/** The worktrees of the ticket's submodules. */
export const submodulesOf = (store: Store, ticket: Ref): PartRecord[] => worktreesOf(store, ticket).filter(({ path }) => path !== '');

/** A file of a repo as the ticket's folder has it. */
export const within = (path: string, name: string): string => (path === '' ? name : `${path}/${name}`);

/** The record of the worktree at `path`, in this clone. */
export function partIn(store: Store, clone: Clone, ticket: Ref, path: string): PartRecord {
  const known = partOf(store, ticket, path);
  assertIn(clone, ticket, known);
  return known;
}

function partOf(store: Store, ticket: Ref, path: string): PartRecord {
  const known = worktreesOf(store, ticket).find(part => part.path === path);
  if (known === undefined) throw noWorktree(ticket);
  return known;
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

export const notComplete = ({ tracker, key }: Ref, { state, repo, path }: PartRecord) =>
  new Error(`The worktree of ticket ${key} of ${tracker}${path === '' ? '' : ` for its submodule ${repo}`} is not complete (${state}). The next run finishes that.`);
const noWorktree = ({ tracker, key }: Ref) => new Error(`Ticket ${key} of ${tracker} has no worktree`);
export const mergeWaits = ({ tracker, key }: Ref, what: string) =>
  new Error(`A merge of the base branch waits for its commit in the worktree of ticket ${key} of ${tracker}, so ${what}. Commit it first.`);
const beingRemoved = ({ tracker, key }: Ref) => new Error(`The worktree of ticket ${key} of ${tracker} is being removed. Remove it again to finish that.`);
