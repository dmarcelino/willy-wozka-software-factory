// What a merge or a close of one of several pull requests means, as a table, and a close of one while another is open (spec
// superproject-pull-requests, "A close of one leaves the others open"), through the poller and the dispatcher. A merge of
// one is in test/superproject-merge.test.ts, and how such a ticket ends in test/superproject-end.test.ts and
// test/superproject-end-unmerged.test.ts. A kill is what it leaves: the steps before it were done, and the ones after it were not.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dropClosed } from '../src/close/close.ts';
import { outcomeOf, type Pull } from '../src/close/pulls.ts';
import { API, APP, BRANCH, PLATFORM, TICKET } from './superproject-at.ts';
import { stopSuperproject } from './superproject-at-github.ts';
import { commitWork, openMissing, pushWork } from '../src/host-steps/host-steps.ts';
import { AUTHOR } from './git-repos.ts';
import { APP_CHANGE, CHANGES, inReview, isBack, type InReview } from './superproject-close-at.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);
afterEach(stopSuperproject);

const ALL = { ...CHANGES, ...APP_CHANGE };
const review = (at: InReview, repo: string, text: string) => at.gitHubs[repo]!.act.review(at.pullOf(repo), 'bob', 'COMMENTED', { body: text });

describe('the table: what an event of one of several pull requests leads to', () => {
  const pull = (tracker: string, how: 'open' | 'merged' | 'closed' | 'unknown', key = '101'): Pull => ({ tracker, key, open: how === 'open', ...((how === 'merged' || how === 'closed') && { outcome: how }) });
  const on = (kind: 'merged' | 'closed' | 'ready' | 'comment', tracker = API, thread = '101') => ({ kind, tracker, thread });
  const rows: [name: string, pulls: Pull[], event: ReturnType<typeof on>, outcome: string, unopened?: string[]][] = [
    ['merged, another open', [pull(API, 'merged'), pull(APP, 'open')], on('merged'), 'settle'],
    ['merged, the last, all merged', [pull(API, 'merged'), pull(APP, 'merged')], on('merged'), 'end'],
    ['merged, the last, another closed', [pull(API, 'merged'), pull(APP, 'closed')], on('merged'), 'end'],
    ['closed, another open', [pull(API, 'closed'), pull(APP, 'open')], on('closed'), 'drop'],
    ['closed, the last, another merged', [pull(API, 'closed'), pull(APP, 'merged')], on('closed'), 'end'],
    ['closed, the last, none merged', [pull(API, 'closed'), pull(APP, 'closed')], on('closed'), 'over'],
    ['closed, the last, and how the other ended is not known', [pull(API, 'closed'), pull(APP, 'unknown')], on('closed'), 'over'],
    ['closed, and opened again since', [pull(API, 'open'), pull(APP, 'open')], on('closed'), 'nothing'],
    ['marked ready', [pull(API, 'open'), pull(APP, 'open')], on('ready'), 'ready'],
    ['of a pull request that is not among them, as a spec', [pull(API, 'merged'), pull(APP, 'open')], on('closed', API, '99'), 'nothing'],
    ['the same number in another repo', [pull(API, 'closed'), pull(APP, 'open')], on('merged', PLATFORM), 'nothing'],
    ['the repo in another case', [pull(API, 'merged'), pull(APP, 'open')], on('merged', API.toUpperCase()), 'settle'],
    ['merged, none open, and another repo has a change that never had one', [pull(API, 'merged')], on('merged'), 'settle', [APP]],
    ['closed, none open, and another repo has a change that never had one', [pull(API, 'closed')], on('closed'), 'over', [APP]],
  ];
  for (const [name, pulls, event, outcome, unopened] of rows) {
    test(name, () => {
      expect(outcomeOf(pulls, event, unopened) as string).toBe(outcome);
    });
  }
});

