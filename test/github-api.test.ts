import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { commentFingerprint, GitHub, type GitHubError } from '../src/github/api.ts';
import { Git } from '../src/git.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { newUpstream } from './git-repos.ts';
import { describeGitHub } from './github-contract.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const ROOT = join(import.meta.dir, '..');
const text = (words: string) => Outgoing.comment(words, REPO);

async function withMain(options?: Parameters<typeof standInGitHub>[0]): Promise<StandInGitHub> {
  const made = await standInGitHub(options);
  await new Git(join((await newUpstream()).dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', made.dir, 'main']);
  return made;
}

describe('the stand-in for GitHub', () => {
  let gitHub: StandInGitHub;
  beforeAll(async () => void (gitHub = await withMain()));
  afterAll(() => gitHub.stop());
  describeGitHub(() => ({
    repo: REPO, tokens: async () => TOKEN, url: gitHub.url, address: gitHub.address, protocol: 'http',
    async clean(branches) {
      for (const branch of branches) {
        await gitHub.git.text(['update-ref', '-d', `refs/heads/${branch}`]);
        for (const pull of gitHub.pulls) if (pull.head === branch) pull.state = 'closed';
      }
    },
    acts: {
      issue: async title => gitHub.act.issue({ title }).number,
      label: async (number, label) => gitHub.act.label(number, label, 'ana'),
      assign: async (number, login) => gitHub.act.assign(number, login, 'ana'),
      comment: async (number, body) => gitHub.act.comment(number, body, 'ana').id,
      edit: async (id, body) => gitHub.act.edit(id, body),
      close: async number => gitHub.act.close(number, 'ana'),
    },
  }));

  test('a call it does not know fails with its name', async () => {
    const answer = await fetch(`${gitHub.address}/repos/acme/webshop/labels`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(await answer.json()).toEqual({ message: 'The stand-in for GitHub has no answer for GET /labels' });
  });

  test('it says in its source that it shows no page', () => {
    expect(readFileSync(join(import.meta.dir, 'stand-in-github.ts'), 'utf8')).toContain('it shows no page');
  });
});

describe('calls', () => {
  let gitHub: StandInGitHub;
  beforeEach(async () => void (gitHub = await withMain()));
  afterEach(() => gitHub.stop());
  const as = (token: string | undefined = TOKEN, address = gitHub.address) => new GitHub({ repo: REPO, tokens: async () => token, address });
  const refusal = (call: Promise<unknown>): Promise<GitHubError> => call.then(() => { throw new Error('It was not refused'); }, (error: GitHubError) => error);
  const answerWith = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => void (gitHub.intercept = () => Response.json(body, { status, headers }));

  test('without a token nothing is sent', async () => {
    expect((await refusal(new GitHub({ repo: REPO, tokens: async () => undefined, address: gitHub.address }).comment(12, text('x')))).message).toContain('There is no GitHub token');
    expect(gitHub.requests).toEqual([]);
  });

  test('a token that reads administration settings is refused', async () => {
    await gitHub.stop();
    gitHub = await withMain({ isAdmin: true });
    expect((await refusal(as().checkToken())).message).toContain('Remove "Administration"');
  });

  test('a token that does not reach the repo is refused', async () => {
    answerWith(404, { message: 'Not Found' });
    expect((await refusal(as().checkToken())).message).toMatch(/does not reach that repo[\s\S]* -U -w$/);
    answerWith(401, { message: 'Bad credentials' });
    expect((await refusal(as().checkToken())).message).toEndWith(`is not valid, or has expired. Put another in its place: security add-generic-password -s wozka-github -a ${REPO} -U -w`);
  });

  test('too many requests during the check do not pass for a missing right', async () => {
    gitHub.intercept = request => (request.url.endsWith('/permissions') ? Response.json({}, { status: 403, headers: { 'retry-after': '60' } }) : undefined);
    expect((await refusal(as().checkToken())).message).toContain('too many requests');
    gitHub.intercept = request => (request.url.endsWith('/permissions') ? Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 }) : undefined);
    expect((await refusal(as().checkToken())).message).toContain('too many requests');
    gitHub.intercept = request => (request.url.endsWith('/permissions') ? Response.json({}, { status: 500 }) : undefined);
    expect((await refusal(as().checkToken())).message).toContain('GitHub answered 500');
  });

  test('a missing right is named, with the call', async () => {
    answerWith(403, { message: 'Resource not accessible by personal access token' });
    const error = await refusal(as().createPullRequest({ branch: 'a', base: 'main', title: Outgoing.title('t'), text: text('x'), draft: false }));
    expect(error.message).toBe('Opening a pull request from a to main failed: GitHub answered 403, "Resource not accessible by personal access token". The token may lack the right "Pull requests: write".');
    expect(error.refused).toBe(true);
  });

  test.each([
    [403, { 'retry-after': '120' }, 120],
    [429, {}, 60],
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 900) }, 900],
  ])('%i with %j says from when to try again, and the call is not repeated', async (status, headers, seconds) => {
    answerWith(status, { message: 'slow down' }, headers as Record<string, string>);
    const { message } = await refusal(as().comment(12, text('x')));
    const until = Date.parse(/Try again after (\S+)\.$/.exec(message)![1]!);
    expect(Math.abs(until - Date.now() - seconds * 1000)).toBeLessThan(20_000);
    expect(gitHub.requests).toHaveLength(1);
  });

  test('what GitHub answers is shown without the token, and with its details', async () => {
    gitHub.intercept = request => Response.json({ message: `You sent ${request.headers.get('authorization')}`, errors: ['a \u202Eb', { message: 'c' }, { code: 'd' }] }, { status: 422 });
    const { message } = await refusal(as().comment(12, text('x')));
    expect(message).toBe('Posting a comment on #12 failed: GitHub answered 422, "You sent Bearer [token]: a \\u{202e}b: c: {"code":"d"}".');
  });

  test('a redirect is not followed', async () => {
    const seen: string[] = [];
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (seen.push(request.url), Response.json({ id: 1 })) });
    gitHub.intercept = () => new Response('', { status: 307, headers: { location: `http://127.0.0.1:${other.port}/` } });
    const error = await refusal(as().comment(12, text('x')));
    await other.stop(true);
    expect(error.message).toContain('GitHub answered 307');
    expect(error.refused).toBe(false);
    expect(seen).toEqual([]);
  });

  test('without an answer nobody knows whether it was done', async () => {
    const error = await refusal(as(TOKEN, 'http://127.0.0.1:9').comment(12, text('x')));
    expect(error.message).toContain('no answer from GitHub');
    expect([error.status, error.refused]).toEqual([undefined, false]);
    answerWith(200, 'hello');
    expect((await refusal(as().comment(12, text('x')))).message).toContain('cannot be read');
  });

  test('a list that GitHub did not filter gives no pull request of another branch', async () => {
    answerWith(200, [{ number: 1, html_url: 'x', head: { ref: 'other', repo: { full_name: 'acme/webshop' } }, base: { ref: 'main' } }, { number: 2, html_url: 'x', head: { ref: 'mine', repo: { full_name: 'eve/webshop' } }, base: { ref: 'main' } }]);
    expect(await as().openPullRequest('mine', 'main')).toBeUndefined();
  });

  test('a pull request comes with GitHub\'s time of the answer, to the second, and without it when GitHub sends none', async () => {
    const pull = { number: 7, html_url: 'x', head: { ref: 'mine', repo: { full_name: 'acme/webshop' } }, base: { ref: 'main' } };
    answerWith(200, [pull], { date: 'Mon, 05 Jan 2026 08:00:07 GMT' });
    expect(await as().openPullRequest('mine', 'main')).toMatchObject({ number: 7, answeredAt: '2026-01-05T08:00:07Z' });
    answerWith(201, pull, { date: 'Mon, 05 Jan 2026 08:00:09 GMT' });
    const made = await as().createPullRequest({ branch: 'mine', base: 'main', title: Outgoing.title('t'), text: text('x'), draft: false });
    expect(made.answeredAt).toBe('2026-01-05T08:00:09Z');
    for (const date of ['', 'not a date']) {
      answerWith(200, [pull], { date });
      expect((await as().openPullRequest('mine', 'main'))!.answeredAt).toBeUndefined();
    }
  });

  test('a comment has the same fingerprint when it comes back with other line breaks', () => {
    expect(commentFingerprint('a\r\nb\n\n')).toBe(commentFingerprint('a\nb'));
    expect(commentFingerprint('a\nb')).not.toBe(commentFingerprint('a b'));
  });
});

describe('the tests with the real GitHub', () => {
  const run = (env: Record<string, string>) => exec(process.execPath, ['--no-env-file', 'test', '--preload', './test/cleanup.ts', './github'], { cwd: ROOT, env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME!, TMPDIR: process.env.TMPDIR ?? '/tmp', ...env }, timeoutMs: 50_000 });

  test('are skipped, and reported so, unless somebody asks for them', async () => {
    const { code, stderr } = await run({});
    expect(code).toBe(0);
    expect(stderr).toMatch(/^ 0 pass$/m);
    expect(stderr).toMatch(/^ [1-9]\d* skip$/m);
  });

  test('fail when there is no token for the repo', async () => {
    const repo = `github.com/acme-example/not-there-${crypto.randomUUID()}`;
    const { code, stderr } = await run({ WOZKA_TEST_GITHUB: repo });
    expect(code).not.toBe(0);
    expect(stderr).toContain(`There is no GitHub token for ${repo}`);
    expect(stderr).toMatch(/^ 0 pass$/m);
  });

  test('no other suite starts them', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(Object.entries(scripts).filter(([, script]) => script.includes('./github')).map(([name]) => name)).toEqual(['test:github']);
  });
});
