import { type KnownSecrets, searchCommits } from '../outgoing/secrets.ts';
import { findPull } from '../pull/records.ts';
import { changeOf, isDeveloperSpec, isTerminalSpec } from '../spec/developer.ts';
import { beginSpecIn, findSpec, recordSpecPushIn, specBranchOf } from '../spec/records.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone } from './clone.ts';
import { missingInLfs, readyWorktree } from './commit.ts';
import { recorded, type WorktreeOptions } from './worktrees.ts';

/**
 * `current`: GitHub had it already. `moved`: the branch has commits there that the worktree does not have, and nothing was
 * pushed. For the spec, `change` names the ticket's OpenSpec change.
 */
export interface PushResult {
  result: 'pushed' | 'current' | 'moved';
  commit: string;
  change?: string | undefined;
}

/**
 * Pushes the commits of a ticket to the branch that is recorded for it, with their LFS files, or with `spec` to its spec
 * branch. Never by force, and nothing else. Throws, and pushes nothing, when one of the secrets is in them, or for the
 * spec when its commits do not add exactly one OpenSpec change.
 */
export async function pushWorktree(
  options: Pick<WorktreeOptions, 'layout' | 'store' | 'remote' | 'gitLfs' | 'tokens' | 'signal' | 'waitMs'>,
  ticket: Ref,
  secrets: KnownSecrets,
  { spec = false }: { spec?: boolean | undefined } = {}
): Promise<PushResult> {
  const { layout, store } = options;
  const { repo } = recorded(ticket, findWorktree(store, ticket));
  // Before anything connects: the token reaches only the repo, and a branch of the same name there is not the fork's.
  if (findPull(store, ticket)?.fork === true) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is a pull request from a fork, and the factory cannot push to a fork. Nothing was pushed.`);
  assertNotSpecBranch(store, ticket, { spec });
  return await Clone.use(layout, repo, options, async clone => {
    const { branch: own, base } = readyWorktree(clone, ticket, findWorktree(store, ticket));
    const branch = spec ? specBranchOf(own) : own;
    const commit = await clone.commitOf(`refs/heads/${own}`);
    // From the factory's own git, before anything is sent.
    const change = spec ? await changeOf(clone, commit, base) : undefined;
    const { main, commits } = await clone.remoteBranches(branch, base);
    for (const [other, what] of [[base, 'the base branch of the ticket'], [main, `the default branch of ${repo}`]] as const) {
      if (other?.toLowerCase() === branch.toLowerCase()) throw new Error(`${branch} is ${what}, so nothing was pushed`);
    }
    const there = commits.get(branch);
    // Whether GitHub had the spec branch, recorded before the factory's first push to it: only one it made is the factory's.
    if (spec) store.transaction(db => beginSpecIn(db, ticket, { repo, branch, exists: there !== undefined }));
    const done = (result: PushResult['result']): PushResult => {
      if (spec && result !== 'moved') store.transaction(db => recordSpecPushIn(db, ticket, { commit, change: change! }));
      return { result, commit, ...(spec && { change }) };
    };
    if (there === commit) return done('current');
    // 128: this clone has never seen that commit.
    if (there !== undefined && (await clone.git.run(['merge-base', '--is-ancestor', there, commit], { accept: [0, 1, 128] })).code !== 0) return done('moved');

    const known = ['--glob=refs/remotes/origin/*'];
    const pointers = await searchCommits(clone, commit, known, secrets);
    const here = pointers.filter(({ sha256 }) => clone.lfsFile(sha256) !== undefined);
    const missing = await missingInLfs(clone, commit, known, pointers);
    if (missing.length > 0) {
      throw new Error(`These files are in Git LFS, but their content is not there, so nothing was pushed:\n${missing.map(file => `  ${visibleName(file)}`).join('\n')}`);
    }
    if (here.length > 0) await clone.uploadLfs([...new Set(here.map(({ sha256 }) => sha256))]);
    return done(await clone.push(commit, branch));
  });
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

/** The commit of the ticket's branch in the factory's clone, as the next push would send it. Throws without a worktree. */
export async function branchCommit(options: Pick<WorktreeOptions, 'layout' | 'store' | 'remote' | 'gitLfs' | 'tokens' | 'signal' | 'waitMs'>, ticket: Ref): Promise<string> {
  const { layout, store } = options;
  const { repo, branch } = recorded(ticket, findWorktree(store, ticket));
  return await Clone.use(layout, repo, options, async clone => await clone.commitOf(`refs/heads/${branch}`));
}
