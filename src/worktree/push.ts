import { type CiOfRepo, refusedAtPush } from '../ci/at-push.ts';
import { type Found, refusal } from '../ci/said.ts';
import { type KnownSecrets, searchCommits } from '../outgoing/secrets.ts';
import { GitHubError } from '../github/api.ts';
import { beginFixIn, findFix, fixBranchOf, isFixCommit, recordFixPushIn, recordFixSendIn } from '../pull/fix.ts';
import { findPull } from '../pull/records.ts';
import { assertSpecCommits, changeOf, isDeveloperSpec, isTerminalSpec } from '../spec/developer.ts';
import { beginSpecIn, findSpec, recordSpecPushIn, specBranchOf } from '../spec/records.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree, type PartRecord, worktreesOf } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone } from './clone.ts';
import { missingInLfs, readyWorktree } from './commit.ts';
import { assertFolders, changesIn, existingFolder, partIn, recorded, submodulesOf, within, type WorktreeOptions } from './worktrees.ts';

/**
 * `current`: GitHub had it already. `moved`: the branch has commits there that the worktree does not have, and nothing was
 * pushed. For the spec, `change` names the ticket's OpenSpec change.
 */
export interface PushResult {
  result: 'pushed' | 'current' | 'moved';
  /** Of the first of `repos` when there are any. */
  commit: string;
  change?: string | undefined;
  /** For a ticket with several repos: those in which it has a change, in the order of the ticket's. With `moved`, only those that moved. */
  repos?: { repo: string; path: string; branch: string; result: PushResult['result']; commit: string }[] | undefined;
  /**
   * For a pull request ticket whose commits went to its fix branch, and not to the pull request's branch `into`, and why.
   * `own` is false when the branch is at a commit of somebody else's, and the run added none.
   */
  fix?: { branch: string; into: string; found: Found; own: boolean } | undefined;
}

type PushOptions = Pick<WorktreeOptions, 'layout' | 'store' | 'remote' | 'gitLfs' | 'tokens' | 'signal' | 'waitMs'>;

/** What only the push itself needs. */
export interface PushChecks {
  /** What the CI of a repo is judged with, asked for right before its push. It has no default, so no caller can forget it. */
  ciOf: (repo: string) => CiOfRepo;
}

/**
 * Pushes the commits of a ticket to the branch that is recorded for it, with their LFS files, or with `spec` to its spec
 * branch. Never by force, and nothing else. Throws, and pushes nothing, when one of the secrets is in them, when CI would
 * give to them what the developer did not accept, or for the spec when its commits do not add exactly one OpenSpec change. For a
 * pull request ticket they go to its fix branch when CI would give that only on the pull request's own branch. For a ticket with several repos it pushes each in which the
 * ticket has a change, once all are checked, but for `except`; the spec goes to the first alone, and no other may have a change.
 */