describe('a close of one leaves the others open', () => {
  test('its branch and its change are gone, the other pull request and its worktree stay, and nothing starts', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    await at.pass();
    expect(at.stage()).toBe('review');
    expect(at.events('closed')).toEqual(['done']);
    expect(await at.onGitHub(API)).toBe('');
    expect(at.read('libs/api/src/api.ts')).toBe('latest\n');
    expect(await isBack(at)).toBe(true);
    expect(await at.onGitHub(PLATFORM)).not.toBe('');
    expect(at.read('docs/orders.md')).toBe('orders\n');
    expect(at.runs()).toEqual([]);
    expect(at.said(PLATFORM)).toEqual([]);
    expect(at.err).toEqual([`Ticket 12 of ${PLATFORM}, in ${API}: the branch ${BRANCH} was deleted on GitHub.`]);
    expect(at.out.at(-1)).toContain(`pull request #101 of ${API} was closed without a merge, so what the ticket changed there is gone.`);
  });

  test('during a fix run: the run is cancelled and not started again by itself, and a review starts the fix again', async () => {
    const at = await inReview();
    at.holding(`touch "${at.mark('finished')}"`);
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    at.write({ 'libs/api/src/api.ts': 'half\n' });
    at.api.act.close(101, 'bob');
    await at.pass();
    expect(at.runs()).toEqual(['cancelled']);
    expect(existsSync(at.mark('finished'))).toBe(false);
    await at.pass();
    expect(at.events('closed')).toEqual(['done']);
    expect(at.read('libs/api/src/api.ts')).toBe('latest\n');
    expect(at.err.at(-1)).toContain('A review or a comment starts the fix again.');
    await at.pass();
    expect(at.runs()).toEqual(['cancelled']);
    at.step('true');
    await review(at, PLATFORM, 'Once more');
    await at.pass();
    expect(at.runs()).toEqual(['cancelled', 'succeeded']);
  });

  test('while a stopped run waits: that run is not continued', async () => {
    const at = await inReview();
    at.holding();
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    await at.dispatcher.stop();
    at.api.act.close(101, 'bob');
    at.go();
    const next = at.restarted();
    await at.pass(next);
    await at.pass(next);
    expect(at.runs()).toEqual(['cancelled']);
    expect(at.events('closed')).toEqual(['done']);
    expect(at.read('libs/api/src/api.ts')).toBe('latest\n');
    expect(at.err.at(-1)).toContain('A review or a comment starts the fix again.');
  });

  test('closed and opened again while a stopped run waits: the run is continued', async () => {
    const at = await inReview();
    at.holding();
    await review(at, PLATFORM, 'One');
    await at.start();
    await until(at.isFixing);
    await at.dispatcher.stop();
    at.api.act.close(101, 'bob');
    at.api.act.reopen(101, 'bob');
    at.go();
    const next = at.restarted();
    await at.pass(next);
    await at.pass(next);
    expect(at.runs()).toEqual(['cancelled', 'succeeded']);
    expect(at.read('libs/api/src/api.ts')).toBe('new\n');
  });

  test('killed after the branch was deleted on GitHub, and after the worktree was taken back: the next pass goes on', async () => {
    const at = await inReview(ALL);
    at.api.act.close(101, 'bob');
    at.app.act.close(101, 'bob');
    await at.poll();
    await at.api.git.text(['update-ref', '-d', `refs/heads/${BRANCH}`]);
    await dropClosed(at.close, TICKET, { tracker: APP, key: '101' });
    expect(at.events('closed')).toEqual(['new', 'new']);
    await at.pass();
    expect(at.events('closed')).toEqual(['done', 'done']);
    expect(at.read('libs/api/src/api.ts')).toBe('latest\n');
    expect(at.read('services/app/app.ts')).toBe('one\ntwo\nthree\n');
    expect(at.stage()).toBe('review');
  });

  test('a merge and a close in one pass, with a third open: each is done its own way', async () => {
    const at = await inReview(ALL);
    await at.merge(API);
    at.app.act.close(101, 'bob');
    await at.pass();
    expect([...at.events('merged'), ...at.events('closed')]).toEqual(['done', 'done']);
    expect(at.read('libs/api/src/api.ts')).toBe('new\n');
    expect(at.read('services/app/app.ts')).toBe('one\ntwo\nthree\n');
    expect(at.stage()).toBe('review');
    expect(at.out.at(-1)).toContain(`Still open: #101 of ${PLATFORM}.`);
  });

  test('closed and opened again before it was looked at: nothing is taken back; control: closed for good, it is', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    at.api.act.reopen(101, 'bob');
    await at.pass();
    expect(await at.onGitHub(API)).not.toBe('');
    expect(at.read('libs/api/src/api.ts')).toBe('new\n');
    at.api.act.close(101, 'bob');
    await at.pass();
    expect(await at.onGitHub(API)).toBe('');
    expect(at.read('libs/api/src/api.ts')).toBe('latest\n');
  });

  const fix = async (at: InReview, files: Record<string, string>) => {
    at.write(files);
    await commitWork(at.options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Fix') });
    return await pushWork(at.options, TICKET);
  };

  test('a later fix run that changes that repo again opens a new pull request there; control: while the close is not handled, none', async () => {
    const at = await inReview();
    at.api.act.close(101, 'bob');
    await at.poll();
    expect(at.events('closed')).toEqual(['new']);
    expect(await openMissing(at.options, TICKET, { text: '.wozka/out/pull-request.md' })).toEqual({ result: 'nothing', pulls: [] });
    await at.pass();
    expect(at.events('closed')).toEqual(['done']);
    await fix(at, { 'libs/api/orders.ts': 'another way\n' });
    expect(await openMissing(at.options, TICKET, { text: '.wozka/out/pull-request.md' })).toMatchObject({ result: 'opened', pulls: [{ repo: API, number: 102 }] });
  });

  test('GitHub refuses to delete its branch: the work in the other repos is still pushed', async () => {
    const at = await inReview();
    at.api.protectedBranches.add(BRANCH);
    at.api.act.close(101, 'bob');
    await at.pass();
    expect(await isBack(at)).toBe(true);
    const old = await at.onGitHub(API);
    expect(old).not.toBe('');
    expect(await fix(at, { 'docs/orders.md': 'fixed\n' })).toMatchObject({ result: 'pushed', repos: [{ repo: PLATFORM, result: 'pushed' }] });
    expect(await at.onGitHub(API)).toBe(old);
    // New work there cannot go on top of what was rejected, and the step says so.
    expect(await fix(at, { 'libs/api/orders.ts': 'another way\n' })).toMatchObject({ result: 'moved', repos: [{ repo: API, result: 'moved' }] });
  });
});
