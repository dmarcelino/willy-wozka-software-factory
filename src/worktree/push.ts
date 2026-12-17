import { type KnownSecrets, searchCommits } from '../outgoing/secrets.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone } from './clone.ts';
import { missingInLfs, readyWorktree } from './commit.ts';
import { recorded, type WorktreeOptions } from './worktrees.ts';

/** `current`: GitHub had it already. `moved`: the branch has commits there that the worktree does not have, and nothing was pushed. */
export interface PushResult {
  result: 'pushed' | 'current' | 'moved';
  commit: string;
}

/**
 * Pushes the commits of a ticket to the branch that is recorded for it, with their LFS files. Never by force, and nothing
 * else. Throws, and pushes nothing, when one of the secrets is in them.
 */
export async function pushWorktree(options: Pick<WorktreeOptions, 'layout' | 'store' | 'remote' | 'gitLfs' | 'tokens' | 'signal' | 'waitMs'>, ticket: Ref, secrets: KnownSecrets): Promise<PushResult> {
  const { layout, store } = options;
  const { repo } = recorded(ticket, findWorktree(store, ticket));
  return await Clone.use(layout, repo, options, async clone => {
    const { branch, base } = readyWorktree(clone, ticket, findWorktree(store, ticket));
    const commit = await clone.commitOf(`refs/heads/${branch}`);
    const { main, commits } = await clone.remoteBranches(branch, base);
    for (const [other, what] of [[base, 'the base branch of the ticket'], [main, `the default branch of ${repo}`]] as const) {
      if (other?.toLowerCase() === branch.toLowerCase()) throw new Error(`${branch} is ${what}, so nothing was pushed`);
    }
    const there = commits.get(branch);
    if (there === commit) return { result: 'current', commit };
    // 128: this clone has never seen that commit.
    if (there !== undefined && (await clone.git.run(['merge-base', '--is-ancestor', there, commit], { accept: [0, 1, 128] })).code !== 0) return { result: 'moved', commit };

    const known = ['--glob=refs/remotes/origin/*'];
    const pointers = await searchCommits(clone, commit, known, secrets);
    const here = pointers.filter(({ sha256 }) => clone.lfsFile(sha256) !== undefined);
    const missing = await missingInLfs(clone, commit, known, pointers);
    if (missing.length > 0) {
      throw new Error(`These files are in Git LFS, but their content is not there, so nothing was pushed:\n${missing.map(file => `  ${visibleName(file)}`).join('\n')}`);
    }
    if (here.length > 0) await clone.uploadLfs([...new Set(here.map(({ sha256 }) => sha256))]);
    return { result: await clone.push(commit, branch), commit };
  });
}
