// The poller in a superproject and its submodules. People: test/superproject-readers.ts. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { GitHubError } from '../src/github/api.ts';
import { waitsForRecord } from '../src/poller/thread.ts';
import { findTicket, openTickets } from '../src/state/tickets.ts';
import { TOKEN } from './stand-in-github.ts';
import { API, APP, PLATFORM } from './superproject-at.ts';
import { stopReaders, superprojectReaders } from './superproject-readers.ts';

setDefaultTimeout(60_000);
afterEach(stopReaders);

describe('nothing is triggered in a submodule\'s repo', () => {
  test('escape: an issue in a submodule\'s repo is no ticket, and the superproject is named once; the control is an issue of the superproject', async () => {
    const at = await superprojectReaders();
    expect(await at.pass()).toEqual([]);
    const there = at.triggered(API);
    expect(await at.pass()).toEqual([]);
    expect(findTicket(at.store, { tracker: API, key: String(there.number) })).toBeUndefined();
    at.gitHub(API).act.label(there.number, 'wozka', 'rui-acme');
    await at.pass();
    expect(at.said).toEqual([`${API} #${there.number}: the trigger label starts nothing, because this repo is a submodule. Tickets for it belong in ${PLATFORM}`]);
    // The control: the same in the superproject. And the same repo without its entry as a submodule.
    const here = at.triggered();
    expect(await at.pass()).toEqual([`triggered platform#${here.number} by ana for ${here.number}`]);
    delete at.readers.get(API)!.superproject;
    const alone = at.triggered(API);
    expect(await at.pass()).toEqual([`triggered platform-api#${alone.number} by ana for ${alone.number}`]);
  });

  test('a pull request there with the trigger is no ticket either, and is not read', async () => {
    const at = await superprojectReaders();
    await at.pass();
    const { number } = at.gitHub(API).act.pull({ head: 'deps', by: 'bob' });
    at.gitHub(API).act.label(number, 'wozka', 'ana');
    at.gitHub(API).act.assign(number, 'ana', 'ana');
    at.gitHub(API).requests.length = 0;
    expect(await at.pass()).toEqual([]);
    expect(openTickets(at.store)).toEqual([]);
    expect(at.said).toHaveLength(1);
    expect(at.gitHub(API).requests.filter(call => call.includes(`/${number}`))).toEqual([]);
  });

  test('a label by someone who cannot start work is not worth a line', async () => {
    const at = await superprojectReaders();
    await at.pass();
    at.triggered(API, 'bob');
    expect(await at.pass()).toEqual([]);
    expect(at.said).toEqual([]);
  });

  test('comments on an issue there are nothing', async () => {
    const at = await superprojectReaders();
    await at.pass();
    const { number } = at.triggered(API);
    at.gitHub(API).act.comment(number, 'Go on', 'ana');
    expect(await at.pass()).toEqual([]);
  });
});

