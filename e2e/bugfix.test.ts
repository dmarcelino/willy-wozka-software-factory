// The factory's workflow `bugfix` with the real Archon and the compiled factory (e2e/bugfix-factory.ts). The workflow
// itself is the factory's: docs/workflows.md. Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { latestRun } from '../src/state/runs.ts';
import { findThread } from '../src/state/threads.ts';
import { findTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir } from '../test/helpers.ts';
import { until } from '../test/triage-at.ts';
import { REPO } from '../test/ticket-factory.ts';
import { bugfixFactory as makeFactory, FIX } from './bugfix-factory.ts';

setDefaultTimeout(300_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const bugfixFactory = () => makeFactory(stops);

describe('bugfix with the real Archon', () => {
  test('a routed ticket ends with an open pull request that is no draft, and the ticket in review', async () => {
    const at = await bugfixFactory();
    const { number, ref } = await at.routed();
    await at.pass();
    const run = latestRun(at.store, ref)!;
    expect(run).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    // What the agents read: the ticket, then the whole change against the base branch.
    const worktree = at.worktreeOf(ref);
    expect(JSON.parse(readFileSync(join(worktree, 'seen', 'ticket.json'), 'utf8'))).toMatchObject({ title: 'Cart total is wrong', workflow: { name: 'bugfix', by: 'triage' } });
    const diff = readFileSync(join(worktree, 'seen', 'change.diff'), 'utf8');
    expect(diff).toContain('+total = sum');
    expect(diff).toContain('cart.test.ts');
    expect(existsSync(join(worktree, 'seen', 'conflict.json'))).toBe(false);
    // On GitHub: the fix and its test, and the pull request.
    expect(await at.onGitHub(ref, 'cart.ts')).toBe('total = sum\n');
    expect(await at.onGitHub(ref, 'cart.test.ts')).toBe('expect(total).toBe(sum)\n');
    expect(await at.onGitHub(ref, '.wozka/in/ticket.json')).toBe('');
    expect(at.gitHub.pulls).toMatchObject([{ title: 'Fix the cart total', draft: false, state: 'open', head: findWorktree(at.store, ref)!.branch }]);
    const body = at.gitHub.pulls[0]!.body;
    for (const part of ['## Summary', '| cart.ts | The total |', '## Tests', '## Against the ticket', 'opened by the Willy Wozka software factory', `Closes #${number}`]) expect(body).toContain(part);
    expect(findThread(at.store, { tracker: REPO, key: String(at.gitHub.pulls[0]!.number) })).toMatchObject({ kind: 'pull-request' });
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toEqual([]);
  });

  test('a base branch that conflicts: resolved by the review, committed as a merge, and pushed without force', async () => {
    const at = await bugfixFactory();
    const { ref } = await at.routed();
    // The fix waits until the base branch on GitHub has moved under it.
    at.commands({ 'bugfix.md': FIX(`touch '${join(at.marks, 'fixing')}'; while [ ! -f '${join(at.marks, 'go')}' ]; do sleep 0.1; done; `) });
    await at.start();
    await until(() => existsSync(join(at.marks, 'fixing')), 120_000);
    await commit(at.at.upstream.dir, { 'cart.ts': 'total = sum - 1 + 0\n' });
    await at.publish();
    writeFileSync(join(at.marks, 'go'), '');
    await at.dispatcher.settled();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded' });
    expect(at.err).toEqual([]);
    expect(JSON.parse(readFileSync(join(at.worktreeOf(ref), 'seen', 'conflict.json'), 'utf8'))).toEqual({ files: ['cart.ts'] });
    expect(await at.onGitHub(ref, 'cart.ts')).toBe('total = sum\nshipping = 0\n');
    expect(await at.parents(ref)).toBe(2);
    expect((await at.subjects(ref))[0]).toBe(`Merge branch 'main' into ${findWorktree(at.store, ref)!.branch}`);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(findWorktree(at.store, ref)?.state).toBe('ready');
  });

  test('an agent step that fails: said, told on the issue once, and started again by a comment of the developer', async () => {
    const at = await bugfixFactory();
    const { number, ref } = await at.routed();
    at.commands({ 'bugfix.md': 'Give up.\n\nSH{echo left > seen-before.txt}SH EXIT{1}EXIT\n' });
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'failed' });
    expect(at.err.filter(line => line.startsWith(`${REPO} #${number}: bugfix failed. `))).toHaveLength(1);
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toHaveLength(1);
    expect(findTicket(at.store, ref)?.stage).toBe('build');
    expect(at.gitHub.pulls).toEqual([]);
    // Nothing by itself.
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'failed' });
    // The developer comments, and the work starts again in the same worktree.
    at.commands({ 'bugfix.md': FIX() });
    at.gitHub.act.comment(number, 'Try again, please.', 'ana');
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded', continues: null });
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(at.gitHub.pulls).toMatchObject([{ draft: false, state: 'open' }]);
    expect(at.comments(number).filter(body => body.startsWith(WORK_FAILED_COMMENT))).toHaveLength(1);
  });
});
