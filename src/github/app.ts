import { sign } from 'node:crypto';
import { visible } from '../visible.ts';
import { Told } from '../told.ts';
import { appKeyCommand, type AppKeys, noAppKey, signingKey } from './app-key.ts';
import { type Answer, ask, GitHub, GitHubError, movedHint, type NewPullRequest, objectOf, openWith, pathOf, type Poster, posterWith, type PullRequest, type Send, unreadable } from './api.ts';
import type { Tokens } from './token.ts';

// A GitHub App that posts for the factory: docs/github-app.md. What GitHub documents about these calls: the table in the
// design of the OpenSpec change github-app-comments. A key or token is never in an error, and only the calls here get one.

/** What the app needs, and what the factory asks for in each token. */
export const APP_RIGHTS = { issues: 'write', pull_requests: 'write' } as const;
/** What an app may have besides. Anything else is too much: whoever has its key could use it. */
export const APP_MAY_READ: readonly string[] = ['metadata', 'contents'];

export interface AppOptions {
  /** Where it is to post. */
  repo: string;
  /** The App ID of the configuration. */
  id: number;
  keys: AppKeys;
  /** The developer's token for the repo: the app's account is looked up with it. */
  tokens: Tokens;
  signal?: AbortSignal | undefined;
  /** Only tests take another server. */
  address?: string | undefined;
}

/** An app that can be used in a repo. */
export interface InstalledApp {
  id: number;
  /** Its name in addresses. Its account's login is `<slug>[bot]`. */
  slug: string;
  /** The id of its account. */
  account: number;
  installation: number;
}

/** An app that signed in for one repo and one step. */
export interface AppClient {
  poster: Poster;
  /** Opens the spec pull request of a story, always as a draft. The only pull request an app opens. */
  createSpecPullRequest(wanted: Omit<NewPullRequest, 'draft'>): Promise<PullRequest>;
}

/** What an app is, as GitHub tells whoever has its key. */
export interface AppIdentity {
  id: number;
  name: string;
  owner: string;
  missing: string[];
  tooMuch: string[];
}

/** A token is asked for again when it lasts shorter than this. */
const RENEW_MS = 5 * 60_000;

const unusable = new WeakSet<Error>();
const cannotBeUsed = <E extends Error>(error: E): E => (unusable.add(error), error);

/**
 * Whether the app cannot be used until a person changes something: its key, where it is installed, whether it is suspended,
 * or its rights. Not for a call without an answer, or one that is to be tried later.
 */
export const isAppUnusable = (error: unknown): boolean => error instanceof Error && unusable.has(error);

const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * What the app signs in with, for calls about itself: from a minute ago, for clocks that differ, and for less than the 10
 * minutes that GitHub allows.
 */
export function signedToken(id: number, key: string, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: String(id) })}`;
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), signingKey(id, key)).toString('base64url')}`;
}

/** `pull_requests` as GitHub's page names it. */
const rightName = (right: string): string => visible(right.replaceAll('_', ' ').replace(/^./, first => first.toUpperCase()));

/** The rights that are missing, and those that are too much, each as `Contents: write`. */
export function rightsOfApp(permissions: unknown, needed: Readonly<Record<string, string>> = APP_RIGHTS): { missing: string[]; tooMuch: string[] } {
  const given = typeof permissions === 'object' && permissions !== null ? (permissions as Record<string, unknown>) : {};
  return {
    missing: Object.entries(needed).filter(([right, level]) => given[right] !== level).map(([right, level]) => `${rightName(right)}: ${level}`),
    tooMuch: Object.entries(given)
      .filter(([right, level]) => (Object.hasOwn(needed, right) ? level !== needed[right] && level !== 'read' : !(APP_MAY_READ.includes(right) && level === 'read')))
      .map(([right, level]) => `${rightName(right)}: ${visible(String(level))}`),
  };
}

/** A call that the app signs with its key. */
async function askSigned({ id, signal, address }: Pick<AppOptions, 'id' | 'signal' | 'address'>, key: string, method: 'GET' | 'POST', path: string, what: string, more: { body?: Record<string, unknown>; accept?: readonly number[] } = {}): Promise<Answer> {
  const hint = (status: number) =>
    status === 401
      ? ` GitHub does not take the key for the app ${id}. It may be the key of another app, or was deleted on GitHub: make another there, and store it with: ${appKeyCommand(id)}. A clock of this computer that is wrong has the same effect, so check it too.`
      : movedHint(status);
  try {
    return await ask({ method, path, what, token: signedToken(id, key), signal, address, hint, ...more });
  } catch (error) {
    // `Told`: the stored key cannot be read.
    throw error instanceof Told || (error instanceof GitHubError && error.status === 401) ? cannotBeUsed(error) : error;
  }
}

/** Which app the key is for, and whether its rights are those the factory needs. Throws when GitHub does not take the key. */
export async function identify({ id, signal, address }: Pick<AppOptions, 'id' | 'signal' | 'address'>, key: string): Promise<AppIdentity> {
  const what = `Asking GitHub about the app ${id}`;
  const { answer, status } = await askSigned({ id, signal, address }, key, 'GET', '/app', what, { accept: [404] });
  if (status === 404) throw new Told(`GitHub knows no app with the id ${id}. The id is on the page of the app, as "App ID".`);
  const { id: found, name, owner, permissions } = objectOf(answer, what);
  const login = (owner as { login?: unknown } | null | undefined)?.login;
  if (typeof found !== 'number' || typeof name !== 'string') throw unreadable(what);
  return { id: found, name, owner: typeof login === 'string' ? login : 'an account GitHub does not name', ...rightsOfApp(permissions) };
}

