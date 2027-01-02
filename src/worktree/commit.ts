import { randomBytes } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, type Stats, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decidesCi } from '../ci/files.ts';
import type { Author, Git } from '../git.ts';
import type { Layout } from '../layout.ts';
import { type KnownSecrets, type Pointer, searchCommits } from '../outgoing/secrets.ts';
import type { Outgoing } from '../outgoing/text.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree, type PartRecord, worktreesOf } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone } from './clone.ts';
import { assertFolders, assertOnBranch, changesIn, existingFolder, forgetMerge, inFolders, mergeWaits, notComplete, partIn, recorded, waitingMerge, within, type WorktreeOptions } from './worktrees.ts';

/** The points at which a test can interrupt a commit. */
export type CommitStep = 'files staged' | 'commit made' | 'index replaced' | 'branch moved';

export interface CommitOptions extends Omit<WorktreeOptions, 'layout' | 'onStep'> {
  layout: Pick<Layout, 'repos' | 'worktrees' | 'tmp' | 'credentials'>;
  onStep?: ((step: CommitStep) => void) | undefined;
}

export interface Commit {
  author: Author;
  message: Outgoing<'message'>;
  /** No commit may hold one of these. */
  secrets: KnownSecrets;
  /** Only the names under this folder, such as `openspec/`, are committed; the others stay as they are. */
  under?: string | undefined;
  /**
   * For a commit of the spec: every changed name has to be under this folder of the ticket's first repo, and no other repo of
   * the ticket may have a change. Otherwise the commit is refused and names them, where `under` would leave them aside.
   */
  only?: string | undefined;
}

/** For a ticket with several repos, `commits` holds one for each that had changes, in their order, and `commit` is the first. */
export type CommitResult = { result: 'committed'; commit: string; commits?: { repo: string; path: string; commit: string }[] } | { result: 'nothing' };

/**
 * Commits what changed in the worktrees of a ticket to its branch in each repo. Throws, and changes nothing in any, when one
 * holds something the factory never commits. No program may be running in the ticket's sandbox. A merge that waits is
 * committed as a merge, with the base commit as its second parent, once no conflicting file holds a conflict marker.
 */
export async function commitWorktree(options: CommitOptions, ticket: Ref, commit: Commit): Promise<CommitResult> {
  const { layout, store } = options;
  recorded(ticket, findWorktree(store, ticket));
  if (commit.author.name.trim() === '' || commit.author.email.trim() === '') throw new Error('A commit needs a name and an email address for its author. Nothing was committed.');
  if (commit.message.text === '') throw new Error('The message of the commit is empty. Nothing was committed.');
  assertFolders(options, ticket);
  const parts = worktreesOf(store, ticket);
  const others = parts.filter(({ path }) => path !== '').map(({ path }) => path);
  const ready: { part: PartRecord; prepared: Prepared }[] = [];
  const commits: { repo: string; path: string; commit: string }[] = [];
  const keep = ({ repo, path }: PartRecord, made: string | undefined) => void (made !== undefined && commits.push({ repo, path, commit: made }));
  try {
    for (const part of parts) {
      await Clone.use(layout, part.repo, options, async clone => {
        const prepared = await prepare(options, clone, ticket, part, commit, others);
        // The one repo of most tickets, in one go.
        if (parts.length === 1) keep(part, await finish(options, clone, ticket, part, prepared));
        else ready.push({ part, prepared });
      });
    }
    // Every commit is made by now, and only the branches have to move. After a kill in between, the call finds nothing
    // left in the repos that are done, and does the others.
    for (const { part, prepared } of ready) keep(part, await Clone.use(layout, part.repo, options, clone => finish(options, clone, ticket, part, prepared)));
  } finally {
    for (const { prepared } of ready) discard(prepared);
  }
  const [first] = commits;
  return first === undefined ? { result: 'nothing' } : { result: 'committed', commit: first.commit, ...(parts.length > 1 && { commits }) };
}

