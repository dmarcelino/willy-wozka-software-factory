// The factory's GitHub App: `src/github/app.ts` against the stand-in for GitHub. Escape tests are marked: each has its control.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitHubError } from '../src/github/api.ts';
import { appClient, type AppOptions, findApp, signedToken } from '../src/github/app.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { type AppRights, madeUpKey, type StandInApp, type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';

let gitHub: StandInGitHub;
let app: StandInApp;
beforeEach(async () => {
  gitHub = await standInGitHub();
  app = gitHub.app({ id: 123456, repos: ['acme/webshop', 'acme/api'] });
  gitHub.act.issue({ number: 12 });
});
afterEach(() => gitHub.stop());

describe('the stand-in for GitHub keeps apps', () => {
  /** A JWT made here, not by the factory, so that it can be wrong. Times in seconds from now. */
  const jwt = ({ iss = app.id as number | string, iat = -60, exp = 540, pem = app.pem, alg = 'RS256' } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const text = [{ alg, typ: 'JWT' }, { iat: now + iat, exp: now + exp, iss }].map(part => Buffer.from(JSON.stringify(part)).toString('base64url')).join('.');
    return `${text}.${sign('RSA-SHA256', Buffer.from(text), createPrivateKey(pem)).toString('base64url')}`;
  };
  const ask = async (method: string, path: string, bearer: string, body?: unknown) => {
    const answer = await fetch(`${gitHub.address}${path}`, { method, headers: { authorization: `Bearer ${bearer}` }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: answer.status, answer: (await answer.json()) as Record<string, any> };
  };
  const installation = async () => (await ask('GET', '/repos/acme/webshop/installation', jwt())).answer.id as number;
  const token = async (body?: { repositories?: string[]; permissions?: AppRights }) => await ask('POST', `/app/installations/${await installation()}/access_tokens`, jwt(), body);
  const comment = async (bearer: string, repo = 'acme/webshop') => await ask('POST', `/repos/${repo}/issues/12/comments`, bearer, { body: 'Hello' });

  test('it takes a right JWT, and refuses another key, a time that is off, and more than 10 minutes', async () => {
    expect(await ask('GET', '/app', jwt())).toMatchObject({ status: 200, answer: { id: 123456, slug: 'acme-wozka', owner: { login: 'acme' } } });
    for (const wrong of [{ pem: madeUpKey(true).pem }, { exp: 660 }, { exp: -1 }, { iat: 60 }, { alg: 'none' }]) expect(await ask('GET', '/app', jwt(wrong))).toMatchObject({ status: 401 });
    expect(await ask('GET', '/app', jwt({ iss: 1 }))).toMatchObject({ status: 404 });
    for (const other of ['nothing', TOKEN]) expect(await ask('GET', '/app', other)).toMatchObject({ status: 401 });
    // A JWT is for these calls only.
    expect(await comment(jwt())).toMatchObject({ status: 401 });
  });

  test('it gives a token only for the repos and the rights of the installation', async () => {
    expect(await token({ repositories: ['webshop'], permissions: { issues: 'write' } })).toMatchObject({ status: 201, answer: { permissions: { issues: 'write', metadata: 'read' }, repositories: [{ full_name: 'acme/webshop' }] } });
    expect(await token({ permissions: { contents: 'write' } })).toMatchObject({ status: 422 });
    app.permissions = { issues: 'read' };
    expect(await token({ permissions: { issues: 'write' } })).toMatchObject({ status: 422 });
    expect(await token({ repositories: ['other'] })).toMatchObject({ status: 422 });
    app.suspendedAt = '2026-01-05T08:00:00Z';
    expect(await token()).toMatchObject({ status: 403, answer: { message: 'This installation has been suspended' } });
    expect(await ask('GET', '/repos/acme/other/installation', jwt())).toMatchObject({ status: 404 });
  });

  test('a token works only in the repos it was asked for, for what it was asked, and as the app\'s account', async () => {
    const { answer: { token: one } } = await token({ repositories: ['webshop'], permissions: { issues: 'write' } });
    const { answer: { token: all } } = await token();
    expect(await comment(one)).toMatchObject({ status: 201, answer: { user: { login: 'acme-wozka[bot]', type: 'Bot' } } });
    expect(await comment(one, 'acme/api')).toMatchObject({ status: 404 });
    expect(await comment(all, 'acme/api')).toMatchObject({ status: 201 });
    expect(gitHub.elsewhere).toMatchObject([{ repo: 'acme/api', number: 12 }]);
    // Without write access to pull requests, and without any to the content.
    expect(await ask('POST', '/repos/acme/webshop/pulls', one, { head: 'a', base: 'main' })).toMatchObject({ status: 403 });
    expect(await ask('DELETE', '/repos/acme/webshop/git/refs/heads/main', all)).toMatchObject({ status: 403 });
    expect(await ask('GET', '/user', all)).toMatchObject({ status: 403 });
    app.tokens[0]!.expiresAt = Date.now() - 1;
    expect(await comment(one)).toMatchObject({ status: 401 });
  });

  test('the account of an app is a bot, found by its login', async () => {
    expect(await ask('GET', '/users/acme-wozka[bot]', TOKEN)).toMatchObject({ status: 200, answer: { id: app.account.id, type: 'Bot' } });
  });
});

/** The key as the keychain holds it. */
const stored = () => createPrivateKey(app.pem).export({ type: 'pkcs1', format: 'der' }).toString('base64');
const options = (more: Partial<AppOptions> = {}): AppOptions => ({ repo: REPO, id: app.id, keys: async () => stored(), tokens: async () => TOKEN, address: gitHub.address, ...more });
const messageOf = (call: Promise<unknown>): Promise<string> => call.then(() => { throw new Error('It was not refused'); }, (error: Error) => error.message);
const text = (words: string, repo = REPO) => Outgoing.comment(words, repo);
/** Comments through a new client, as one step does. */
const post = async (more?: Partial<AppOptions>) => await (await appClient(options(more))).poster.comment(12, text('Hello'));
/** How often the app asked for a token. */
const asked = () => gitHub.requests.filter(request => request.endsWith('/access_tokens')).length;

describe('the app posts', () => {
  test('a comment, a reply and a draft pull request are by its account', async () => {
    const pull = gitHub.act.pull({ head: 'one' });
    const review = await gitHub.act.review(pull.number, 'bob', 'COMMENTED', { comments: [{ path: 'a.ts', line: 1, body: 'Why?' }] });
    const { poster } = await appClient(options());
    expect(poster.account).toBe(app.account.id);
    expect(await poster.comment(12, text('Hello'))).toBe(`comment-${gitHub.comments[0]!.id}`);
    const to = gitHub.reviewComments.find(comment => comment.review === review.id)!.id;
    const reply = await poster.reply(pull.number, to, text('Because.'));
    expect(reply).toEqual({ id: `review-comment-${gitHub.reviewComments.at(-1)!.id}`, review: `review-${gitHub.reviews.at(-1)!.id}` });
    expect([gitHub.comments[0]!, gitHub.reviewComments.at(-1)!, gitHub.reviews.at(-1)!].map(({ user }) => user.login)).toEqual(['acme-wozka[bot]', 'acme-wozka[bot]', 'acme-wozka[bot]']);
    // One token for the step.
    expect(asked()).toBe(1);
  });

  test('looking whether it can be used asks for no token', async () => {
    expect(await findApp(options())).toEqual({ id: 123456, slug: 'acme-wozka', account: app.account.id, installation: expect.any(Number) });
    expect(asked()).toBe(0);
  });

  test('a token much longer than 40 characters is used', async () => {
    gitHub.appTokenTail = `.${'a1-_'.repeat(500)}`;
    expect(await post()).toStartWith('comment-');
    expect(app.tokens[0]!.token.length).toBeGreaterThan(2_000);
  });

  test('a token that ends in less than five minutes is renewed; when that fails, the comment was certainly not sent', async () => {
    const { poster } = await appClient(options());
    await poster.comment(12, text('One'));
    // GitHub gives a token that lasts four minutes only: each call then asks for another.
    gitHub.intercept = async request => {
      if (!request.url.endsWith('/access_tokens')) return undefined;
      const token = { ...app.tokens[0]!, token: 'ghs_short' };
      app.tokens.push(token);
      return Response.json({ token: token.token, expires_at: new Date(Date.now() + 240_000).toISOString(), permissions: { issues: 'write', pull_requests: 'write', metadata: 'read' } }, { status: 201 });
    };
    const short = (await appClient(options())).poster;
    await short.comment(12, text('Two'));
    expect(asked()).toBe(3);
    gitHub.intercept = request => (request.url.endsWith('/access_tokens') ? Response.json({ message: 'Server Error' }, { status: 500 }) : undefined);
    const refused = await short.comment(12, text('Three')).catch((error: GitHubError) => error);
    expect(refused).toMatchObject({ refused: true });
    expect(gitHub.comments.map(({ body }) => body)).toEqual(['One', 'Two']);
  });
});

describe('only an app with few rights is used', () => {
  test('escape: an app that may write code is not used, and the right is named; control: without it, it posts', async () => {
    app.permissions = { ...app.permissions, contents: 'write' };
    for (const use of [findApp(options()), post()]) expect(await messageOf(use)).toContain('it may do more than it needs, "Contents: write"');
    expect(gitHub.comments).toEqual([]);
    expect(asked()).toBe(0);
    delete app.permissions.contents;
    expect(await post()).toStartWith('comment-');
  });

  test('a right that is missing is named', async () => {
    app.permissions = { issues: 'write', pull_requests: 'read', metadata: 'read' };
    expect(await messageOf(post())).toContain('it needs "Pull requests: write"');
    app.permissions = { metadata: 'read', administration: 'read', some_new_right: 'read' };
    expect(await messageOf(post())).toContain('it needs "Issues: write" and "Pull requests: write", and it may do more than it needs, "Administration: read" and "Some new right: read"');
    expect(gitHub.comments).toEqual([]);
  });

  test('reading contents and metadata is allowed, and the token still does not get it', async () => {
    app.permissions = { ...app.permissions, contents: 'read' };
    expect(await post()).toStartWith('comment-');
    expect(app.tokens[0]!.permissions).toEqual({ issues: 'write', pull_requests: 'write', metadata: 'read' });
  });

  test('a token with another right or for another repo than was asked for is not used', async () => {
    const answer = { token: 'ghs_other', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: { issues: 'write', pull_requests: 'write', metadata: 'read' } };
    for (const wrong of [
      { permissions: { ...answer.permissions, contents: 'read' } }, { permissions: { ...answer.permissions, contents: 'write' } }, { permissions: { issues: 'write' } }, { repositories: [{ full_name: 'acme/webshop' }, { full_name: 'acme/api' }] },
    ]) {
      gitHub.intercept = request => (request.url.endsWith('/access_tokens') ? Response.json({ ...answer, ...wrong }, { status: 201 }) : undefined);
      expect(await messageOf(post())).toContain('for something else than was asked for');
    }
    for (const token of ['github_pat_x', 'ghs_a b', 'ghs_a\nb', '']) {
      gitHub.intercept = request => (request.url.endsWith('/access_tokens') ? Response.json({ ...answer, token }, { status: 201 }) : undefined);
      expect(await messageOf(post())).toContain('cannot be read');
    }
    expect(gitHub.comments).toEqual([]);
  });
});

test('escape: the token for one repo cannot post in another of the owner; control: one asked for without that limit can', async () => {
  await post();
  const comment = async (token: string) => (await fetch(`${gitHub.address}/repos/acme/api/issues/1/comments`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ body: 'Hello' }) })).status;
  expect(app.tokens).toMatchObject([{ repos: ['acme/webshop'] }]);
  expect(await comment(app.tokens[0]!.token)).toBe(404);
  const { id } = (await (await fetch(`${gitHub.address}/repos/acme/webshop/installation`, { headers: { authorization: `Bearer ${signedToken(app.id, stored())}` } })).json()) as { id: number };
  const all = (await (await fetch(`${gitHub.address}/app/installations/${id}/access_tokens`, { method: 'POST', headers: { authorization: `Bearer ${signedToken(app.id, stored())}` } })).json()) as { token: string };
  expect(await comment(all.token)).toBe(201);
});

