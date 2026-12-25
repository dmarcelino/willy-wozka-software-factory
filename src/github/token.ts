import { credentialCommand, type CredentialKind, type CredentialStore, type Reader, readerOf } from '../credentials/store.ts';
import { checkedRepo } from '../worktree/names.ts';
import { Told } from '../told.ts';

/** The token for a repo, or undefined when the developer stored none. Read again for each call that needs it. */
export type Tokens = Reader<string>;

/** The tokens that the developer stored. */
export const storedTokens = (store: CredentialStore): Tokens =>
  readerOf(store, async repo => {
    const token = await store.read(GITHUB_TOKEN.service, accountOf(repo), GITHUB_TOKEN.what(repo));
    if (token !== undefined) assertFineGrained(repo, token);
    return token;
  });

/** GitHub sees no upper and lower case, but the credential store does. */
const accountOf = (repo: string): string => checkedRepo(repo).toLowerCase();

/**
 * Tokens are stored by the name of their repo, and not under the service for secrets of sandboxes: no name of such a
 * secret can lead to a token.
 */
export const GITHUB_TOKEN: CredentialKind = {
  kind: 'github-token',
  service: 'wozka-github',
  names: 'a repo, such as github.com/acme/webshop',
  account: name => {
    try {
      return accountOf(name);
    } catch {
      return undefined;
    }
  },
  what: repo => `GitHub token for ${repo}`,
  from: typed => typed.trim(),
  check: (repo, token) => assertFineGrained(repo, token),
};

/** The rights a token needs for everything the factory does. */
export const RIGHTS = 'write access to "Contents", "Pull requests" and "Issues", for this repo only';

/** How the developer stores the token for a repo, also in the place of another. */
export const tokenCommand = (repo: string): string => credentialCommand(GITHUB_TOKEN, accountOf(repo));

/** `note` is what the reader of the tokens has to add. */
export const noToken = (repo: string, note = ''): Told =>
  new Told(`There is no GitHub token for ${repo}, so nothing was sent.${note} Make a fine-grained token with ${RIGHTS}. Then store it, and paste it when asked: ${tokenCommand(repo)}`);

/** Whether an error says that. The callers of GitHub put it into an error of their own. */
export const saysNoToken = (repo: string, message: string): boolean => message.startsWith(noToken(repo).message.split(' Make ')[0]!);

export const notValid = (repo: string): string => `The GitHub token for ${repo} is not valid, or has expired. Put another in its place: ${tokenCommand(repo)}`;

/** Before it is sent anywhere. The start is what GitHub documents, and the rest can be put into a header as it is. */
export function assertFineGrained(repo: string, token: string): void {
  if (/^github_pat_[A-Za-z0-9_]+$/.test(token)) return;
  throw new Error(
    `The GitHub token for ${repo} is not a fine-grained one, so it was not used. Such a token starts with github_pat_. ` +
      `Make one with ${RIGHTS}, and put it in the place of the other: ${tokenCommand(repo)}`
  );
}

/** The header with which git and git-lfs sign in. */
export const basicHeader = (token: string): string => `Authorization: Basic ${basic(token)}`;
const basic = (token: string): string => Buffer.from(`x-access-token:${token}`).toString('base64');

/** A text without the token, in either of the forms it is sent in. For errors: a server can repeat what it got. */
export function withoutToken(text: string, token: string | undefined): string {
  return token === undefined ? text : text.replaceAll(token, '[token]').replaceAll(basic(token), '[token]');
}
