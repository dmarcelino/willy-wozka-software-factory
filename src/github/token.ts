import { addCommand, readKeychain } from '../keychain.ts';
import { checkedRepo } from '../worktree/names.ts';
import { Told } from '../told.ts';

/**
 * Under this service the tokens are in the keychain, by the name of their repo. Not under the one for secrets of
 * sandboxes: no name of such a secret can lead to a token.
 */
const SERVICE = 'wozka-github';

/** The token for a repo, or undefined when the developer stored none. Read again for each call that needs it. */
export type Tokens = (repo: string) => Promise<string | undefined>;

/** The tokens in the keychain of macOS. Only tests take another program. */
export function keychainTokens(program?: string): Tokens {
  return async repo => {
    const token = await readKeychain(SERVICE, accountOf(repo), `GitHub token for ${repo}`, program);
    if (token !== undefined) assertFineGrained(repo, token);
    return token;
  };
}

/** GitHub sees no upper and lower case, but the keychain does. */
const accountOf = (repo: string): string => checkedRepo(repo).toLowerCase();

/** The rights a token needs for everything the factory does. */
export const RIGHTS = 'write access to "Contents", "Pull requests" and "Issues", for this repo only';

/** How the developer adds the token for a repo. */
export const tokenCommand = (repo: string): string => addCommand(SERVICE, accountOf(repo));

/** The same for one that is there already. `-w` has to stay at the end: it takes what follows for the token. */
export const replaceCommand = (repo: string): string => tokenCommand(repo).replace(/ -w$/, ' -U -w');

export function noToken(repo: string): Told {
  return new Told(`There is no GitHub token for ${repo}, so nothing was sent. Make a fine-grained token with ${RIGHTS}. Then add it, and paste it when asked: ${tokenCommand(repo)}`);
}

export const notValid = (repo: string): string => `The GitHub token for ${repo} is not valid, or has expired. Put another in its place: ${replaceCommand(repo)}`;

/** Before it is sent anywhere. The start is what GitHub documents, and the rest can be put into a header as it is. */
export function assertFineGrained(repo: string, token: string): void {
  if (/^github_pat_[A-Za-z0-9_]+$/.test(token)) return;
  throw new Error(
    `The GitHub token for ${repo} is not a fine-grained one, so it was not used. Such a token starts with github_pat_. ` +
      `Make one with ${RIGHTS}, and put it in the place of the other: ${replaceCommand(repo)}`
  );
}

/** The header with which git and git-lfs sign in. */
export const basicHeader = (token: string): string => `Authorization: Basic ${basic(token)}`;
const basic = (token: string): string => Buffer.from(`x-access-token:${token}`).toString('base64');

/** A text without the token, in either of the forms it is sent in. For errors: a server can repeat what it got. */
export function withoutToken(text: string, token: string | undefined): string {
  return token === undefined ? text : text.replaceAll(token, '[token]').replaceAll(basic(token), '[token]');
}
