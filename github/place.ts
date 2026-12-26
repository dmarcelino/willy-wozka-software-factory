// The real GitHub, for the tests in this folder. They run only when asked for: docs/testing.md.
import { beforeAll, describe } from 'bun:test';
import { GitHub } from '../src/github/api.ts';
import { credentialStore } from '../src/credentials/store.ts';
import { noToken, storedTokens } from '../src/github/token.ts';
import { layoutOf, resolveHome } from '../src/layout.ts';
import { Git, initRepo } from '../src/git.ts';
import { onGitHub } from '../src/worktree/clone.ts';
import type { GitHubPlace, IssueActs } from '../test/github-contract.ts';
import { tempDir } from '../test/helpers.ts';

export const named = process.env.WOZKA_TEST_GITHUB ?? '';
/** The credentials of the person who runs the tests. */
export const credentials = credentialStore(layoutOf(resolveHome(process.env)));
export const tokens = storedTokens(credentials);

/** The second account's token, kept for these tests alone. */
export const SECOND = 'wozka-github-test-second';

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

/** A call that the factory never makes, for the tests alone. */
async function asOwner(method: string, path: string, body?: Record<string, unknown>): Promise<Record<string, any>> {
  return await asHolder((await tokens(named))!, method, path, body);
}

/** A call with another token, such as that of the second account. */
export async function asHolder(token: string, method: string, path: string, body?: Record<string, unknown>): Promise<Record<string, any>> {
  const answer = await fetch(`https://api.github.com/repos/${named.slice('github.com/'.length)}${path}`, {
    method, redirect: 'manual',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'content-type': 'application/json', 'user-agent': 'willy-wozka-software-factory-tests' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  if (!answer.ok) throw new Error(`${method} ${path} failed: GitHub answered ${answer.status}`);
  return answer.status === 204 ? {} : ((await answer.json()) as Record<string, any>);
}

export const asDeveloper = async (method: string, path: string, body?: Record<string, unknown>) => await asHolder((await tokens(named))!, method, path, body);

const acts: IssueActs = {
  issue: async title => (await asOwner('POST', '/issues', { title, body: 'Made by the tests of the factory. It can be closed.' })).number,
  label: async (number, label) => void (await asOwner('POST', `/issues/${number}/labels`, { labels: [label] })),
  assign: async (number, login) => void (await asOwner('POST', `/issues/${number}/assignees`, { assignees: [login] })),
  comment: async (number, body) => (await asOwner('POST', `/issues/${number}/comments`, { body })).id,
  edit: async (id, body) => void (await asOwner('PATCH', `/issues/comments/${id}`, { body })),
  editText: async (number, fields) => void (await asOwner('PATCH', `/issues/${number}`, fields)),
  close: async number => void (await asOwner('PATCH', `/issues/${number}`, { state: 'closed' })),
  async review(number, comment) {
    const made = await asOwner('POST', `/pulls/${number}/reviews`, { event: 'COMMENT', body: '', comments: [comment] });
    const listed = (await asOwner('GET', `/pulls/${number}/reviews/${made.id}/comments`)) as unknown as Record<string, any>[];
    return { review: made.id, comment: listed[0]!.id };
  },
  ready: async number => await asGraphQL('mutation Ready($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }', number),
  draft: async number => await asGraphQL('mutation Draft($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { clientMutationId } }', number),
};

/** A GraphQL mutation on a pull request, which GitHub offers only there, as the owner of the token. */
async function asGraphQL(query: string, number: number): Promise<void> {
  const { node_id: id } = await asOwner('GET', `/pulls/${number}`);
  const answer = await fetch('https://api.github.com/graphql', {
    method: 'POST', redirect: 'manual',
    headers: { authorization: `Bearer ${(await tokens(named))!}`, 'content-type': 'application/json', 'user-agent': 'willy-wozka-software-factory-tests' },
    body: JSON.stringify({ query, variables: { id } }),
  });
  const { errors } = (await answer.json()) as { errors?: unknown[] };
  if (!answer.ok || (errors?.length ?? 0) > 0) throw new Error(`A GraphQL call on pull request ${number} failed: GitHub answered ${answer.status}`);
}

export function realGitHub(): GitHubPlace {
  const { url } = onGitHub(named);
  return {
    repo: named, tokens, url, acts,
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
          // GitHub closes the pull requests of a branch with it, a few seconds later.
          await git.text(['push', url, `:${ref}`], { network: true });
          let open = await new GitHub({ repo: named, tokens }).openPullRequest(branch, main);
          for (const until = Date.now() + 60_000; open !== undefined && Date.now() < until; ) {
            await Bun.sleep(3000);
            open = await new GitHub({ repo: named, tokens }).openPullRequest(branch, main);
          }
          if (open !== undefined) left.push(open.url);
        } catch (error) {
          left.push(`the branch ${branch} (${(error as Error).message})`);
        }
      }
      if (left.length > 0) throw new Error(`Not cleaned up in ${named}: ${left.join(', ')}`);
    },
  };
}
