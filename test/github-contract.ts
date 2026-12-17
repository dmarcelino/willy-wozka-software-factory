// What the factory takes for granted about GitHub. `github-api.test.ts` tries it with the stand-in, and `github/contract.test.ts` with GitHub itself.
import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { GitHub, type GitHubError } from '../src/github/api.ts';
import type { Tokens } from '../src/github/token.ts';
import { Git, initRepo } from '../src/git.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir } from './helpers.ts';

export interface GitHubPlace {
  repo: string;
  tokens: Tokens;
  url: string;
  /** The server of the API. Undefined for GitHub itself. */
  address?: string | undefined;
  protocol?: 'http';
  /** Removes the branches that a test made, with their pull requests. Throws with the name of what is left. */
  clean: (branches: readonly string[]) => Promise<void>;
}

/** A call of the factory's own git on a repo with one new commit on the default branch of the place. */
async function cloned({ url, repo, tokens, protocol }: GitHubPlace) {
  const dir = tempDir();
  const clone = `${dir}/clone.git`;
  await initRepo(clone, { bare: true });
  const git = new Git(clone, { protocol, signIn: { url, token: () => tokens(repo) } });
  const said = await git.text(['ls-remote', '--symref', url, 'HEAD'], { network: true });
  const main = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(said)![1]!;
  await git.text(['fetch', '--quiet', '--no-tags', url, `+refs/heads/${main}:refs/heads/start`], { network: true });
  const commit = async (parent: string, message: string) => (await git.text(['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], { author: AUTHOR })).trim();
  return { git, main, commit, push: (commit: string, branch: string) => git.run(['push', '--porcelain', url, `${commit}:refs/heads/${branch}`], { network: true, accept: [0, 1] }) };
}

export function describeGitHub(place: () => GitHubPlace): void {
  const gitHub = () => {
    const { repo, tokens, address } = place();
    return new GitHub({ repo, tokens, address });
  };
  /** Does `work` with a branch of its own, and cleans up, also after a failure. */
  const withBranch = async (work: (branch: string) => Promise<void>) => {
    const branch = `wozka/contract-${randomBytes(4).toString('hex')}`;
    try {
      await work(branch);
    } finally {
      await place().clean([branch]);
    }
  };
  const refusal = (call: Promise<unknown>) => call.then(() => undefined, (error: GitHubError) => error);

  test('GET of the repo and of its administration settings: the token passes the check', async () => {
    await gitHub().checkToken();
  });

  test('git: a push of a new branch, of a later commit, and one that is no fast-forward', () => withBranch(async branch => {
    const { commit, push } = await cloned(place());
    const [one, other] = [await commit('start', 'one'), await commit('start', 'other')];
    expect((await push(one, branch)).stdout).toContain('[new branch]');
    expect((await push(one, branch)).stdout).toContain('[up to date]');
    const refused = await push(other, branch);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toMatch(/^!\t\S+\t\[rejected\] \((?:fetch first|non-fast-forward)\)$/m);
    expect((await push(await commit(one, 'two'), branch)).code).toBe(0);
  }));

  test('POST and GET /pulls: a pull request is found by its branch, and there is no second one', () => withBranch(async branch => {
    const { main, commit, push } = await cloned(place());
    const wanted = { branch, base: main, title: Outgoing.title('Contract'), text: Outgoing.comment('For a test.', place().repo), draft: true };
    expect(await gitHub().openPullRequest(branch, main)).toBeUndefined();
    expect(await refusal(gitHub().createPullRequest(wanted))).toMatchObject({ status: 422, refused: true });
    await push(await commit('start', 'one'), branch);
    const made = await gitHub().createPullRequest(wanted);
    expect(await gitHub().openPullRequest(branch, main)).toEqual(made);
    expect(await gitHub().openPullRequest(`${branch}-x`, main)).toBeUndefined();
    const again = await refusal(gitHub().createPullRequest(wanted));
    expect(again).toMatchObject({ status: 422 });
    expect(again!.message).toContain('already exists');
    expect(await gitHub().comment(made.number, Outgoing.comment('A comment for a test.', place().repo))).toMatch(/^comment-\d+$/);
  }));
}