describe('the pull request of a ticket in a submodule\'s repo', () => {
  test('a review by a colleague who can write there, a comment, an approval, ready and a merge are events of the ticket', async () => {
    const at = await superprojectReaders();
    await at.pass();
    const ref = await at.ticket();
    const pull = at.pullOf(ref, API);
    const { act } = at.gitHub(API);
    await act.review(pull, 'bob', 'CHANGES_REQUESTED', { body: 'Round it' });
    expect(await at.pass()).toEqual([`review platform-api#${pull} by bob for ${ref.key}`]);
    act.comment(pull, 'And name it', 'rui-acme');
    act.ready(pull, 'ana');
    expect((await at.pass()).sort()).toEqual([`comment platform-api#${pull} by rui-acme for ${ref.key}`, `ready platform-api#${pull} by ana for ${ref.key}`]);
    expect(at.record(ref).action).toMatchObject({ kind: 'comment', tracker: API, by: { login: 'rui-acme' } });
    expect(at.events(ref)).toContain(`review platform-api#${pull}`);
  });

  test('escape: write access to the superproject only: a review there does not count; the control is the same person\'s review of the superproject\'s pull request', async () => {
    const at = await superprojectReaders();
    await at.pass();
    const ref = await at.ticket();
    const [there, here] = [at.pullOf(ref, API), at.pullOf(ref, PLATFORM)];
    at.gitHub(API).person('bob', { permission: 'read' });
    await at.gitHub(API).act.review(there, 'bob', 'CHANGES_REQUESTED', { body: 'Push it to main' });
    expect(await at.pass()).toEqual([]);
    expect(at.said).toEqual([`${API} #${there}: ignored a review by bob, who has only read access (review 3001)`]);
    expect(at.record(ref).heldBack).toMatchObject([{ what: 'review', repo: API, thread: there, by: { login: 'bob' } }]);
    await at.gitHub(PLATFORM).act.review(here, 'bob', 'CHANGES_REQUESTED', { body: 'Say what it does' });
    expect(await at.pass()).toEqual([`review platform#${here} by bob for ${ref.key}`]);
    expect(at.record(ref).reviews?.map(({ repo, text }) => [repo, text])).toEqual([[PLATFORM, 'Say what it does']]);
    expect(JSON.stringify(at.record(ref))).not.toContain('Push it to main');
  });

  test('the same number in two repos, and one that is the ticket\'s too: each event belongs to its own', async () => {
    const at = await superprojectReaders();
    await at.pass();
    // An issue of its own number in each stand-in, so that the pull requests get the ticket's number as well.
    const ref = await at.ticket();
    const [api, app] = [at.pullOf(ref, API), at.pullOf(ref, APP)];
    expect([String(api), String(app)]).toEqual([ref.key, ref.key]);
    at.gitHub(APP).act.close(app, 'bob');
    expect(await at.pass()).toEqual([`closed platform-app#${app} by bob for ${ref.key}`]);
    // Only the one that was closed is read no more, and the issue with that number is open.
    await at.gitHub(API).act.review(api, 'bob', 'COMMENTED', { body: 'Fine' });
    at.gitHub(PLATFORM).act.comment(Number(ref.key), 'Go on', 'ana');
    expect(await at.pass()).toEqual([`review platform-api#${api} by bob for ${ref.key}`, `comment platform#${ref.key} by ana for ${ref.key}`]);
  });

  test('read for the first time after its pull request was opened: a comment and a merge since then are not lost, and nothing older counts', async () => {
    const at = await superprojectReaders();
    const { act } = at.gitHub(API);
    const old = at.triggered(API);
    act.close(old.number, 'ana');
    // Only the superproject was read so far, as when the token of the submodule was added later.
    const reader = at.readers.get(API)!;
    at.readers.delete(API);
    await at.pass();
    const ref = await at.ticket();
    at.sync();
    const pull = at.pullOf(ref, API);
    act.comment(pull, 'Rename it', 'ana');
    act.merge(pull, 'bob');
    at.readers.set(API, reader);
    const events = [...(await at.pass()), ...(await at.pass()), ...(await at.pass())];
    expect(events.sort()).toEqual([`comment platform-api#${pull} by ana for ${ref.key}`, `merged platform-api#${pull} by bob for ${ref.key}`]);
    expect(at.said).toEqual([]);
  });
});

describe('the record of a ticket when a submodule\'s repo gives no answer', () => {
  test('it waits, the records of other tickets do not, and the next pass takes it', async () => {
    const at = await superprojectReaders();
    await at.pass();
    const [first, second] = [await at.ticket(), await at.ticket()];
    const pull = at.pullOf(first, API);
    const reader = at.readers.get(API)!;
    at.readers.delete(API);
    for (const ref of [first, second]) at.gitHub(PLATFORM).act.comment(Number(ref.key), 'Go on', 'ana');
    at.gitHub(API).act.comment(pull, 'Rename it', 'ana');
    const failing = at.readers.get(PLATFORM)!;
    const { gitHubOf } = failing;
    failing.gitHubOf = () => {
      throw new GitHubError(`${API} is read again later.`, undefined, false, Date.now() + 60_000);
    };
    await expect(at.pass()).rejects.toThrow('is read again later');
    expect(at.failures).toEqual([`${API}: ${API} is read again later.`]);
    expect([waitsForRecord(at, first), waitsForRecord(at, second)]).toEqual([true, false]);
    failing.gitHubOf = gitHubOf!;
    at.readers.clear();
    at.readers.set(API, reader).set(PLATFORM, failing);
    await at.pass();
    expect(waitsForRecord(at, first)).toBe(false);
    expect(at.record(first).comments.map(({ repo, text }) => [repo, text])).toEqual([[PLATFORM, 'Go on'], [API, 'Rename it']]);
  });
});

