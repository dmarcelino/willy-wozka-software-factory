// A run that met a limit of the Claude plan (spec engine-runs), with the stand-ins of test/engine-at.ts: the test records
// the limit as an agent step does, while the script in the place of Archon's workflow is still at work. A file beside
// test/engine.test.ts, so that neither takes too long. The real Archon: e2e/usage-limit.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { RUN_CONFIG } from '../src/engine/archon-engine.ts';
import { askCancel, latestRun, runningRuns, runOf, setWait } from '../src/state/runs.ts';
import { limitReached, recordPlan } from '../src/state/plan.ts';
import { type At, BUILD, engineAt } from './engine-at.ts';
import { OTHER, REPO, TICKET } from './ticket-factory.ts';
import { until } from './triage-at.ts';

setDefaultTimeout(120_000);

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
/** The step is at work for longer than any test waits. */
const busy = (at: At) => at.step('build', `pwd >> "${at.mark('folders')}"; touch "${at.mark('started')}"; sleep 60; touch "${at.mark('finished')}"`);
const isAtWork = (at: At) => until(() => existsSync(at.mark('started')) && latestRun(at.store, TICKET)?.engineId !== null);
const running = async (at: At) => (await at.at.driver.list()).filter(box => box.running).map(({ name }) => name);

describe('a run that met a limit of the plan', () => {
  test('its run at Archon ends, its place is free, and it is recorded with until when it waits. Continued after the reset in the same worktree', async () => {
    const at = await engineAt();
    at.config('parallel: 1\n');
    busy(at);
    const id = at.event();
    const start = at.start(id);
    await isAtWork(at);
    const { id: run } = latestRun(at.store, TICKET)!;
    const reset = inHours(3);
    const met = performance.now();
    limitReached(at.store, 'five_hour', reset);
    setWait(at.store, run, reset);
    expect(await start).toMatchObject({ started: true, run: { state: 'interrupted', reason: 'usage-limit', waitsUntil: reset } });
    expect(((await start) as { error?: Error }).error).toBeUndefined();
    expect(performance.now() - met).toBeLessThan(30_000);
    expect(existsSync(at.mark('finished'))).toBe(false);
    expect(at.archonDb()).toMatch(/\|build\|failed\|/);
    expect(at.archonDb()).not.toMatch(/\|(running|pending|paused)\|/);
    expect(await running(at)).toEqual([]);
    expect(runningRuns(at.store)).toEqual([]);

    // Before the reset neither this run nor one of another ticket starts, and nothing of either is recorded.
    const again = () => at.engine.start({ event: id, workflow: 'build', wish: { repo: REPO, title: 'Cart' }, continues: run });
    expect(await again()).toMatchObject({ started: false, why: 'held', hold: { until: reset } });
    const other = at.event(OTHER);
    expect(await at.start(other, 'build', OTHER)).toMatchObject({ started: false, why: 'held', hold: { for: 'five_hour', until: reset } });
    expect(at.isNew(other)).toBe(true);
    expect(latestRun(at.store, TICKET)?.id).toBe(run);

    at.store.transaction(db => {
      db.run('UPDATE run SET waits_until = ?', [inHours(-1)]);
      db.run('UPDATE plan_limit SET resets_at = ?', [inHours(-1)]);
    });
    at.step('build', `pwd >> "${at.mark('folders')}"`);
    expect(await again()).toMatchObject({ started: true, run: { state: 'succeeded', continues: run } });
    const folders = readFileSync(at.mark('folders'), 'utf8').trim().split('\n').map(folder => realpathSync(folder));
    expect(folders).toHaveLength(2);
    expect(new Set(folders).size).toBe(1);
  });

  test('a cancel that came first keeps its outcome', async () => {
    const at = await engineAt();
    busy(at);
    const start = at.start(at.event());
    await isAtWork(at);
    askCancel(at.store, TICKET);
    setWait(at.store, latestRun(at.store, TICKET)!.id, inHours(3));
    expect(await start).toMatchObject({ started: true, run: { state: 'cancelled', reason: null } });
  });

  test('a stop of the factory and the time limit that came first keep theirs', async () => {
    const at = await engineAt();
    busy(at);
    const holder = at.drive('start', { event: at.event() });
    await isAtWork(at);
    // Archon is told to end, and the limit is met while it does.
    holder.kill('SIGINT');
    await until(() => !at.archonDb().includes('|running|'));
    setWait(at.store, latestRun(at.store, TICKET)!.id, inHours(3));
    await holder.exited;
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'cancelled', reason: 'stopped' });

    const slow = await engineAt({ timeLimitMs: 1_500 });
    busy(slow);
    const start = slow.start(slow.event());
    await until(() => slow.archonDb().includes('|build|failed|'));
    setWait(slow.store, latestRun(slow.store, TICKET)!.id, inHours(3));
    expect(await start).toMatchObject({ started: true, run: { state: 'interrupted', reason: 'time-limit' } });
  });

  test('the holder is killed right after the step met the limit: left behind at the next start, and not continued before the reset', async () => {
    const at = await engineAt();
    busy(at);
    const id = at.event();
    const holder = at.drive('start', { event: id });
    await isAtWork(at);
    const { id: run } = latestRun(at.store, TICKET)!;
    // Held still, so that it cannot see the limit before it is killed.
    holder.kill('SIGSTOP');
    const reset = inHours(3);
    setWait(at.store, run, reset);
    holder.kill('SIGKILL');
    await holder.exited;
    at.workflow('other', BUILD.replace('name: build', 'name: other'));
    expect(await at.start(at.event(OTHER), 'other', OTHER)).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(runOf(at.store, run)).toMatchObject({ state: 'interrupted', reason: 'left-behind', waitsUntil: reset });
    expect(await at.engine.start({ event: id, workflow: 'build', wish: { repo: REPO, title: 'Cart' }, continues: run })).toMatchObject({ started: false, why: 'held', hold: { for: 'run', until: reset } });
  });
});

