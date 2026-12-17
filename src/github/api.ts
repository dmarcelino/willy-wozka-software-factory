import { createHash } from 'node:crypto';
import { shorten } from '../archon.ts';
import type { Outgoing } from '../outgoing/text.ts';
import { visible } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { noToken, notValid, replaceCommand, type Tokens, withoutToken } from './token.ts';

// The only file that calls GitHub's API. What GitHub documents about these calls: the tables in the design of the
// OpenSpec change host-steps.
const ADDRESS = 'https://api.github.com';
const LIMIT_MS = 60_000;

/** A call failed. Without a `status` there was no answer. Unless it was never `sent`, nobody knows then whether it was carried out. */
export class GitHubError extends Error {
  constructor(message: string, readonly status?: number | undefined, readonly sent = true) {
    super(message);
  }

  /** Whether GitHub certainly did not do it. */
  get refused(): boolean {
    return !this.sent || (this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408);
  }
}

export interface PullRequest {
  number: number;
  url: string;
}

export interface GitHubOptions {
  repo: string;
  tokens: Tokens;
  signal?: AbortSignal | undefined;
  /** Only tests take another server. */
  address?: string | undefined;
}

interface Call {
  /** What the call is for, in words for an error. */
  what: string;
  /** The right that it needs. */
  right: string;
  body?: Record<string, unknown>;
  /** The refusals that are an answer. */
  accept?: readonly number[];
}

/** GitHub, for one repo. Every call reads the token again. */
export class GitHub {
  private readonly path: string;
  private readonly owner: string;

  constructor(private readonly options: GitHubOptions) {
    const [, owner, name] = checkedRepo(options.repo).split('/') as [string, string, string];
    this.owner = owner;
    this.path = `/repos/${owner}/${name}`;
  }

  /**
   * Throws unless the token is one the factory may write with. Call it before the first write. It cannot see whether the
   * token reaches other repos or may change workflow files: GitHub has no call that says so.
   */
  async checkToken(): Promise<void> {
    const { repo } = this.options;
    const found = await this.call('GET', '', { what: `Reading ${repo}`, right: 'Contents: read', accept: [404] });
    if (found.status === 404) throw new Error(`The GitHub token for ${repo} does not reach that repo, so nothing was sent. Choose the repo in the settings of the token, or put another in its place: ${replaceCommand(repo)}`);
    const settings = await this.call('GET', '/actions/permissions', { what: `Looking whether the token can read the administration settings of ${repo}`, right: '', accept: [403, 404] });
    // 403 is also the answer to somebody who asks too often, and `call` throws for that one.
    if (settings.status === 200) {
      throw new Error(`The GitHub token for ${repo} can read the administration settings of the repo, so it was not used. Remove "Administration" from the rights of the token on GitHub.`);
    }
  }

  /** The open pull request from a branch of the repo, if there is one. */
  async openPullRequest(branch: string, base: string): Promise<PullRequest | undefined> {
    const query = new URLSearchParams({ state: 'open', head: `${this.owner}:${branch}`, base });
    const { answer } = await this.call('GET', `/pulls?${query}`, { what: `Looking for a pull request of ${visible(branch)}`, right: 'Pull requests: read' });
    if (!Array.isArray(answer)) throw unreadable('Looking for a pull request');
    // GitHub leaves out a filter that it does not understand, and then shows all of them.
    const own = (answer as Record<string, any>[]).find(({ head, base: to }) => head?.ref === branch && to?.ref === base && head?.repo?.full_name?.toLowerCase() === this.fullName);
    return own && pullRequestOf(own);
  }

  async createPullRequest({ branch, base, title, text, draft }: { branch: string; base: string; title: Outgoing<'title'>; text: Outgoing<'text'>; draft: boolean }): Promise<PullRequest> {
    const { answer } = await this.call('POST', '/pulls', {
      what: `Opening a pull request from ${visible(branch)} to ${visible(base)}`, right: 'Pull requests: write',
      body: { title: title.text, head: branch, base, body: text.text, draft, maintainer_can_modify: false },
    });
    return pullRequestOf(answer);
  }