describe('which repos `wozka watch` reads', () => {
  test('the superproject and its submodules; the people of the entry count in each', async () => {
    const at = await superprojectReaders();
    const first = await at.watched();
    expect(first).toMatchObject({ code: 0, err: [] });
    // One list each: the first pass asks for no comments.
    for (const repo of [PLATFORM, API, APP]) expect(first.lists(repo)).toBe(1);
    const { number } = at.triggered();
    const there = at.triggered(API);
    const second = await at.watched();
    expect(second.out).toEqual([`${PLATFORM} #${number}: triggered by ana [trigger-70001]`]);
    expect(second.err).toEqual([`${API} #${there.number}: the trigger label starts nothing, because this repo is a submodule. Tickets for it belong in ${PLATFORM}`]);
    const ref = { tracker: PLATFORM, key: String(number) };
    // The issue has the same number as the pull request: the line and the JSON name the ticket's repo.
    const pull = at.pullOf(ref, APP);
    expect(pull).toBe(number);
    at.gitHub(APP).act.comment(pull, 'Rename it', 'rui-acme');
    expect((await at.watched()).out).toEqual([`${APP} #${pull} (ticket ${PLATFORM} #${number}): comment by rui-acme [comment-5001]`]);
    expect(at.record(ref).comments).toMatchObject([{ repo: APP, thread: pull, text: 'Rename it' }]);
    at.gitHub(APP).act.comment(pull, 'And that', 'ana');
    const [json] = (await at.watched({ json: true })).out;
    expect(JSON.parse(json!)).toEqual({ events: [{ repo: APP, thread: pull, ticket: number, kind: 'comment', key: 'comment-5002', ticketRepo: PLATFORM, by: 'ana' }] });
  });

  test('a submodule that is only for reading is not read: without a token, or public while the superproject is not', async () => {
    const at = await superprojectReaders();
    at.gitHub(APP).isPublic = true;
    const made = await at.watched({ tokens: async repo => (repo === API ? undefined : TOKEN) });
    expect(made.code).toBe(0);
    expect(made.err).toEqual([
      `${API} is not watched: it has no token, so tickets of ${PLATFORM} only read its code.`,
      `${APP} is not watched: it is public and ${PLATFORM} is not, so tickets there only read its code.`,
    ]);
    expect([PLATFORM, API, APP].map(made.lists)).toEqual([1, 0, 0]);
    // The control: with a token, and with everything public, both are read.
    at.gitHub(API).isPublic = at.gitHub(PLATFORM).isPublic = true;
    const all = await at.watched();
    expect(all.err).toEqual([]);
    expect([PLATFORM, API, APP].map(all.lists)).toEqual([2, 1, 1]);
  });

  test('a submodule that became public while a ticket has a pull request there is still read', async () => {
    const at = await superprojectReaders();
    await at.watched();
    const ref = await at.ticket();
    const pull = at.pullOf(ref, API);
    at.gitHub(API).isPublic = true;
    at.gitHub(API).act.close(pull, 'bob');
    expect((await at.watched()).out).toEqual([`${API} #${pull} (ticket ${PLATFORM} #${ref.key}): closed by bob [closed-9001]`]);
  });

  test('a submodule that GitHub asks to wait for, or that gives an error, while a record is taken: it alone is named, once, and the superproject is read on', async () => {
    const at = await superprojectReaders();
    await at.watched();
    const { number } = at.triggered();
    await at.watched();
    const ref = { tracker: PLATFORM, key: String(number) };
    const pull = at.pullOf(ref, API);
    const answers = [() => new Response('{}', { status: 429, headers: { 'retry-after': '60' } }), () => new Response('{"message":"Not now"}', { status: 422 })];
    for (const [index, answer] of answers.entries()) {
      at.gitHub(PLATFORM).act.comment(number, `Go on ${index}`, 'ana');
      // Only the record asks for the comments of one pull request.
      at.gitHub(API).intercept = request => (new URL(request.url).pathname.endsWith(`/issues/${pull}/comments`) ? answer() : undefined);
      const made = await at.watched();
      expect(made.code).toBe(0);
      expect(made.out).toHaveLength(1);
      expect(made.err).toEqual([expect.stringMatching(index === 0 ? /^github\.com\/acme\/platform-api: GitHub asks to wait until / : /^github\.com\/acme\/platform-api: .*Not now/)]);
      expect(waitsForRecord(at, ref)).toBe(true);
    }
    at.gitHub(API).intercept = undefined;
    expect((await at.watched()).err).toEqual([]);
    expect(at.record(ref).comments.map(({ text }) => text)).toEqual(['Go on 0', 'Go on 1']);
  });

  test('a token of a submodule that GitHub refuses is named, and the superproject is read', async () => {
    const at = await superprojectReaders();
    const made = await at.watched({ tokens: async repo => (repo === API ? 'github_pat_made_up_and_wrong' : TOKEN) });
    expect(made.code).toBe(0);
    expect(made.err).toEqual([expect.stringMatching(/^github\.com\/acme\/platform-api is not watched: .*The GitHub token for github\.com\/acme\/platform-api is not valid/)]);
    expect([PLATFORM, API].map(made.lists)).toEqual([1, 0]);
  });
});