/** A commit that is in the clone and on no branch yet, with the index that belongs to it. */
interface Prepared {
  dir: string;
  branch: string;
  before: string;
  /** Undefined when there is nothing to commit. */
  commit: string | undefined;
  /** Whether the index changes. */
  staged: boolean;
  merge: boolean;
}

const indexIn = (dir: string): string => join(dir, 'index');
/** A copy, so that a commit that is refused leaves no trace in the worktree. */
const nextIn = (dir: string): string => join(dir, 'wozka-index');
const discard = ({ dir }: Pick<Prepared, 'dir'>): void => rmSync(nextIn(dir), { force: true });

/** `others` are the folders of the ticket's submodules, which may be filled. */
async function prepare(options: CommitOptions, clone: Clone, ticket: Ref, part: PartRecord, { author, message, secrets, under, only }: Commit, others: readonly string[]): Promise<Prepared> {
  const { layout, onStep } = options;
  const { path } = part;
  const { folder, worktree, branch, changes: all, merge } = await toCommit(options, clone, ticket, path);
  if ((under !== undefined || only !== undefined) && merge !== undefined) throw new Error('A merge that waits is committed whole. Nothing was committed.');
  // What is asked for is in the ticket's first repo.
  const changes = under === undefined ? all : path === '' ? all.filter(({ name }) => name.startsWith(under)) : [];
  if (merge !== undefined) {
    // The files come from the factory's own records, never from a file an agent can write.
    const marked = withMarkers(folder, merge.files);
    if (marked.length > 0) {
      throw new Error(`These files still hold conflict markers, so nothing was committed and the merge still waits:\n${marked.map(name => `  ${visibleName(within(path, name))}`).join('\n')}`);
    }
  }
  await assertAllowed(worktree, folder, changes.map(({ name }) => name), part, others, only);
  const before = await clone.commitOf(branch);
  const { dir } = worktree;
  const nothing: Prepared = { dir, branch, before, commit: undefined, staged: false, merge: merge !== undefined };
  if (changes.length === 0 && merge === undefined) return nothing;

  const next = nextIn(dir);
  const text = join(layout.tmp, `commit-${randomBytes(6).toString('hex')}`);
  // Hands names to git as its input, because there can be more than fit into its arguments.
  const give = async (files: readonly string[], args: string[]) => {
    if (files.length > 0) await worktree.feed(args, files.map(name => `${name}\0`).join(''), undefined, { index: next, exactNames: true });
  };
  try {
    // What a crash of the machine can leave. Nobody else uses it while the clone is locked.
    rmSync(`${next}.lock`, { force: true });
    copyFileSync(indexIn(dir), next);
    // By what git says too: where only the spelling changed, the disk still finds the old name.
    const there = changes.filter(({ gone, name }) => !gone && isThere(folder, name)).map(({ name }) => name);
    const kept = new Set(there);
    // First, or a folder could not take the place of a file, or a name that of another spelling.
    await give(changes.filter(({ gone, name }) => gone || !kept.has(name)).map(({ name }) => name), ['update-index', '-z', '--force-remove', '--stdin']);
    // By their names, because git looks for itself into a repo that an agent made in a folder, and follows its settings.
    // With --force for files that are in the repo although it ignores them.
    await give(there, ['--literal-pathspecs', 'add', '--force', '--pathspec-from-file=-', '--pathspec-file-nul']);
    const tree = (await worktree.text(['write-tree'], { index: next })).trim();
    onStep?.('files staged');
    // A merge is made also when its files are those of the branch: its second parent is what counts.
    if (merge === undefined && tree === (await clone.git.text(['rev-parse', '--verify', `${before}^{tree}`])).trim()) return { ...nothing, staged: true };
    mkdirSync(layout.tmp, { recursive: true, mode: 0o700 });
    writeFileSync(text, `${message.text}\n`, { mode: 0o600 });
    const parents = merge === undefined ? [before] : [before, merge.theirs];
    const commit = (await clone.git.text(['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-F', text], { author })).trim();
    // Without git-lfs, the content itself would be in the commit.
    await clone.usesLfs(commit);
    const missing = await missingInLfs(clone, commit, parents, await searchCommits(clone, commit, parents, secrets));
    // Once it is in a commit, no push would go through any more.
    if (missing.length > 0) throw new Error(`The repo keeps these files in Git LFS, but they hold only a pointer to content that is not there, so nothing was committed:\n${missing.map(name => `  ${visibleName(within(path, name))}`).join('\n')}`);
    onStep?.('commit made');
    return { ...nothing, commit, staged: true };
  } catch (error) {
    discard(nothing);
    throw error;
  } finally {
    rmSync(text, { force: true });
  }
}

