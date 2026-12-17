// The real GitHub, for the tests in this folder. They run only when asked for: docs/testing.md.
import { beforeAll, describe } from 'bun:test';
import { GitHub } from '../src/github/api.ts';
import { keychainTokens, noToken } from '../src/github/token.ts';
import { Git, initRepo } from '../src/git.ts';
import { onGitHub } from '../src/worktree/clone.ts';
import type { GitHubPlace } from '../test/github-contract.ts';
import { tempDir } from '../test/helpers.ts';

const named = process.env.WOZKA_TEST_GITHUB ?? '';
const tokens = keychainTokens();

/** Reported as skipped unless the developer names a repo made for tests. */
export function describeReal(name: string, tests: () => void): void {
  if (named === '') return describe.skip(name, tests);
  describe(name, () => {
    beforeAll(async () => {
      if ((await tokens(named)) === undefined) throw noToken(named);
    });
    tests();
  });
}

export function realGitHub(): GitHubPlace {
  const { url } = onGitHub(named);
  return {
    repo: named, tokens, url,
    async clean(branches) {
      const dir = `${tempDir()}/clean.git`;
      await initRepo(dir, { bare: true });
      const git = new Git(dir, { signIn: { url, token: () => tokens(named) } });
      const left: string[] = [];
      for (const branch of branches) {
        const ref = `refs/heads/${branch}`;
        try {
          if ((await git.text(['ls-remote', url, ref], { network: true })) === '') continue;
          const main = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(await git.text(['ls-remote', '--symref', url, 'HEAD'], { network: true }))![1]!;
          // GitHub closes the pull requests of a branch with it.
          await git.text(['push', url, `:${ref}`], { network: true });
          const open = await new GitHub({ repo: named, tokens }).openPullRequest(branch, main);
          if (open !== undefined) left.push(open.url);
        } catch (error) {
          left.push(`the branch ${branch} (${(error as Error).message})`);
        }
      }
      if (left.length > 0) throw new Error(`Not cleaned up in ${named}: ${left.join(', ')}`);
    },
  };
}
