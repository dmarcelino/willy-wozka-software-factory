// A merge of one of the pull requests of a ticket with several repos, while another is open (spec
// superproject-pull-requests, "A merge of one leaves the others open", ticket-dispatch, "One of several merged",
// ticket-close, "One of several"), through the poller and the dispatcher. A kill is what it leaves: the
// steps before it were done, and the ones after it were not.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { settleMerged } from '../src/close/close.ts';
import { API, APP, BRANCH, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { APP_CHANGE, CHANGES, inReview, isBack, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

const ALL = { ...CHANGES, ...APP_CHANGE };
const review = (at: InReview, repo: string, text: string) => at.gitHubs[repo]!.act.review(at.pullOf(repo), 'bob', 'COMMENTED', { body: text });

describe('a merge of one leaves the others open', () => {
  test('its branch and the change in its worktree are gone, the other pull request and its worktree stay, and nothing starts', async () => {
    const at = await inReview();
    await at.merge(API, { squash: true });
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('merged')).toEqual(['done']);
    expect(await at.onGitHub(API)).toBe('');
    expect(await isBack(at)).toBe(true);
    expect(await at.onGitHub(PLATFORM)).not.toBe('');
    expect(at.platform.pulls.at(-1)).toMatchObject({ state: 'open' });
    expect(at.read('docs/orders.md')).toBe('orders\n');
    expect(at.issue().state).toBe('open');
    expect(at.runs()).toEqual([]);
    expect(at.out.at(-1)).toContain(`pull request #101 of ${API} was merged, so its branch was deleted`);
    expect(at.out.at(-1)).toContain(`Still open: #101 of ${PLATFORM}.`);
    // Read twice: nothing more.
    const said = at.out.length;
    await at.pass();
    expect(at.out).toHaveLength(said);
  });

  test('during a fix run: the run goes on and succeeds, and only then the worktree is taken back', async () => {
    const at = await inReview();
    at.holding();
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    await at.merge(API);
    await at.start();
    expect(at.events('merged')).toEqual(['new']);
    expect(at.read('libs/api/src/api.ts')).toBe('new\n');
    expect(await isBack(at)).toBe(false);
    at.go();
    await at.dispatcher.settled();
    await at.pass();
    expect(at.runs()).toEqual(['succeeded']);
    expect(at.events('merged')).toEqual(['done']);
    expect(await at.onGitHub(API)).toBe('');
    expect(await isBack(at)).toBe(true);
  });

  test('while a stopped run waits: the run is continued first, and then the merge is settled', async () => {
    const at = await inReview();
    at.holding();
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    await at.dispatcher.stop();
    await at.merge(API);
    at.go();
    const next = at.restarted();
    await at.pass(next);
    expect(at.runs()).toEqual(['cancelled', 'succeeded']);
    expect(at.events('merged')).toEqual(['new']);
    await at.pass(next);
    expect(at.events('merged')).toEqual(['done']);
    expect(await isBack(at)).toBe(true);
  });

  test('killed after the branch was deleted on GitHub: the next pass takes the worktree back', async () => {
    const at = await inReview();
    await at.merge(API, { squash: true });
    await at.poll();
    await at.api.git.text(['update-ref', '-d', `refs/heads/${BRANCH}`]);
    expect(await isBack(at)).toBe(false);
    await at.pass();
    expect(await isBack(at)).toBe(true);
    expect(at.events('merged')).toEqual(['done']);
  });

  test('killed after the worktree was taken back: the next pass finishes the event, and changes nothing', async () => {
    const at = await inReview();
    await at.merge(API, { squash: true });
    await at.poll();
    expect(await settleMerged(at.close, TICKET, { tracker: API, key: '101' })).toEqual({ result: 'settled' });
    expect(at.events('merged')).toEqual(['new']);
    await at.pass();
    expect(at.events('merged')).toEqual(['done']);
    expect(await isBack(at)).toBe(true);
    expect(at.stage()).toBe('review');
  });

  test('the repo gets a second pull request after its first was merged, and the merge of that one is settled too', async () => {
    const at = await inReview();
    await at.merge(API, { squash: true });
    await at.pass();
    await at.propose({ 'libs/api/orders.ts': 'second\n' });
    expect(at.pullOf(API)).toBe(102);
    await at.poll();
    await at.merge(API, { squash: true });
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('merged')).toEqual(['done', 'done']);
    expect(await at.onGitHub(API)).toBe('');
    expect(await isBack(at)).toBe(true);
  });

  test('two merges in one pass, with a third pull request open: both are settled', async () => {
    const at = await inReview(ALL);
    await at.merge(API);
    await at.merge(APP, { squash: true });
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('merged')).toEqual(['done', 'done']);
    expect([await at.onGitHub(API), await at.onGitHub(APP)]).toEqual(['', '']);
    expect(await isBack(at)).toBe(true);
    expect(at.read('docs/orders.md')).toBe('orders\n');
  });
});