/** Moves the branch to what was prepared, and returns the commit when there is one. */
async function finish({ store, onStep }: CommitOptions, clone: Clone, ticket: Ref, { path }: PartRecord, prepared: Prepared): Promise<string | undefined> {
  const { dir, branch, before, commit, staged, merge } = prepared;
  try {
    if (staged) renameSync(nextIn(dir), indexIn(dir));
    if (commit === undefined) return undefined;
    onStep?.('index replaced');
    await clone.git.text(['update-ref', branch, commit, before]);
    onStep?.('branch moved');
    if (merge) await forgetMerge({ store }, clone, ticket, partIn(store, clone, ticket, path));
    return commit;
  } finally {
    discard(prepared);
  }
}

/** Whether a merge of the base branch waits for its commit in one of the ticket's worktrees. */
export function mergeIsWaiting(store: WorktreeOptions['store'], ticket: Ref): boolean {
  return worktreesOf(store, ticket).some(({ state }) => state === 'merging');
}

/** Whether there is something to commit in one of the ticket's repos. Throws for a changed submodule, which the changes do not show. */
export async function hasChanges(options: CommitOptions, ticket: Ref): Promise<boolean> {
  const { store, layout } = options;
  recorded(ticket, findWorktree(store, ticket));
  assertFolders(options, ticket);
  const parts = worktreesOf(store, ticket);
  const others = parts.filter(({ path }) => path !== '').map(({ path }) => path);
  let found = false;
  for (const part of parts) {
    await Clone.use(layout, part.repo, options, async clone => {
      const { folder, worktree, changes, merge } = await toCommit(options, clone, ticket, part.path);
      if (changes.length === 0) await assertAllowed(worktree, folder, [], part, others);
      found ||= changes.length > 0 || merge !== undefined;
    });
  }
  return found;
}

async function toCommit(options: CommitOptions, clone: Clone, ticket: Ref, path: string) {
  const known = readyWorktree(ticket, partIn(options.store, clone, ticket, path), { merging: true });
  const folder = existingFolder(options, ticket, known);
  const worktree = clone.worktree(folder);
  await assertOnBranch(worktree, folder, known.branch);
  const merge = await waitingMerge(clone, known);
  // Killed after the branch moved to the merge: only the state was left.
  if (merge === undefined && known.state === 'merging') await forgetMerge({ store: options.store }, clone, ticket, known);
  // While a merge waits, its files are in the index: only what changed after them is the agent's.
  const lines = (await changesIn(worktree, folder)).filter(line => merge === undefined || line[1] !== ' ');
  const changes = lines.map(line => ({ name: line.slice(3), gone: line.slice(0, 2).includes('D') }));
  return { folder, worktree, branch: `refs/heads/${known.branch}`, changes, merge };
}

/** A line that git writes where a conflict begins or ends. A line of `=======` alone is no sign: Markdown underlines headings with it. */
const MARKER = /^(?:<{7}|>{7})(?: |\r?$)/m;

/** The text files among these that still hold a conflict marker. A binary file or a link is the agent's word. */
function withMarkers(folder: string, files: readonly string[]): string[] {
  return files.filter(name => {
    const found = lookAt(folder, name);
    if (found?.isFile() !== true) return false;
    const content = readFileSync(join(folder, name));
    return !content.includes(0) && MARKER.test(content.toString('utf8'));
  });
}