describe('it goes to GitHub only', () => {
  test('escape: a redirect to another server is not followed; control: the same call without it is answered', async () => {
    const got: string[] = [];
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (got.push(`${request.method} ${request.headers.get('authorization')}`), Response.json({})) });
    try {
      for (const call of ['/installation', '/access_tokens', '/comments']) {
        gitHub.intercept = request => (new URL(request.url).pathname.endsWith(call) ? new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${other.port}/` } }) : undefined);
        expect(await messageOf(post())).toContain('The factory does not follow that with a token');
      }
      expect(got).toEqual([]);
      expect(gitHub.comments).toEqual([]);
      gitHub.intercept = undefined;
      expect(await post()).toStartWith('comment-');
    } finally {
      await other.stop(true);
    }
  });

  test('without another address, it asks api.github.com over HTTPS', () => {
    // The only address in the sources that a call is made to.
    const source = readFileSync(join(import.meta.dir, '..', 'src', 'github', 'api.ts'), 'utf8');
    expect(source).toContain("const ADDRESS = 'https://api.github.com';");
    // The second call goes to where GitHub keeps the log of a job, and sends no token.
    const calls = source.split('\n').filter(line => /\bfetch\(/.test(line)).map(line => line.trim());
    expect(calls).toEqual([expect.stringMatching(/^const response = await fetch\(at, \{ headers: \{ 'user-agent': '[a-z-]+' \}, redirect: 'manual'/), 'response = await fetch(`${address}${path}`, {']);
    expect(readFileSync(join(import.meta.dir, '..', 'src', 'github', 'app.ts'), 'utf8')).not.toMatch(/\bfetch\(|https?:\/\//);
  });
});

describe('problems are explained', () => {
  test('no key: the command that stores one', async () => {
    expect(await messageOf(post({ keys: async () => undefined }))).toEndWith('store it with: wozka app-key 123456 <file>');
    expect(gitHub.requests).toEqual([]);
  });

  test('a key that GitHub does not take, or that is broken: another key, and the clock', async () => {
    app.keys = [];
    for (const use of [findApp(options()), post()]) {
      const message = await messageOf(use);
      expect(message).toContain('store it with: wozka app-key 123456 <file>');
      expect(message).toContain('clock');
    }
    expect(await messageOf(post({ keys: async () => 'AAAA' }))).toContain('cannot be read, so nothing was sent. Store it again with: wozka app-key 123456 <file>');
  });

  test('not installed on the repo: the repo is named', async () => {
    app.repos = ['acme/api'];
    expect(await messageOf(post())).toContain('is not installed on github.com/acme/webshop, so nothing was sent. Install it there');
  });

  test('suspended, also when that happens after the check', async () => {
    app.suspendedAt = '2026-01-05T08:00:00Z';
    expect(await messageOf(post())).toContain('is suspended for github.com/acme/webshop');
    app.suspendedAt = undefined;
    const { poster } = await appClient(options());
    app.suspendedAt = '2026-01-05T08:00:00Z';
    expect(await messageOf(poster.comment(12, text('Hello')))).toContain('GitHub no longer takes the token of the app');
    expect(gitHub.comments).toEqual([]);
  });

  test('GitHub asks to wait: until when', async () => {
    gitHub.intercept = request => (request.url.endsWith('/installation') ? Response.json({}, { status: 403, headers: { 'retry-after': '60' } }) : undefined);
    expect(await findApp(options()).catch((error: GitHubError) => error)).toMatchObject({ waitUntil: expect.any(Number) });
  });

  test('another app in GitHub\'s answer, and an account that is no bot, are refused', async () => {
    gitHub.person('acme-wozka[bot]', { type: 'User' });
    expect(await messageOf(findApp(options()))).toContain('does not know the account of the app');
    gitHub.intercept = request => (request.url.endsWith('/installation') ? Response.json({ id: 1, app_id: 999, app_slug: 'other', permissions: app.permissions, suspended_at: null }) : undefined);
    expect(await messageOf(findApp(options()))).toContain('GitHub answered with another app');
  });
});

test('GitHub repeats the token or the JWT: no error shows it, also not a part of a long one', async () => {
  gitHub.appTokenTail = `.${'z9'.repeat(400)}`;
  const seen: string[] = [];
  const repeat = (call: string) => {
    gitHub.intercept = request => {
      if (!new URL(request.url).pathname.endsWith(call)) return undefined;
      const sent = request.headers.get('authorization')!.slice('Bearer '.length);
      seen.push(sent);
      return Response.json({ message: `${'x'.repeat(400)} bad token ${sent}` }, { status: 403 });
    };
  };
  for (const call of ['/installation', '/access_tokens', '/comments']) {
    repeat(call);
    const message = await messageOf(post());
    expect(message).toContain('bad token [token]');
    for (let at = 0; at + 20 <= seen.at(-1)!.length; at += 20) expect(message).not.toContain(seen.at(-1)!.slice(at, at + 20));
  }
  expect(seen).toHaveLength(3);
  expect(seen[2]).toStartWith('ghs_');
});

test('what it signs lasts less than 10 minutes, from a minute ago, and names the app', () => {
  const [head, claims] = signedToken(123456, stored(), 1_800_000_000_000).split('.').map(value => value.length < 200 ? JSON.parse(Buffer.from(value, 'base64url').toString()) : value);
  expect(head).toEqual({ alg: 'RS256', typ: 'JWT' });
  expect(claims).toEqual({ iat: 1_799_999_940, exp: 1_800_000_540, iss: '123456' });
});
