import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { commentFingerprint, developerPoster, GitHub, type GitHubError, MAX_PROJECT_ITEMS, MAX_TEXT_EDITS } from '../src/github/api.ts';
import { Git } from '../src/git.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { newUpstream } from './git-repos.ts';
import { readCi } from '../src/github/ci.ts';
import { describeGitHub, describeGitHubApp, describeGitHubCi, describeGitHubEditsOfOthers, describeGitHubProjects, type GitHubPlace } from './github-contract.ts';
import { type StandInApp, type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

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
  const place = (): GitHubPlace => ({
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
      editText: async (number, fields) => gitHub.act.editIssue(number, fields, 'ana'),
      close: async number => gitHub.act.close(number, 'ana'),
      async review(number, comment) {
        const made = await gitHub.act.review(number, 'ana', 'COMMENTED', { comments: [comment] });
        return { review: made.id, comment: gitHub.reviewComments.find(one => one.review === made.id)!.id };
      },
      ready: async number => gitHub.act.ready(number, 'ana'),
      draft: async number => gitHub.act.draft(number, 'ana'),
    },
  });
  describeGitHub(place);
  describeGitHubEditsOfOthers(() => ({ ...place(), other: { editText: async (number, fields) => gitHub.act.editIssue(number, fields, 'bob'), id: async () => gitHub.people.get('bob')!.id } }));

  describe('with a GitHub App', () => {
    let app: StandInApp;
    beforeAll(() => void (app = gitHub.app()));
    describeGitHubApp(() => ({
      ...place(), without: 'github.com/acme/without-app',
      app: { id: app.id, keys: async () => createPrivateKey(app.pem).export({ type: 'pkcs1', format: 'der' }).toString('base64') },
      approve: async number => (await gitHub.act.review(number, 'ana', 'APPROVED')).id,
    }));
  });

  describe('CI of a private repo, with a token without the rights to read it', () => {
    describeGitHubCi(() => ((gitHub.ci.refuse = { checks: 403, statuses: 403, actions: 403 }), { ...place(), ciRights: 'none' }));
  });
  describe('CI, with a token that may read it', () => {
    // A failed job of GitHub Actions on the head of main, as a workflow that fails on purpose leaves it: docs/testing.md.
    beforeAll(async () => {
      const head = (await gitHub.git.text(['rev-parse', 'main'])).trim();
      const run = gitHub.ci.run(head, { name: 'Fails on purpose', conclusion: 'failure' });
      gitHub.ci.check(head, { name: 'fails', conclusion: 'failure', log: 'Run echo\nthis job fails on purpose\nProcess completed with exit code 1.\n', run: run.id });
    });
    // As the real GitHub: a fine-grained token has no right for check runs, also with the rights for statuses and Actions.
    describeGitHubCi(() => ((gitHub.ci.refuse = { checks: 403 }), { ...place(), ciRights: 'read' }), { log: 'this job fails on purpose' });
  });

  describeGitHubProjects(() => {
    const issue = gitHub.act.issue({ title: 'On a board' }).number;
    const board = gitHub.board('Team board', ['Todo', 'In Progress', 'In Review', 'Done']);
    gitHub.addToBoard(board, issue, 'Todo');
    return { repo: REPO, tokens: async () => TOKEN, address: gitHub.address, issue };
  });

  test('a GraphQL operation it does not know fails with its name', async () => {
    const answer = await fetch(`${gitHub.address}/graphql`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ operationName: 'Other', query: 'query Other { viewer { login } }' }) });
    expect(await answer.json()).toEqual({ message: 'The stand-in for GitHub has no answer for the GraphQL operation Other' });
  });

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
  const poster = (address = gitHub.address) => developerPoster({ repo: REPO, tokens: async () => TOKEN, address });
  const refusal = (call: Promise<unknown>): Promise<GitHubError> => call.then(() => { throw new Error('It was not refused'); }, (error: GitHubError) => error);
  const answerWith = (status: number, body: unknown = {}, headers: Record<string, string> = {}) => void (gitHub.intercept = () => Response.json(body, { status, headers }));

  test('without a token nothing is sent', async () => {
    expect((await refusal(developerPoster({ repo: REPO, tokens: async () => undefined, address: gitHub.address }).comment(12, text('x')))).message).toContain('There is no GitHub token');
    expect(gitHub.requests).toEqual([]);
  });

  test('a token that reads administration settings is refused', async () => {
    await gitHub.stop();
    gitHub = await withMain({ isAdmin: true });
    expect((await refusal(as().checkToken())).message).toContain('Remove "Administration"');
  });

  test('a token that does not reach the repo is refused', async () => {
    answerWith(404, { message: 'Not Found' });
    expect((await refusal(as().checkToken())).message).toMatch(/does not reach that repo[\s\S]*wozka credential set github-token \S+$/);
    answerWith(401, { message: 'Bad credentials' });
    expect((await refusal(as().checkToken())).message).toEndWith(`is not valid, or has expired. Put another in its place: wozka credential set github-token ${REPO}`);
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
    [403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'in 900 seconds' }, 900],
  ])('%i with %j says from when to try again, and the call is not repeated', async (status, headers, seconds) => {
    // Counted from now, and not from when this file was read.
    const reset = 'x-ratelimit-reset' in headers ? { 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + seconds) } : {};
    answerWith(status, { message: 'slow down' }, { ...(headers as Record<string, string>), ...reset });
    const { message } = await refusal(poster().comment(12, text('x')));
    const until = Date.parse(/Try again after (\S+)\.$/.exec(message)![1]!);
    expect(Math.abs(until - Date.now() - seconds * 1000)).toBeLessThan(20_000);
    expect(gitHub.requests).toHaveLength(1);
  });

  test('what GitHub answers is shown without the token, and with its details', async () => {
    gitHub.intercept = request => Response.json({ message: `You sent ${request.headers.get('authorization')}`, errors: ['a \u202Eb', { message: 'c' }, { code: 'd' }] }, { status: 422 });
    const { message } = await refusal(poster().comment(12, text('x')));
    expect(message).toBe('Posting a comment on #12 failed: GitHub answered 422, "You sent Bearer [token]: a \\u{202e}b: c: {"code":"d"}".');
  });

  test('a redirect is not followed', async () => {
    const seen: string[] = [];
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (seen.push(request.url), Response.json({ id: 1 })) });
    gitHub.intercept = () => new Response('', { status: 307, headers: { location: `http://127.0.0.1:${other.port}/` } });
    const error = await refusal(poster().comment(12, text('x')));
    await other.stop(true);
    expect(error.message).toContain('GitHub answered 307');
    expect(error.refused).toBe(false);
    expect(seen).toEqual([]);
  });

  describe('the calls of the review loop and the close', () => {
    const pushed = async (branch: string) => {
      const main = (await gitHub.git.text(['rev-parse', 'main'])).trim();
      await gitHub.git.text(['update-ref', `refs/heads/${branch}`, main]);
    };

    test('a protected branch is refused, said with GitHub\'s reason and the right, and stays', async () => {
      await pushed('wozka/12-cart');
      gitHub.protectedBranches.add('wozka/12-cart');
      const result = await as().deleteBranch('wozka/12-cart');
      expect(result).toEqual({ result: 'stays', reason: 'GitHub answered 422, "Cannot delete this protected branch".' });
      expect((await gitHub.git.text(['rev-parse', 'wozka/12-cart'])).trim()).toMatch(/^[0-9a-f]{40}$/);
      answerWith(403, { message: 'Resource not accessible by personal access token' });
      expect(await as().deleteBranch('wozka/12-cart')).toEqual({
        result: 'stays', reason: 'GitHub answered 403, "Resource not accessible by personal access token". The token may lack the right "Contents: write".',
      });
    });

    test('a branch deleted by the repo itself after a merge is gone', async () => {
      await pushed('wozka/12-cart');
      gitHub.deleteMerged = true;
      gitHub.act.merge(gitHub.act.pull({ head: 'wozka/12-cart' }).number, 'bob');
      expect(await as().deleteBranch('wozka/12-cart')).toEqual({ result: 'gone' });
    });

    test.each(['wozka/../main', 'wozka//12', 'wozka/12/', '../main', 'a b', 'wozka/12\nx'])('the name %j is refused before any call', async name => {
      expect((await refusal(as().deleteBranch(name))).message).toContain('is not the name of a branch, so it was not deleted');
      expect(gitHub.requests).toEqual([]);
    });

    test('a name is sent part by part, encoded', async () => {
      await pushed('wozka/12-ü');
      expect(await as().deleteBranch('wozka/12-ü')).toEqual({ result: 'deleted' });
      expect(gitHub.requests).toEqual(['DELETE /api/repos/acme/webshop/git/refs/heads/wozka/12-%C3%BC']);
    });

    test('without an answer the deletion, the close and a reply throw, and nobody knows whether they were done', async () => {
      for (const call of [as(TOKEN, 'http://127.0.0.1:9').deleteBranch('wozka/12-cart'), as(TOKEN, 'http://127.0.0.1:9').closePullRequest(34),
        poster('http://127.0.0.1:9').reply(34, 9001, text('x'))]) {
        const error = await refusal(call);
        expect(error.message).toContain('no answer from GitHub');
        expect([error.status, error.refused]).toEqual([undefined, false]);
      }
    });

    test('a reply whose answer names no review gives its id alone, and the rights are named', async () => {
      answerWith(201, { id: 9002 });
      expect(await poster().reply(34, 9001, text('Done.'))).toEqual({ id: 'review-comment-9002' });
      answerWith(403, { message: 'Resource not accessible by personal access token' });
      expect((await refusal(poster().reply(34, 9001, text('Done.')))).message).toEndWith('The token may lack the right "Pull requests: write".');
      expect((await refusal(as().closePullRequest(34))).message).toEndWith('The token may lack the right "Pull requests: write".');
      expect((await refusal(as().reviewComments(34))).message).toEndWith('The token may lack the right "Pull requests: read".');
    });
  });

  test('without an answer nobody knows whether it was done', async () => {
    const error = await refusal(poster('http://127.0.0.1:9').comment(12, text('x')));
    expect(error.message).toContain('no answer from GitHub');
    expect([error.status, error.refused]).toEqual([undefined, false]);
    answerWith(200, 'hello');
    expect((await refusal(poster().comment(12, text('x')))).message).toContain('cannot be read');
  });

  describe('the next page of a list', () => {
    /** Three events, one a page. */
    const threeEvents = () => {
      const { number } = gitHub.act.issue({ by: 'ana' });
      for (const label of ['a', 'b', 'c']) gitHub.act.label(number, label, 'ana');
    };
    const sent = (part: string) => gitHub.requests.filter(request => request.includes(part));

    test('control: named by the repo\'s own id, as GitHub does, it is followed below the repo\'s name, and the id is asked once', async () => {
      threeEvents();
      const listed = await as().list('/issues/events?per_page=1', { pages: 3 });
      expect(listed.modified && listed.items.length).toBe(3);
      expect(new Set(listed.modified ? listed.items.map(item => (item as { id: number }).id) : []).size).toBe(3);
      expect(sent('/issues/events')).toEqual(Array(3).fill('GET /api/repos/acme/webshop/issues/events'));
      expect(sent('/repositories/')).toEqual([]);
      expect(gitHub.requests.filter(request => request === 'GET /api/repos/acme/webshop')).toHaveLength(1);
    });

    test('control: named by the repo\'s owner and name, it is followed', async () => {
      threeEvents();
      gitHub.pageAt = `${new URL(gitHub.address).origin}/api/repos/acme/webshop`;
      const listed = await as().list('/issues/events?per_page=1', { pages: 3 });
      expect(listed.modified && listed.items.length).toBe(3);
    });

    test.each([
      ['the id of another repo', (origin: string) => `${origin}/api/repositories/${gitHub.repoId + 1}`],
      ['another repo by name', (origin: string) => `${origin}/api/repos/acme/backoffice`],
      ['the own id, and then up and into another', (origin: string) => `${origin}/api/repositories/${gitHub.repoId}/../${gitHub.repoId + 1}`],
      ['the own id with digits after it', (origin: string) => `${origin}/api/repositories/${gitHub.repoId}0`],
      ['another address, with the own id', () => `http://elsewhere.example/api/repositories/${gitHub.repoId}`],
    ])('escape: named by %s, it is refused and not asked for', async (_, at) => {
      threeEvents();
      gitHub.pageAt = at(new URL(gitHub.address).origin);
      const error = await refusal(as().list('/issues/events?per_page=1', { pages: 3 }));
      expect(error.message).toContain('GitHub named a next page elsewhere, so it was not read');
      expect(sent('/issues/events')).toEqual(['GET /api/repos/acme/webshop/issues/events']);
    });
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

describe('Projects, by GraphQL', () => {
  let gitHub: StandInGitHub;
  beforeEach(async () => void (gitHub = await withMain()));
  afterEach(() => gitHub.stop());
  const as = () => new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address });
  const refusal = (call: Promise<unknown>): Promise<GitHubError> => call.then(() => { throw new Error('It was not refused'); }, (error: GitHubError) => error);
  let sent: { operationName: string; variables: unknown; query: string }[] = [];
  const graphql = (answer: unknown, status = 200, headers: Record<string, string> = {}) => {
    sent = [];
    gitHub.intercept = (request, body) => {
      if (new URL(request.url).pathname !== '/api/graphql') return undefined;
      sent.push(JSON.parse(body));
      return Response.json(answer, { status, headers });
    };
  };
  const node = (id: string, number = 12, option?: string) => ({
    id, content: { __typename: 'Issue', number, repository: { nameWithOwner: 'acme/webshop' } },
    project: { id: `P-${id}`, title: `Board ${id}`, url: `https://github.example/p/${id}`, field: { __typename: 'ProjectV2SingleSelectField', id: `F-${id}`, options: [{ id: 'o1', name: 'Todo' }, { id: 'o2', name: 'In Progress' }] } },
    fieldValueByName: option === undefined ? null : { __typename: 'ProjectV2ItemFieldSingleSelectValue', optionId: option },
  });
  const items = (nodes: unknown[], totalCount = nodes.length, errors?: unknown[]) => ({ data: { repository: { issue: { projectItems: { totalCount, nodes } } } }, ...(errors && { errors }) });

  test('an answer with items: the field, its options in order, and the current option', async () => {
    graphql(items([node('a', 12, 'o1'), { ...node('b'), project: { ...node('b').project, field: { __typename: 'ProjectV2Field', id: 'F' } } }]));
    expect(await as().issueProjects(12)).toEqual({
      items: [
        { id: 'a', project: { id: 'P-a', title: 'Board a', url: 'https://github.example/p/a' }, content: { repo: 'acme/webshop', number: 12, kind: 'issue' }, field: { id: 'F-a', options: [{ id: 'o1', name: 'Todo' }, { id: 'o2', name: 'In Progress' }] }, current: 'o1' },
        { id: 'b', project: { id: 'P-b', title: 'Board b', url: 'https://github.example/p/b' }, content: { repo: 'acme/webshop', number: 12, kind: 'issue' }, field: undefined, current: undefined },
      ],
      unseen: 0, more: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.operationName).toBe('IssueProjects');
    expect(sent[0]!.variables).toEqual({ owner: 'acme', name: 'webshop', number: 12 });
    expect(sent[0]!.query).toContain('includeArchived: false');
  });

  test('items GitHub does not show are counted as unseen, and an error of one item does not fail', async () => {
    graphql(items([node('a'), null], 3, [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token', path: ['repository', 'issue', 'projectItems', 'nodes', 1, 'project'] }]));
    expect(await as().issueProjects(12)).toMatchObject({ items: [{ id: 'a' }], unseen: 1, more: true });
  });

  test('a refusal of the whole list is an answer, with GitHub\'s message', async () => {
    graphql({ data: { repository: { issue: { projectItems: null } } }, errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Your token has not been granted the required scopes', path: ['repository', 'issue', 'projectItems'] }] });
    expect(await as().issueProjects(12)).toEqual({ items: [], unseen: 0, more: false, refused: 'Your token has not been granted the required scopes' });
  });

  test('a number that is no issue gives undefined', async () => {
    graphql({ data: { repository: { issue: null } }, errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to an Issue with the number of 7.', path: ['repository', 'issue'] }] });
    expect(await as().issueProjects(7)).toBeUndefined();
  });

  test('more items than are read is named', async () => {
    graphql(items(Array.from({ length: MAX_PROJECT_ITEMS }, (_, index) => node(`n${index}`)), 25));
    expect(await as().issueProjects(12)).toMatchObject({ more: true });
  });

  test('errors of type FORBIDDEN and NOT_FOUND are refusals, with the right named', async () => {
    for (const type of ['FORBIDDEN', 'NOT_FOUND']) {
      graphql({ data: { repository: null }, errors: [{ type, message: 'Could not resolve', path: ['repository'] }] });
      const error = await refusal(as().issueProjects(12));
      expect(error.refused).toBe(true);
      expect(error.message).toContain(`(${type}), "Could not resolve"`);
      expect(error.message).toContain('The token may lack the right');
    }
  });

  test('an answer without data fails, and one that cannot be read too', async () => {
    graphql({ errors: [{ message: 'Something went wrong' }] });
    expect((await refusal(as().issueProjects(12))).message).toContain('"Something went wrong"');
    graphql({ data: { repository: { issue: { projectItems: 'x' } } } });
    expect((await refusal(as().issueProjects(12))).message).toContain('cannot be read');
    graphql({});
    expect((await refusal(as().issueProjects(12))).message).toContain('cannot be read');
  });

  test('a rate limit in the answer says until when', async () => {
    graphql({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, 200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' });
    const error = await refusal(as().issueProjects(12));
    expect(error.waitUntil).toBe(4102444800 * 1000);
    expect(error.message).toContain('too many requests');
  });

  test('moving an item sends the ids, and a refusal in the answer fails', async () => {
    graphql({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'a' } } } });
    await as().moveItem({ project: 'P', item: 'a', field: 'F', option: 'o2' });
    expect(sent[0]).toMatchObject({ operationName: 'MoveItem', variables: { project: 'P', item: 'a', field: 'F', option: 'o2' } });
    graphql({ data: { updateProjectV2ItemFieldValue: null }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] });
    const error = await refusal(as().moveItem({ project: 'P', item: 'a', field: 'F', option: 'o2' }));
    expect(error.refused).toBe(true);
    expect(error.message).toContain('"Projects: write"');
  });
});

describe('who edited a text, by GraphQL', () => {
  let gitHub: StandInGitHub;
  beforeEach(async () => void (gitHub = await standInGitHub()));
  afterEach(() => gitHub.stop());
  const as = (tokens = async (): Promise<string | undefined> => TOKEN) => new GitHub({ repo: REPO, tokens, address: gitHub.address });
  const failure = (call: Promise<unknown>): Promise<GitHubError> => call.then(() => { throw new Error('It did not fail'); }, (error: GitHubError) => error);
  let sent: { operationName: string; variables: unknown; query: string }[] = [];
  const answer = (given: unknown, status = 200, headers: Record<string, string> = {}) => {
    sent = [];
    gitHub.intercept = (request, body) => {
      if (new URL(request.url).pathname !== '/api/graphql') return undefined;
      sent.push(JSON.parse(body));
      return Response.json(given, { status, headers });
    };
  };
  const CREATED = '2026-01-05T08:00:00Z';
  const edit = (second: number, editor: unknown = { __typename: 'User', login: 'bob', databaseId: 502 }) => ({ editedAt: `2026-01-05T08:00:${String(second).padStart(2, '0')}Z`, editor });
  const created = { editedAt: CREATED, editor: { __typename: 'User', login: 'eve', databaseId: 503 } };
  const shown = (nodes: unknown[], totalCount = nodes.length) => ({ data: { repository: { issueOrPullRequest: { __typename: 'Issue', createdAt: CREATED, userContentEdits: { totalCount, nodes } } } } });

  test('an issue and a pull request: nobody at first, then several editors, newest first and without the created text', async () => {
    const numbers = [gitHub.act.issue({ by: 'eve' }).number, gitHub.act.pull({ head: 'cart', by: 'eve' }).number];
    for (const number of numbers) {
      expect(await as().textEdits(number)).toEqual({ edits: [], more: false });
      gitHub.act.editIssue(number, { body: 'One' }, 'bob');
      const first = gitHub.now();
      gitHub.act.editIssue(number, { body: 'Two' }, 'ana');
      expect(await as().textEdits(number)).toEqual({
        edits: [{ by: { id: gitHub.person('ana').id, login: 'ana', bot: false }, at: gitHub.now() }, { by: { id: gitHub.person('bob').id, login: 'bob', bot: false }, at: first }], more: false,
      });
    }
    // Asked by name, as a query, for that repo and number.
    answer(shown([]));
    await as().textEdits(12);
    expect(sent).toMatchObject([{ operationName: 'TextEdits', variables: { owner: 'acme', name: 'webshop', number: 12 }, query: expect.stringMatching(/^query TextEdits\(/) }]);
  });

  test('an editor GitHub does not name, or gives without a numeric id, is nobody; a bot is marked', async () => {
    const number = gitHub.act.issue({}).number;
    gitHub.act.editIssue(number, { body: 'One' }, null);
    gitHub.act.editIssue(number, { body: 'Two' }, 'ci-bot[bot]');
    expect((await as().textEdits(number))!.edits.map(({ by }) => by && by.bot)).toEqual([true, null]);
    answer(shown([edit(9, { __typename: 'EnterpriseUserAccount', login: 'ana' }), edit(8, { __typename: 'User', login: 'ana', databaseId: '501' }), edit(7, null), created]));
    expect((await as().textEdits(12))!.edits.map(({ by }) => by)).toEqual([null, null, null]);
  });

  test('more edits than are read: said, and the oldest one read is no created text', async () => {
    const number = gitHub.act.issue({ by: 'ana' }).number;
    for (let n = 0; n < MAX_TEXT_EDITS - 1; n++) gitHub.act.editIssue(number, { body: `Text ${n}` }, 'ana');
    // With the created text these are as many as one answer holds.
    const all = (await as().textEdits(number))!;
    expect([all.edits.length, all.more]).toEqual([MAX_TEXT_EDITS - 1, false]);
    gitHub.act.editIssue(number, { body: 'One more' }, 'ana');
    const some = (await as().textEdits(number))!;
    expect([some.edits.length, some.more]).toEqual([MAX_TEXT_EDITS, true]);
  });

  test('only the oldest entry can be the created text: an edit in the second of the creation stays', async () => {
    answer(shown([edit(0), created]));
    expect((await as().textEdits(12))!.edits).toEqual([{ by: { id: 502, login: 'bob', bot: false }, at: CREATED }]);
  });

  test('a refusal, in the answer or by its status, is an answer: not shown', async () => {
    const number = gitHub.act.issue({}).number;
    gitHub.refuseEdits = true;
    expect(await as().textEdits(number)).toBeUndefined();
    answer({ data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' }] });
    expect(await as().textEdits(12)).toBeUndefined();
    answer({ message: 'Resource not accessible by personal access token' }, 403);
    expect(await as().textEdits(12)).toBeUndefined();
  });

  test('an error at GitHub that is no refusal fails, so that it is asked again: with and without data', async () => {
    const errors = [{ message: 'Something went wrong while executing your query' }];
    for (const given of [{ data: null, errors }, { data: { repository: { issueOrPullRequest: null } }, errors }, { data: null, errors: [{ type: 'SERVICE_UNAVAILABLE', message: 'Try again' }] }]) {
      answer(given);
      const error = await failure(as().textEdits(12));
      expect([error.name, error.waitUntil]).toEqual(['Error', undefined]);
      expect(error.message).toContain(given.errors[0]!.message);
    }
    answer({ message: 'Validation failed' }, 422);
    expect(await failure(as().textEdits(12))).toMatchObject({ status: 422 });
    // Refusals, each by its type and by its status.
    for (const type of ['FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES']) {
      answer({ data: null, errors: [{ type, message: 'No' }] });
      expect(await as().textEdits(12)).toBeUndefined();
    }
    for (const status of [401, 403, 404]) {
      answer({ message: 'No' }, status);
      expect(await as().textEdits(12)).toBeUndefined();
    }
  });

  test('an answer without the edits, or with one that cannot be read: not shown, never taken for "no edit"', async () => {
    const item = (more: object) => ({ data: { repository: { issueOrPullRequest: { __typename: 'Issue', createdAt: CREATED, ...more } } } });
    const without = [{ data: { repository: null } }, { data: { repository: { issueOrPullRequest: null } } }, item({}), item({ userContentEdits: null }), item({ userContentEdits: { nodes: [] } }), shown([null]), shown([{ editor: null }]), shown([{ ...edit(1), editedAt: 'yesterday' }])];
    for (const given of without) {
      answer(given);
      expect(await as().textEdits(12)).toBeUndefined();
    }
  });

  test('no answer, and a request to wait, fail: neither is a refusal', async () => {
    answer({ message: 'Bad gateway' }, 502);
    expect(await failure(as().textEdits(12))).toMatchObject({ status: 502 });
    answer({ errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] }, 200, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '4102444800' });
    expect(await failure(as().textEdits(12))).toMatchObject({ waitUntil: 4102444800 * 1000 });
    answer({ message: 'You have exceeded a secondary rate limit' }, 403, { 'retry-after': '60' });
    expect((await failure(as().textEdits(12))).waitUntil).toBeGreaterThan(Date.now());
    gitHub.intercept = undefined;
    expect(await failure(as(async () => undefined).textEdits(12))).toMatchObject({ sent: false });
    await gitHub.stop();
    expect((await failure(as().textEdits(12))).message).toContain('no answer from GitHub');
  });
});

describe('CI of a commit', () => {
  const SHA = 'c'.repeat(40);
  let gitHub: StandInGitHub;
  beforeEach(async () => void (gitHub = await standInGitHub()));
  afterEach(() => gitHub.stop());
  const as = (token: string | undefined = TOKEN) => new GitHub({ repo: REPO, tokens: async () => token, address: gitHub.address });
  const readable = async (logs = false) => {
    const found = await readCi(as(), SHA, { logs });
    if (!found.readable) throw new Error(found.reason);
    return found.ci;
  };

  test('check runs over pages: every page is read, the latest per check', async () => {
    for (let n = 0; n < 150; n++) gitHub.ci.check(SHA, { name: `job ${n}` });
    gitHub.ci.check(SHA, { name: 'job 7', conclusion: 'failure' });
    gitHub.ci.check('d'.repeat(40), { name: 'of another commit', conclusion: 'failure' });
    const ci = await readable();
    expect(ci.checkRuns).toHaveLength(150);
    expect(ci.checkRuns.find(({ name }) => name === 'job 7')).toMatchObject({ conclusion: 'failure', jobId: expect.any(Number) });
    expect(gitHub.requests.filter(request => request.includes('/check-runs'))).toHaveLength(2);
  });

  test('a check of another app has no job, and its summary is read', async () => {
    gitHub.ci.check(SHA, { name: 'scan', app: 'other-ci', conclusion: 'failure', summary: 'Two findings' });
    expect((await readable()).checkRuns).toEqual([{ id: expect.any(Number), name: 'scan', status: 'completed', conclusion: 'failure', summary: 'Two findings', completedAt: expect.any(String) }]);
  });

  test('commit statuses: the latest per context', async () => {
    gitHub.ci.status(SHA, { context: 'ci/other', state: 'pending' });
    gitHub.ci.status(SHA, { context: 'ci/other', state: 'error', description: 'Timed out' });
    gitHub.ci.status(SHA, { context: 'ci/docs', state: 'success' });
    expect((await readable()).statuses).toEqual([{ context: 'ci/docs', state: 'success' }, { context: 'ci/other', state: 'error', description: 'Timed out' }]);
  });

  test('workflow runs of the commit, such as one that waits for an approval', async () => {
    gitHub.ci.run(SHA, { name: 'CI', status: 'completed', conclusion: 'action_required' });
    gitHub.ci.run('d'.repeat(40), { name: 'CI' });
    expect((await readable()).workflowRuns).toEqual([{ id: expect.any(Number), name: 'CI', status: 'completed', conclusion: 'action_required' }]);
  });

  test('a job\'s log: through GitHub\'s redirect to the host that stores it, read up to 10 MB', async () => {
    const run = gitHub.ci.run(SHA, { conclusion: 'failure' });
    const failed = gitHub.ci.check(SHA, { name: 'test', conclusion: 'failure', log: 'expected 3 to be 4\n', run: run.id });
    gitHub.ci.check(SHA, { name: 'lint', log: 'fine\n', run: run.id });
    const ci = await readable(true);
    // Only the failed job's.
    expect([...ci.logs]).toEqual([[failed.id, { text: 'expected 3 to be 4\n', cut: false }]]);
    expect(await as().jobLog(failed.id, 8)).toEqual({ text: 'expected', cut: true });
    expect(await as().jobLog(failed.id, 19)).toEqual({ text: 'expected 3 to be 4\n', cut: false });
  });

  test('escape: the token is not sent to the host that stores the log; control: it goes to GitHub with the call', async () => {
    const failed = gitHub.ci.check(SHA, { name: 'test', conclusion: 'failure', log: 'expected 3 to be 4\n' });
    const toGitHub: (string | null)[] = [];
    gitHub.intercept = request => void (new URL(request.url).pathname.endsWith('/logs') && toGitHub.push(request.headers.get('authorization')));
    expect(await as().jobLog(failed.id, 1024)).toEqual({ text: 'expected 3 to be 4\n', cut: false });
    expect(gitHub.requests).toContain('GET store');
    expect(gitHub.requests).not.toContain('GET store with a token');
    // Control: the call to GitHub has it.
    expect(toGitHub).toEqual([`Bearer ${TOKEN}`]);
  });

  test('a redirect of the host that stores it is not followed', async () => {
    const failed = gitHub.ci.check(SHA, { name: 'test', conclusion: 'failure', log: 'x' });
    const seen: string[] = [];
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (seen.push(request.url), new Response('elsewhere')) });
    const store = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('', { status: 302, headers: { location: `http://127.0.0.1:${other.port}/` } }) });
    gitHub.intercept = request => (new URL(request.url).pathname.endsWith('/logs') ? new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${store.port}/log` } }) : undefined);
    const error = await as().jobLog(failed.id, 1024).then(() => undefined, (problem: GitHubError) => problem);
    await Promise.all([other.stop(true), store.stop(true)]);
    expect(error?.message).toContain('the host that stores it answered 302');
    expect(seen).toEqual([]);
  });

  test.each([403, 404] as const)('without the right for check runs (%i), the jobs of GitHub Actions are read in their place, with a note', async status => {
    const run = gitHub.ci.run(SHA, { conclusion: 'failure' });
    gitHub.ci.check(SHA, { name: 'test', conclusion: 'failure', run: run.id });
    gitHub.ci.check(SHA, { name: 'scan', app: 'other-ci', conclusion: 'failure' });
    gitHub.ci.refuse = { checks: status };
    const ci = await readable();
    expect(ci.checkRuns).toEqual([{ id: expect.any(Number), name: 'test', status: 'completed', conclusion: 'failure', jobId: expect.any(Number), completedAt: expect.any(String) }]);
    expect(ci.notes).toEqual([`The check runs could not be read (GitHub answered ${status}), so the jobs of GitHub Actions were read in their place. Checks of other services are not seen.`]);
  });

  test.each([403, 404] as const)('without the rights for check runs and Actions (%i): not readable, with the rights named', async status => {
    gitHub.ci.refuse = { checks: status, actions: status };
    expect(await readCi(as(), SHA)).toEqual({ readable: false, reason: `GitHub refused to show the CI of ccccccc: its check runs and its workflow runs (GitHub answered ${status} and ${status}). The token needs the rights "Commit statuses: Read" and "Actions: Read".` });
  });

  test.each([403, 404] as const)('without the right for statuses (%i): not readable', async status => {
    gitHub.ci.refuse = { statuses: status };
    expect(await readCi(as(), SHA)).toEqual({ readable: false, reason: `GitHub refused to show the CI of ccccccc: its commit statuses (GitHub answered ${status}). The token needs the rights "Commit statuses: Read" and "Actions: Read".` });
  });

  test.each([403, 404] as const)('without the right for Actions only (%i): read, and the workflow runs and logs are notes', async status => {
    gitHub.ci.check(SHA, { name: 'test', conclusion: 'failure', log: 'x' });
    gitHub.ci.refuse = { actions: status };
    const ci = await readable(true);
    expect(ci.checkRuns).toHaveLength(1);
    expect(ci.logs.size).toBe(0);
    expect(ci.notes).toEqual([
      `The workflow runs of GitHub Actions could not be read (GitHub answered ${status}): the token may lack the right "Actions: Read". A run that waits for an approval, or that failed without a job, is not seen.`,
      `The log of job ${ci.checkRuns[0]!.id} could not be read (GitHub answered ${status}): the token may lack the right "Actions: Read", or the log is gone.`,
    ]);
  });

  test('asked to wait, or no answer: the read fails, and is not taken for a missing right', async () => {
    gitHub.intercept = () => Response.json({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 60) } });
    expect((await readCi(as(), SHA).then(() => undefined, (error: GitHubError) => error))?.waitUntil).toBeDefined();
    await expect(readCi(as(), 'main')).rejects.toThrow('This is not a commit, so its CI was not read');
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