/**
 * The files that the new commits keep in LFS and whose content the clone does not have. What the rules of its commit do
 * not keep there only looks like a pointer, such as an example in a test, and is complete as it is.
 */
export async function missingInLfs(clone: Clone, commit: string, known: readonly string[], pointers: readonly Pointer[]): Promise<string[]> {
  const blobs = new Set(pointers.filter(({ sha256 }) => clone.lfsFile(sha256) === undefined).map(({ blob }) => blob));
  if (blobs.size === 0) return [];
  const missing = new Set<string>();
  for (const one of (await clone.git.text(['rev-list', commit, '--not', ...known])).split('\n').filter(line => line !== '')) {
    // All names of each, because the search gives only one.
    const names = (await clone.git.text(['ls-tree', '-r', '-z', one])).split('\0')
      .map(line => /^\d+ blob ([0-9a-f]+)\t([\s\S]+)$/.exec(line)).filter(found => found !== null && blobs.has(found[1]!)).map(found => found![2]!);
    for (const name of await clone.inLfs(one, names)) missing.add(name);
  }
  return [...missing];
}

/** The record of a worktree that is complete. With `merging`, also one in which a merge waits for its commit. */
export function readyWorktree(ticket: Ref, known: PartRecord, { merging = false }: { merging?: boolean } = {}): PartRecord {
  if (known.state === 'merging' && !merging) throw mergeWaits(ticket, 'nothing was pushed');
  if (known.state !== 'ready' && known.state !== 'merging') throw notComplete(ticket, known);
  return known;
}

/** Whether git would find a file or a link under this name. Not behind a link in the place of a folder. */
function isThere(folder: string, name: string): boolean {
  const found = lookAt(folder, name);
  return found !== undefined && !found.isDirectory();
}

function lookAt(folder: string, name: string): Stats | undefined {
  return inFolders(folder, name) ? lstatSync(join(folder, name), { throwIfNoEntry: false }) : undefined;
}

async function assertAllowed(worktree: Git, folder: string, names: readonly string[], { path, repo, readOnly }: PartRecord, others: readonly string[], only?: string): Promise<void> {
  const refused: string[] = [];
  const refuse = (found: readonly string[], why: string) => {
    if (found.length > 0) refused.push(`${why}:\n${found.map(name => `  ${visibleName(within(path, name))}`).join('\n')}`);
  };
  if (readOnly) refuse(names, `Files of ${repo}, which the factory only reads: it has no token for it, or it is public and the superproject is not`);
  // In git's spelling: `OpenSpec/x` is another folder than `openspec/`, also where the disk sees no difference.
  if (only !== undefined) refuse(names.filter(name => path !== '' || !name.startsWith(only)), `Files outside ${only}, in a commit that holds only the spec`);
  refuse(names.filter(decidesCi), 'Files that decide what CI runs. A person has to change these');
  refuse(names.filter(name => name.endsWith('/')), 'Git repos in a folder of the worktree');
  const submodules = (await worktree.text(['ls-files', '--stage', '-z'])).split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1));
  const changed = new Set(names);
  // Those of the ticket's own worktrees are filled. Their commits are not in the names: git takes a marked one for unchanged.
  const own = path === '' ? others : [];
  refuse(submodules.filter(name => !own.includes(name) && (changed.has(name) || !isEmptyFolder(folder, name))), 'Submodules, whose folders have to stay there and empty');
  if (submodules.length > 0) refuse(names.filter(name => name.toLowerCase() === '.gitmodules'), 'The file that says where the submodules come from');
  if (refused.length > 0) throw new Error(`The worktree has changes that the factory does not commit, so nothing was committed.\n${refused.join('\n')}`);
}

function isEmptyFolder(folder: string, name: string): boolean {
  return lookAt(folder, name)?.isDirectory() === true && readdirSync(join(folder, name)).length === 0;
}