export async function pushWorktree(options: PushOptions & PushChecks, ticket: Ref, secrets: KnownSecrets, { spec = false, except = [] }: { spec?: boolean | undefined; except?: readonly string[] } = {}): Promise<PushResult> {
  const { layout, store } = options;
  const { repo } = recorded(ticket, findWorktree(store, ticket));
  // Before anything connects: the token reaches only the repo, and a branch of the same name there is not the fork's.
  if (findPull(store, ticket)?.fork === true) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is a pull request from a fork, and the factory cannot push to a fork. Nothing was pushed.`);
  assertNotSpecBranch(store, ticket, { spec });
  if (spec) await assertOnlyFirst(options, ticket, 'No spec was pushed.');
  const parts = worktreesOf(store, ticket);
  if (spec || parts.length === 1) {
    return await Clone.use(layout, repo, options, async clone => {
      const checked = await check(options, clone, ticket, '', secrets, { spec });
      return checked.done(checked.result ?? (await send(clone, checked)));
    });
  }

  const changed: { repo: string; path: string; checked: Checked }[] = [];
  for (const { repo: name, path, readOnly } of parts) {
    if (readOnly || except.includes(name)) continue;
    const checked = await Clone.use(layout, name, options, async clone => await check(options, clone, ticket, path, secrets, { onlyChanged: true }));
    if (checked !== undefined) changed.push({ repo: name, path, checked });
  }
  // The step that opens the pull requests is the one that fails then.
  if (changed.length === 0) return { result: 'current', commit: await branchCommit(options, ticket), repos: [] };
  const said = ({ repo, path, checked: { branch, commit } }: (typeof changed)[number], result: PushResult['result']) => ({ repo, path, branch, result, commit });
  const moved = changed.filter(({ checked }) => checked.result === 'moved').map(one => said(one, 'moved'));
  if (moved.length > 0) return { result: 'moved', commit: moved[0]!.commit, repos: moved };
  const repos = [];
  for (const one of changed) repos.push(said(one, one.checked.result ?? (await Clone.use(layout, one.repo, options, async clone => await send(clone, one.checked)))));
  // Somebody pushed there after the check. What the others got is said, and a repeated step begins with the check again.
  const late = repos.filter(({ result }) => result === 'moved');
  return { result: late.length > 0 ? 'moved' : repos.some(({ result }) => result === 'pushed') ? 'pushed' : 'current', commit: (late[0] ?? repos[0]!).commit, repos };
}

/** One repo that may be pushed. Without a `result` it has to be. */
interface Checked {
  branch: string;
  commit: string;
  result?: PushResult['result'] | undefined;
  /** LFS files to upload first. */
  files: string[];
  /** Called before anything is sent. */
  begin?: (() => void) | undefined;
  /** The commit at which the branch is deleted first: of the factory's own fix branch, when the new commit does not hold it. */
  replaces?: string | undefined;
  done(result: PushResult['result']): PushResult;
}

/** With `onlyChanged`, undefined for a repo in which the ticket has nothing to push. */
async function check(options: PushOptions & PushChecks, clone: Clone, ticket: Ref, path: string, secrets: KnownSecrets, how: { spec?: boolean; onlyChanged: true }): Promise<Checked | undefined>;
async function check(options: PushOptions & PushChecks, clone: Clone, ticket: Ref, path: string, secrets: KnownSecrets, how: { spec?: boolean }): Promise<Checked>;
async function check({ store, ciOf }: PushOptions & PushChecks, clone: Clone, ticket: Ref, path: string, secrets: KnownSecrets, { spec = false, onlyChanged = false }: { spec?: boolean; onlyChanged?: boolean }): Promise<Checked | undefined> {
  const { repo } = clone;
  const { branch: own, base } = readyWorktree(ticket, partIn(store, clone, ticket, path));
  let branch = spec ? specBranchOf(own) : own;
  const commit = await clone.commitOf(`refs/heads/${own}`);
  // From the factory's own git, before anything is sent.
  const change = spec ? await changeOf(clone, commit, base) : undefined;
  const { main, commits } = await clone.remoteBranches(branch, base);
  const there = commits.get(branch);
  // Also when GitHub has the branch: the ticket can have taken back there what it changed before.
  if (onlyChanged && there === undefined && !(await hasOwnChange(clone, { branch: own, base }))) return undefined;
  for (const [other, what] of [[base, 'the base branch of the ticket'], [main, `the default branch of ${repo}`]] as const) {
    if (other?.toLowerCase() === branch.toLowerCase()) throw new Error(`${branch} is ${what}, so nothing was pushed`);
  }
  // Whether GitHub had the spec branch, recorded before the factory's first push to it: only one it made is the factory's.
  if (spec) store.transaction(db => beginSpecIn(db, ticket, { repo, branch, exists: there !== undefined }));
  let done = (result: PushResult['result']): PushResult => {
    if (spec && result !== 'moved') store.transaction(db => recordSpecPushIn(db, ticket, { commit, change: change! }));
    return { result, commit, ...(spec && { change }) };
  };
  if (there === commit) return { branch, commit, result: 'current', files: [], done };
  // The branch of a pull request that a person closed, which GitHub did not delete: the ticket went back to the base branch.
  if (onlyChanged && (await isWithin(clone, commit, await clone.fetched(base)))) return undefined;
  // 128: this clone has never seen that commit.
  if (there !== undefined && (await clone.git.run(['merge-base', '--is-ancestor', there, commit], { accept: [0, 1, 128] })).code !== 0) return { branch, commit, result: 'moved', files: [], done };
  // `changeOf` fetched the base branch.
  if (spec) await assertSpecCommits(clone, commit, [await clone.fetched(base), ...(there === undefined ? [] : [there])]);
  const ci = ciOf(repo);
  const found = await refusedIn(clone, { commit, branch, base: commits.has(base) ? base : undefined, main }, ci);
  let more: Pick<Checked, 'begin' | 'replaces'> = {};
  if (found !== undefined) {
    const refused = `Nothing was pushed to ${repo}: ${refusal(found, ci.project)}`;
    // Only for the branch of a pull request that somebody else opened. Every other branch is the factory's own already.
    const pull = spec || path !== '' ? undefined : findPull(store, ticket);
    if (pull === undefined || pull.headBranch !== own || there === undefined) throw new Error(refused);
    const beside = await placeBeside(store, clone, ticket, { number: pull.number, into: own, commit, main, at: commits.get(fixBranchOf(pull.number)), refused, found, ci });
    ({ branch, done } = beside);
    if (beside.result !== undefined) return { branch, commit, result: beside.result, files: [], done };
    more = beside;
  }

  const known = ['--glob=refs/remotes/origin/*'];
  const pointers = await searchCommits(clone, commit, known, secrets);
  const here = pointers.filter(({ sha256 }) => clone.lfsFile(sha256) !== undefined);
  const missing = await missingInLfs(clone, commit, known, pointers);
  if (missing.length > 0) {
    throw new Error(`These files are in Git LFS, but their content is not there, so nothing was pushed:\n${missing.map(file => `  ${visibleName(within(path, file))}`).join('\n')}`);
  }
  return { branch, commit, files: [...new Set(here.map(({ sha256 }) => sha256))], begin: more.begin, replaces: more.replaces, done };
}

/**
 * The fix branch as the place for commits that may not go to the branch of a pull request that was handed over: design
 * decisions 8 and 10 of judge-each-push. Throws when CI would give something away there too, or when the branch is not the
 * factory's. Changes nothing on GitHub.
 */
async function placeBeside(
  store: Store, clone: Clone, ticket: Ref,
  { number, into, commit, main, at, refused, found, ci }: { number: number; into: string; commit: string; main: string | undefined; at: string | undefined; refused: string; found: Found; ci: CiOfRepo }
): Promise<Pick<Checked, 'branch' | 'result' | 'begin' | 'replaces' | 'done'>> {
  const branch = fixBranchOf(number);
  // Its pull request goes into the branch of the other one, so that is its base.
  const there = await refusedIn(clone, { commit, branch, base: into, main }, ci);
  // The commit holds the workflows of the pull request's branch, which can be older than a gate on the base branch.
  if (there !== undefined) throw new Error(`${refused}\nThe commits cannot go beside it either, to the branch ${branch}: ${refusal(there, ci.project)}\nWhen the base branch has the gate already, bring the branch ${visibleName(into)} up to date with it first, and then comment on the pull request.`);
  const record = findFix(store, ticket);
  // A branch of that name that the factory did not make is not recorded: once it is gone, the name is free.
  if (at !== undefined && record?.made !== true) throw new Error(`${refused}\nThe commits cannot go beside it either: ${clone.repo} has a branch ${branch} that the factory did not make. Rename or delete it.`);
  const ours = at !== undefined && record !== undefined && isFixCommit(record, at);
  // A run that started from somebody else's commit and added nothing: that commit does not become the factory's.
  const own = at !== commit || ours;
  const done = (result: PushResult['result']): PushResult => {
    if (result !== 'moved' && own) store.transaction(db => recordFixPushIn(db, ticket, commit));
    return { result, commit, fix: { branch, into, found, own } };
  };
  const begin = () =>
    void store.transaction(db => {
      beginFixIn(db, ticket, { exists: false });
      recordFixSendIn(db, ticket, commit);
    });
  if (at === undefined) return { branch, begin, done };
  if (at === commit) return { branch, result: 'current', done };
  // 128: this clone has never seen that commit.
  if ((await clone.git.run(['merge-base', '--is-ancestor', at, commit], { accept: [0, 1, 128] })).code === 0) return { branch, begin, done };
  // Stale: the pull request's branch was rebased, or the fix was merged as one commit.
  return ours ? { branch, begin, replaces: at, done } : { branch, result: 'moved', done };
}

/** What CI would give to this push that the developer did not accept, if anything: design decisions 3 to 5 of judge-each-push. */
async function refusedIn(clone: Clone, { commit, branch, base, main }: { commit: string; branch: string; base: string | undefined; main: string | undefined }, ci: CiOfRepo): Promise<Found | undefined> {
  // As GitHub has them now, and not as they were when the run began.
  const names = [...new Set([base, main])].filter(name => name !== undefined);
  if (names.length > 0) await clone.fetch(...names);
  // Without a base branch on GitHub there can be no pull request into it, and without a default branch the repo was empty.
  const at = async (name: string | undefined) => ({ name: name ?? '', commit: name === undefined ? commit : await clone.fetched(name) });
  try {
    return await refusedAtPush(clone, { commit, head: branch, base: await at(base ?? main), main: await at(main) }, ci);
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    throw new Error(`Nothing was pushed to ${clone.repo}, because what its CI gives to code that nobody read could not be checked. ${error.message}`, { cause: error });
  }
}

/** The commit that was checked, whatever the branch is by now. */
async function send(clone: Clone, { branch, commit, files, begin, replaces }: Checked): Promise<PushResult['result']> {
  begin?.();
  if (files.length > 0) await clone.uploadLfs(files);
  if (replaces !== undefined && (await clone.deleteBranchAt(branch, replaces)) === 'moved') return 'moved';
  return await clone.push(commit, branch);
}

/** Whether the ticket's branch holds other files than the commit of the base branch that it goes back to. */
export async function hasOwnChange(clone: Clone, { branch, base }: Pick<PartRecord, 'branch' | 'base'>): Promise<boolean> {
  const [ours, theirs] = [await clone.commitOf(`refs/heads/${branch}`), await clone.fetched(base)];
  const from = (await clone.git.text(['merge-base', ours, theirs])).trim();
  const treeOf = async (commit: string) => (await clone.git.text(['rev-parse', '--verify', `${commit}^{tree}`])).trim();
  return (await treeOf(ours)) !== (await treeOf(from));
}

/**
 * Whether merging the ticket's branch into the latest base branch would change nothing there: all it holds was merged, also
 * as one commit, and later merges of the base branch into it do not count.
 */
export async function addsNothing(clone: Clone, { branch, base }: Pick<PartRecord, 'branch' | 'base'>): Promise<boolean> {
  await clone.fetch(base);
  const [ours, theirs] = [await clone.commitOf(`refs/heads/${branch}`), await clone.fetched(base)];
  if (await isWithin(clone, ours, theirs)) return true;
  const merged = await clone.git.run(['merge-tree', '--write-tree', '--no-messages', theirs, ours], { accept: [0, 1], attributesFrom: theirs });
  return merged.code === 0 && merged.stdout.trim() === (await clone.git.text(['rev-parse', '--verify', `${theirs}^{tree}`])).trim();
}

export const isWithin = async (clone: Clone, commit: string, other: string): Promise<boolean> => (await clone.git.run(['merge-base', '--is-ancestor', commit, other], { accept: [0, 1] })).code === 0;

/** Throws when a submodule of the ticket has a change, committed or not: a spec is in the superproject alone. */
export async function assertOnlyFirst(options: PushOptions, ticket: Ref, nothing: string): Promise<void> {
  const { layout, store } = options;
  assertFolders(options, ticket);
  const changed: string[] = [];
  for (const { repo, path } of submodulesOf(store, ticket)) {
    await Clone.use(layout, repo, options, async clone => {
      const known = readyWorktree(ticket, partIn(store, clone, ticket, path), { merging: true });
      const folder = existingFolder(options, ticket, known);
      const open = await changesIn(clone.worktree(folder), folder);
      if (open.length > 0 || (await hasOwnChange(clone, known))) changed.push(`  ${repo} in ${visibleName(path)}`);
    });
  }
  if (changed.length > 0) throw new Error(`A spec is only in the ticket's first repo, but these submodules have changes. ${nothing}\n${changed.join('\n')}`);
}