  /** Posts a comment on an issue or a pull request, and returns its id. */
  async comment(number: number, text: Outgoing<'text'>): Promise<string> {
    const { answer } = await this.call('POST', `/issues/${number}/comments`, { what: `Posting a comment on #${number}`, right: 'Issues: write', body: { body: text.text } });
    const { id } = (answer ?? {}) as { id?: unknown };
    if (typeof id !== 'number') throw unreadable('Posting a comment');
    // GitHub numbers the comments of reviews on their own.
    return `comment-${id}`;
  }

  private get fullName(): string {
    return this.path.slice('/repos/'.length).toLowerCase();
  }

  /** Never repeats a call by itself: one that writes could be carried out twice. */
  private async call(method: 'GET' | 'POST', path: string, { what, right, body, accept = [] }: Call): Promise<{ status: number; answer: unknown }> {
    const { repo, tokens, signal, address = ADDRESS } = this.options;
    let token: string | undefined;
    try {
      token = await tokens(repo);
      if (token === undefined) throw noToken(repo);
    } catch (error) {
      throw new GitHubError((error as Error).message, undefined, false);
    }
    let response: Response;
    let text: string;
    const limit = AbortSignal.timeout(LIMIT_MS);
    try {
      response = await fetch(`${address}${this.path}${path}`, {
        method,
        headers: {
          accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'willy-wozka-software-factory',
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
        // Another server must not get the token.
        redirect: 'manual',
        signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
      });
      text = await response.text();
    } catch (error) {
      throw new GitHubError(withoutToken(`${what} failed: no answer from GitHub (${(error as Error).message})`, token));
    }
    const { status, headers } = response;
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = undefined;
    }
    const wait = waitUntil(status, headers, messageOf(answer));
    if (wait !== undefined) throw new GitHubError(`${what} failed: GitHub got too many requests (${status}). Try again after ${wait}.`, status);
    if (status >= 200 && status < 300) {
      if (answer === undefined) throw unreadable(what);
      return { status, answer };
    }
    if (accept.includes(status)) return { status, answer };
    const said = withoutToken(visible(shorten(messageOf(answer) ?? text, 500)), token);
    throw new GitHubError(`${what} failed: GitHub answered ${status}${said === '' ? '' : `, "${said}"`}.${hint(status, repo, right)}`, status);
  }
}

/** What to do about a refusal. */
function hint(status: number, repo: string, right: string): string {
  if (status === 401) return ` ${notValid(repo)}`;
  if (status === 403 || status === 404) return ` The token may lack the right "${right}".`;
  if (status >= 300 && status < 400) return ' The repo may have been renamed or moved. The factory does not follow that with a token.';
  return '';
}

/** When GitHub asks to wait, the moment until which. A 403 can mean that too. */
function waitUntil(status: number, headers: Headers, said = ''): string | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const [after, reset] = [Number(headers.get('retry-after') ?? NaN), Number(headers.get('x-ratelimit-reset') ?? NaN)];
  if (Number.isFinite(after)) return new Date(Date.now() + after * 1000).toISOString();
  if (headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset)) return new Date(reset * 1000).toISOString();
  // Its second limit can come with nothing but a message. GitHub then asks to wait for at least a minute.
  return status === 429 || /rate limit|abuse detection/i.test(said) ? new Date(Date.now() + 60_000).toISOString() : undefined;
}

/** GitHub says what is wrong in a message, and often more in a list. */
function messageOf(answer: unknown): string | undefined {
  const { message, errors } = (answer ?? {}) as { message?: unknown; errors?: unknown };
  if (typeof message !== 'string') return undefined;
  const more = Array.isArray(errors) ? errors.map(error => (typeof error === 'string' ? error : ((error as Record<string, unknown> | null)?.message ?? JSON.stringify(error)))) : [];
  return [message, ...more].join(': ');
}

function pullRequestOf(answer: unknown): PullRequest {
  const { number, html_url: url } = (answer ?? {}) as { number?: unknown; html_url?: unknown };
  if (typeof number !== 'number' || typeof url !== 'string') throw unreadable('A call about a pull request');
  return { number, url };
}

const unreadable = (what: string): GitHubError => new GitHubError(`${what}: GitHub gave an answer that cannot be read`);

/** By this the factory knows a comment of its own again. The text comes back with other line breaks, and without white space at the end. */
export const commentFingerprint = (text: string): string => createHash('sha256').update(text.replace(/\r\n?/g, '\n').trimEnd()).digest('hex');
