// The calls that only read, for the poller, against the stand-in for GitHub.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitHub, type GitHubError } from '../src/github/api.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(30_000);

const REPO = 'github.com/acme/webshop';

let gitHub: StandInGitHub;
beforeEach(async () => void (gitHub = await standInGitHub()));
afterEach(() => gitHub.stop());
const client = () => new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address });
const refusal = (call: Promise<unknown>): Promise<GitHubError> => call.then(() => { throw new Error('It was not refused'); }, (error: GitHubError) => error);
const apiRequests = () => gitHub.requests.filter(request => request.includes(' /api/'));

describe('the stand-in imitates the events', () => {
  test('a label added as a colleague names that colleague as the actor', async () => {
    const issue = gitHub.act.issue({ title: 'Cart' });
    gitHub.act.label(issue.number, 'wozka', 'bob');
    const listed = await client().list('/issues/events?per_page=100');
    if (!listed.modified) throw new Error('not modified');
    expect(listed.items).toMatchObject([{ event: 'labeled', actor: { login: 'bob', id: gitHub.people.get('bob')!.id }, label: { name: 'wozka' }, issue: { number: issue.number } }]);
  });

  test('ids and times only grow, and the events are newest first', async () => {
    const issue = gitHub.act.issue({});
    gitHub.act.label(issue.number, 'wozka', 'ana');
    gitHub.act.assign(issue.number, 'ana', 'ana');
    gitHub.act.close(issue.number, 'bob');
    const listed = await client().list('/issues/events');
    if (!listed.modified) throw new Error('not modified');
    const items = listed.items as { id: number; created_at: string }[];
    expect(items.map(({ id }) => id)).toEqual([...items.map(({ id }) => id)].sort((a, b) => b - a));
    expect(items[0]!.created_at > items[2]!.created_at).toBe(true);
  });

  test('comments, edits, reviews, merges and the rights of people are there', async () => {
    const issue = gitHub.act.issue({});
    const comment = gitHub.act.comment(issue.number, 'One', 'eve');
    gitHub.act.edit(comment.id, 'Two');
    expect(await client().rightsOf('eve')).toBe('read');
    expect(await client().rightsOf('bob')).toBe('write');
    const comments = await client().list(`/issues/comments?since=2020-01-01T00:00:00Z&sort=updated&direction=asc`);
    if (!comments.modified) throw new Error('not modified');
    expect(comments.items).toMatchObject([{ id: comment.id, body: 'Two', user: { login: 'eve' } }]);
    const [first] = comments.items as { created_at: string; updated_at: string }[];
    expect(first!.updated_at > first!.created_at).toBe(true);
  });
});

describe('reading', () => {
  test('the owner of the token, and a person by login', async () => {
    expect(await client().tokenOwner()).toEqual({ id: gitHub.people.get('ana')!.id, login: 'ana', bot: false });
    expect(await client().account('ci-bot[bot]')).toMatchObject({ login: 'ci-bot[bot]', bot: true });
    expect(await client().account('nobody-here')).toBeUndefined();
    await expect(client().account('ana/../x')).rejects.toThrow('is not a GitHub login');
  });

  test('pages are followed up to the limit, which is said', async () => {
    const issue = gitHub.act.issue({});
    for (let i = 0; i < 7; i++) gitHub.act.comment(issue.number, `Comment ${i}`, 'ana');
    const all = await client().list(`/issues/${issue.number}/comments?per_page=2`);
    expect(all).toMatchObject({ modified: true, more: false });
    if (all.modified) expect(all.items).toHaveLength(7);
    const some = await client().list(`/issues/${issue.number}/comments?per_page=2`, { pages: 2 });
    expect(some).toMatchObject({ modified: true, more: true });
    if (some.modified) expect(some.items).toHaveLength(4);
    const enough = await client().list(`/issues/${issue.number}/comments?per_page=2`, { enough: page => page.length > 0 });
    if (enough.modified) expect(enough.items).toHaveLength(2);
  });

  test('a list that did not change is answered with not modified', async () => {
    const issue = gitHub.act.issue({});
    gitHub.act.label(issue.number, 'wozka', 'ana');
    const first = await client().list('/issues/events?per_page=100');
    if (!first.modified) throw new Error('not modified');
    expect(first.etag).toBeString();
    expect(await client().list('/issues/events?per_page=100', { etag: first.etag })).toEqual({ modified: false });
    gitHub.act.assign(issue.number, 'ana', 'ana');
    expect(await client().list('/issues/events?per_page=100', { etag: first.etag })).toMatchObject({ modified: true });
  });

  test('the interval GitHub asks for is passed on', async () => {
    gitHub.pollInterval = 60;
    expect(await client().list('/issues/events')).toMatchObject({ pollAfterMs: 60_000 });
  });

  test('a wait that GitHub asks for is passed on as a time', async () => {
    gitHub.intercept = () => Response.json({}, { status: 429, headers: { 'retry-after': '120' } });
    const error = await refusal(client().list('/issues/events'));
    expect(error.waitUntil! - Date.now()).toBeGreaterThan(100_000);
    expect(error.message).toContain('too many requests');
  });

  test('a call that failed is not repeated', async () => {
    gitHub.intercept = () => Response.json({}, { status: 502 });
    await refusal(client().list('/issues/events'));
    expect(apiRequests()).toHaveLength(1);
  });

  test('a next page elsewhere is not read, and the token does not go there', async () => {
    let seen = 0;
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => (seen++, Response.json([])) });
    try {
      gitHub.intercept = () => Response.json([{ id: 1 }], { headers: { link: `<http://127.0.0.1:${other.port}/api/repos/acme/webshop/issues/events?page=2>; rel="next"` } });
      expect((await refusal(client().list('/issues/events'))).message).toContain('elsewhere');
      gitHub.intercept = () => Response.json([{ id: 1 }], { headers: { link: `<${gitHub.address}/repos/acme/other/issues/events?page=2>; rel="next"` } });
      expect((await refusal(client().list('/issues/events'))).message).toContain('elsewhere');
      expect(seen).toBe(0);
    } finally {
      await other.stop(true);
    }
  });

  test('every reading call is a GET without a body', async () => {
    const methods: string[] = [];
    gitHub.intercept = async (request, body) => {
      methods.push(`${request.method}${body === '' ? '' : ' with a body'}`);
      return undefined;
    };
    const issue = gitHub.act.issue({});
    await client().tokenOwner();
    await client().account('bob');
    await client().rightsOf('bob');
    await client().issue(issue.number);
    await client().list('/issues/events');
    await client().list(`/issues/${issue.number}/comments`);
    expect(new Set(methods)).toEqual(new Set(['GET']));
  });
});