test("a run with only steps for Codex: held at the developer's share of the Claude plan, and counted for the cap on runs", async () => {
  const at = await engineAt();
  at.config('codex: api-key\nbudget: { five_hour: 80, runs: 1 }\n');
  at.at.sbx.change({ openai: 'key' });
  at.workflow('build', 'name: build\ndescription: For a test.\nprovider: codex\nnodes:\n  - id: review\n    prompt: Review it.\n');
  const until = inHours(2);
  recordPlan(at.store, { five_hour: { used: 83, resetsAt: until } });
  const id = at.event();
  expect(await at.start(id)).toMatchObject({ started: false, why: 'held', hold: { for: 'five_hour', until } });
  expect(at.isNew(id)).toBe(true);
  expect(latestRun(at.store, TICKET)).toBeUndefined();

  at.store.transaction(db => db.run('UPDATE plan_limit SET resets_at = ?', [inHours(-1)]));
  expect(await at.start(id)).toMatchObject({ started: true, run: { state: 'succeeded' } });
  expect(await at.start(at.event())).toMatchObject({ started: false, why: 'held', hold: { for: 'runs' } });
});

test('every run is given the file that switches off Archon\'s own waiting for a limit', async () => {
  const at = await engineAt();
  // The arguments of Archon, which is what started this script.
  at.step('build', `ps -ww -o args= -p "$(ps -o ppid= -p $PPID | tr -d ' ')" > "${at.mark('args')}"; ps -ww -o args= -p $PPID >> "${at.mark('args')}"; for word in $(cat "${at.mark('args')}"); do case "$word" in */run-config.yaml) cp "$word" "${at.mark('config')}";; esac; done`);
  expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
  expect(readFileSync(at.mark('args'), 'utf8')).toMatch(/ --config \S+\/run-config\.yaml/);
  expect(readFileSync(at.mark('config'), 'utf8')).toBe(RUN_CONFIG);
  expect(RUN_CONFIG).toBe('assistant: claude\nworkflows:\n  autoResumeOnQuotaReset: false\n');
});
