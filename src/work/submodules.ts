import type { Layout } from '../layout.ts';
import { readProject, reposIn } from '../config/machine.ts';
import { type Account, GitHub } from '../github/api.ts';
import { credentialStore } from '../credentials/store.ts';
import { noToken, storedTokens } from '../github/token.ts';
import { GitError } from '../git.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { findWorktree } from '../state/worktrees.ts';
import { visibleName } from '../visible.ts';
import { Clone, type CloneOptions } from '../worktree/clone.ts';
import { type Submodule, submodulesOf } from '../worktree/worktrees.ts';

export interface SubmoduleOptions extends CloneOptions {
  layout: Layout;
  store: Store;
  /** Only tests take another server for GitHub's API. */
  address?: string | undefined;
}

/** The repos of a ticket may not be used together as they are. Nothing was made. */
export class SubmodulesRefused extends Error {}

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Checks the token of a ticket's repo and those of its submodules, and returns the submodules: those of its worktree when it
 * has one, or else those that the machine configuration lists for `repo`. Throws, before anything is made, when a token is
 * missing or refused, when one of the worktree's is not listed any more, and when private code would get into a public
 * repo: design decision 7 of superprojects; also when the token of one that the ticket may change is of another GitHub
 * account, as `wozka watch` does not read such a repo. A submodule is only for reading without a token, or when it is public and the
 * superproject is not. What was recorded with the worktree stays.
 */
export async function checkRepos(options: SubmoduleOptions, ticket: Ref | undefined, repo: string): Promise<Submodule[]> {
  const { layout, store } = options;
  const tokens = options.tokens ?? storedTokens(credentialStore(layout));
  const gitHubOf = (name: string) => new GitHub({ repo: name, tokens, signal: options.signal, address: options.address });
  const superproject = await gitHubOf(repo).checkToken();

  const project = readProject(layout.config, repo);
  // Of the repo itself, not of one that is listed as a submodule there.
  const listed = project !== undefined && project.repos.some(name => sameRepo(name, repo)) ? (project.submodules ?? []) : [];
  const known = ticket === undefined || findWorktree(store, ticket) === undefined ? undefined : submodulesOf(store, ticket);
  const gone = known?.find(part => !listed.some(name => sameRepo(name, part.repo)));
  if (gone !== undefined) {
    throw new SubmodulesRefused(`Ticket ${ticket!.key} of ${ticket!.tracker} works on ${gone.repo} too, which is no longer in the \`submodules\` of ${repo} in the machine configuration. Nothing was started. List it again, or end the ticket.`);
  }

  const found: Submodule[] = [];
  let owner: Account | undefined;
  for (const { repo: name, readOnly: recorded } of known ?? listed.map(name => ({ repo: name, readOnly: undefined }))) {
    const hasToken = (await tokens(name)) !== undefined;
    if (!hasToken) {
      // Without signing in: only a public repo answers.
      if (recorded === false || !(await isPublic(options, name))) throw noToken(name, tokens.note?.());
      found.push({ repo: name, readOnly: true });
      continue;
    }
    const { visibility } = await gitHubOf(name).checkToken();
    if (superproject.visibility === 'public' && visibility !== 'public') {
      throw new SubmodulesRefused(`${repo} is public, but its submodule ${name} is not: what an agent reads there could end up in a public issue or pull request. Nothing was started. Take ${name} out of the \`submodules\` in the machine configuration.`);
    }
    const exposed = visibility === 'public' && superproject.visibility !== 'public';
    if (exposed && recorded === false) {
      throw new SubmodulesRefused(`The submodule ${name} is public now, and ${repo} is not, so the work of ticket ${ticket!.key} of ${ticket!.tracker} may not be pushed there. Nothing was started.`);
    }
    const readOnly = recorded ?? exposed;
    if (!readOnly) {
      owner ??= await gitHubOf(repo).tokenOwner();
      const theirs = await gitHubOf(name).tokenOwner();
      if (theirs.id !== owner.id) {
        throw new SubmodulesRefused(`The token for the submodule ${name} belongs to ${theirs.login}, and the one for ${repo} to ${owner.login}. The factory works for one GitHub account, and \`wozka watch\` would not see a pull request there. Nothing was started. Give it a token of ${owner.login} for ${name}.`);
      }
    }
    found.push({ repo: name, readOnly });
  }
  return found;
}

/** Whether git gets an answer from the repo without a token. Throws when that could not be found out. */
async function isPublic(options: SubmoduleOptions, repo: string): Promise<boolean> {
  try {
    await Clone.use(options.layout, repo, { ...options, tokens: async () => undefined }, clone => clone.remoteBranches());
    return true;
  } catch (error) {
    // GitHub says of a private repo that it is not there, or asks for a name.
    if (error instanceof GitError && /could not read Username|Authentication (?:failed|required)|not found|\b40[134]\b/i.test(error.message)) return false;
    throw error;
  }
}

/** For a repo that is listed as a submodule: its superproject, where its tickets and specs belong. */
export function superprojectOf(layout: Pick<Layout, 'config'>, repo: string): string | undefined {
  const project = readProject(layout.config, repo);
  return project === undefined || !reposIn(project).slice(project.repos.length).some(name => sameRepo(name, repo)) ? undefined : visibleName(project.repos[0]!);
}