/**
 * Whether the app can be used in the repo, without asking for a token: its key is stored, GitHub takes it, and the app is
 * installed there, is not suspended and has the rights it needs and no other. Throws with what to do when not.
 */
export async function findApp(options: AppOptions): Promise<InstalledApp> {
  return (await looked(options)).app;
}

async function looked(options: AppOptions): Promise<{ app: InstalledApp; key: string }> {
  const { id, repo, keys, tokens, signal, address } = options;
  const key = await keys(id);
  if (key === undefined) throw cannotBeUsed(noAppKey(id, keys.note?.()));
  const what = `Looking for the GitHub App ${id} in ${repo}`;
  const { status, answer } = await askSigned(options, key, 'GET', `${pathOf(repo)}/installation`, what, { accept: [404] });
  if (status === 404) throw cannotBeUsed(new Told(`The GitHub App ${id} is not installed on ${repo}, so nothing was sent. Install it there: on the page of the app on GitHub, under "Install App", choose this repo.`));
  const { id: installation, app_id: appId, app_slug: slug, suspended_at: suspended, permissions } = objectOf(answer, what);
  if (typeof installation !== 'number' || !Number.isSafeInteger(installation) || installation < 1 || typeof slug !== 'string') throw unreadable(what);
  if (appId !== id) throw new GitHubError(`${what}: GitHub answered with another app, so it was not used`, undefined, true, undefined, what);
  if (suspended !== null && suspended !== undefined) {
    throw cannotBeUsed(new Told(`The GitHub App ${id} is suspended for ${repo}, so nothing was sent. An owner of the account can end that on GitHub, in its settings under "GitHub Apps".`));
  }
  const { missing, tooMuch } = rightsOfApp(permissions);
  if (missing.length > 0 || tooMuch.length > 0) {
    throw cannotBeUsed(new Error(
      `The GitHub App ${id} was not used in ${repo}: ${[missing.length > 0 && `it needs ${quoted(missing)}`, tooMuch.length > 0 && `it may do more than it needs, ${quoted(tooMuch)}`].filter(Boolean).join(', and ')}. ` +
        'Change the rights on the page of the app on GitHub, under "Permissions & events", and then accept the change where it is installed.'
    ));
  }
  // GitHub lets a signed key ask only about the app itself, so its account is read with the developer's token.
  const account = await new GitHub({ repo, tokens, signal, address }).account(`${slug}[bot]`);
  if (account === undefined || !account.bot) throw new GitHubError(`${what}: GitHub does not know the account of the app, so it was not used`, undefined, true, undefined, what);
  return { app: { id, slug, account: account.id, installation }, key };
}

export const quoted = (rights: readonly string[]): string => rights.map(right => `"${right}"`).join(' and ');

/** Signs the app in for one repo, with a token that reaches this repo only and may write only issues and pull requests. The token stays in memory. */
export async function appClient(options: AppOptions): Promise<AppClient> {
  const { app, key } = await looked(options);
  const path = pathOf(options.repo);
  let current = await newToken(options, app, key);
  const send: Send = async (below, call) => {
    if (current.until - Date.now() < RENEW_MS) {
      try {
        current = await newToken(options, app, key);
      } catch (error) {
        // Whatever failed, the call itself was never sent.
        throw new GitHubError((error as Error).message, undefined, false, error instanceof GitHubError ? error.waitUntil : undefined, call.what);
      }
    }
    const hint = (status: number) =>
      status === 401 ? ' GitHub no longer takes the token of the app.' : status === 403 || status === 404 ? ` The GitHub App ${app.id} may no longer have the right "${call.right}" there.` : movedHint(status);
    return await ask({ ...call, method: 'POST', path: `${path}${below}`, token: current.token, signal: options.signal, address: options.address, hint });
  };
  return { poster: posterWith(send, app.account), createSpecPullRequest: async wanted => await openWith(send, { ...wanted, draft: true }) };
}

async function newToken(options: AppOptions, { id, installation }: InstalledApp, key: string): Promise<{ token: string; until: number }> {
  const { repo } = options;
  const name = pathOf(repo).split('/')[3]!;
  const what = `Asking for a token of the GitHub App ${id} for ${repo}`;
  const { answer } = await askSigned(options, key, 'POST', `/app/installations/${installation}/access_tokens`, what, { body: { repositories: [name], permissions: { ...APP_RIGHTS } } });
  const { token, expires_at: expires, permissions, repositories } = objectOf(answer, what);
  const until = typeof expires === 'string' ? Date.parse(expires) : NaN;
  // The length is GitHub's: since April 2026 it can be much longer than 40 characters.
  if (typeof token !== 'string' || !/^ghs_[\x21-\x7e]+$/.test(token) || !Number.isFinite(until)) throw unreadable(what);
  const { missing, tooMuch } = rightsOfApp(permissions);
  const others = Array.isArray(repositories) ? repositories.filter(one => String((one as { full_name?: unknown } | null)?.full_name).toLowerCase() !== repo.slice('github.com/'.length).toLowerCase()) : [];
  const reads = Object.keys((permissions ?? {}) as object).filter(right => right !== 'metadata' && !Object.hasOwn(APP_RIGHTS, right)).map(rightName);
  if (missing.length > 0 || tooMuch.length > 0 || reads.length > 0 || others.length > 0) {
    throw new GitHubError(`${what}: GitHub gave a token for something else than was asked for, so it was not used`, undefined, true, undefined, what);
  }
  return { token, until };
}