/**
 * Refuses, before anything connects, a push of a developer's spec pull request anywhere but to the factory's own branch
 * of its worktree: never to the spec's branch, which is the developer's, also when the spec comes from a fork, and never
 * to a spec branch of the factory's, which a developer's spec has none of. A developer's spec from the terminal is on
 * the ticket's own branch, which it pushes.
 */
export function assertNotSpecBranch(store: Store, ticket: Ref, { spec = false }: { spec?: boolean | undefined } = {}): void {
  const record = findSpec(store, ticket);
  if (!isDeveloperSpec(record)) return;
  const at = `Ticket ${ticket.key} of ${ticket.tracker}`;
  if (spec) throw new Error(`${at} is a developer's spec, which has no spec branch of the factory's. Nothing was pushed.`);
  if (isTerminalSpec(record)) return;
  const worktree = recorded(ticket, findWorktree(store, ticket));
  if (worktree.branch.toLowerCase() === record!.branch.toLowerCase() || !worktree.ownBranch) {
    throw new Error(`${at} is a developer's spec, and its worktree is not on a branch of the factory's own: the factory never pushes to the developer's branch ${visibleName(record!.branch)}. Nothing was pushed.`);
  }
}

/** The commit of the ticket's branch in the factory's clone, as the next push would send it. Of the repo at `path`, by default the first. Throws without a worktree. */
export async function branchCommit(options: PushOptions, ticket: Ref, path = ''): Promise<string> {
  const { layout, store } = options;
  const { repo, branch } = recorded(ticket, worktreesOf(store, ticket).find(part => part.path === path));
  return await Clone.use(layout, repo, options, async clone => await clone.commitOf(`refs/heads/${branch}`));
}
