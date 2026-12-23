// How much of the Claude plan is used, asked before an agent step (spec usage-budget and agent-step), with the stand-ins for
// sbx and Claude Code. The real one is asked in sandbox/agent-step.test.ts. All figures are made up.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askPlanUse } from '../src/sandbox/plan-usage.ts';
import { DEFAULT_BUDGET } from '../src/config/machine.ts';
import { forgetPlan, holdOf, knownOf } from '../src/state/plan.ts';
import { endRun } from '../src/state/runs.ts';
import { inHours, stepAt } from './plan-at.ts';

setDefaultTimeout(60_000);

describe('the factory asks how much is used', () => {
  test('before the first step of a run: both limits with their resets, and the step runs', async () => {
    const at = await stepAt();
    const [five, week] = [inHours(2), inHours(50)];
    at.plan({ five_hour: { utilization: 41.7, resets_at: five }, seven_day: { utilization: 12, resets_at: week } });
    expect((await at.step('SH{touch ran}SH')).code).toBe(0);
    expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
    expect(knownOf(at.store)).toMatchObject([{ name: 'five_hour', used: 41, resetsAt: five }, { name: 'weekly', used: 12, resetsAt: week }]);
  });

  test('asked a moment ago: not again, also not for another run; after 5 minutes it is', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 10, resets_at: inHours(2) } });
    await at.step('x');
    await at.step('x');
    expect(at.asked()).toHaveLength(1);
    const readAt = (minutes: number) => at.store.transaction(db => db.run('UPDATE plan_limit SET read_at = ?', [new Date(Date.now() - minutes * 60_000).toISOString()]));
    readAt(4);
    await at.step('x');
    expect(at.asked()).toHaveLength(1);
    readAt(6);
    await at.step('x');
    expect(at.asked()).toHaveLength(2);
  });

  test('a limit that has reset since it was read a moment ago is asked for again', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 10, resets_at: inHours(2) } });
    await at.step('x');
    at.store.transaction(db => db.run('UPDATE plan_limit SET resets_at = ?', [new Date(Date.now() - 1_000).toISOString()]));
    await at.step('x');
    expect(at.asked()).toHaveLength(2);
  });
});

test('after wozka resume --usage the next run asks at once: with room again it works, and still used up it ends before a model is used', async () => {
  const at = await stepAt();
  const until = inHours(50);
  at.plan({ seven_day: { utilization: 100, resets_at: until } });
  await at.step('SH{touch first}SH');
  expect(at.recorded().waitsUntil).toBe(until);
  endRun(at.store, at.run, 'interrupted', 'usage-limit');

  forgetPlan(at.store);
  const second = at.begin();
  await at.step('SH{touch second}SH', { ofRun: second });
  expect(at.asked()).toHaveLength(2);
  expect(at.starts()).toEqual([]);
  expect(holdOf(at.store, DEFAULT_BUDGET)).toEqual({ for: 'weekly', until });
  endRun(at.store, second, 'interrupted', 'usage-limit');

  // More was bought.
  forgetPlan(at.store);
  at.plan({ seven_day: { utilization: 5, resets_at: until } });
  const third = at.begin();
  expect((await at.step('SH{touch third}SH', { ofRun: third })).code).toBe(0);
  expect(at.asked()).toHaveLength(3);
  expect(['first', 'second', 'third'].map(name => existsSync(join(at.folder(), name)))).toEqual([false, false, true]);
});

describe('without figures the factory goes on', () => {
  test.each([
    ['none, as with an API key', { rate_limits: null }],
    ['another form', { usage: [{ kind: 'session', percent: 99 }] }],
    ['a list', []],
    ['nothing', null],
  ])('%s: the step runs, and nothing is recorded', async (_, answer) => {
    const at = await stepAt();
    at.answer(answer);
    expect((await at.step('SH{touch ran}SH')).code).toBe(0);
    expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
    expect(knownOf(at.store)).toEqual([]);
  });

  test('without a figure for five hours: the step runs, and only the weekly one is recorded', async () => {
    const at = await stepAt();
    at.plan({ seven_day: { utilization: 30, resets_at: inHours(50) } });
    expect((await at.step('x')).code).toBe(0);
    expect(knownOf(at.store).map(({ name }) => name)).toEqual(['weekly']);
  });

  test('no answer: it gives up after its time limit, which is 15 seconds for a step', async () => {
    const at = await stepAt();
    at.answer('silent');
    // The sandbox is stopped between two steps. The stand-in starts it for the call.
    const asked = performance.now();
    expect(await askPlanUse({ driver: at.driver, env: {}, timeLimitMs: 1_000 }, at.name())).toBeUndefined();
    expect(performance.now() - asked).toBeLessThan(5_000);
    await at.driver.stop(at.name());
    const began = performance.now();
    expect((await at.step('SH{touch ran}SH')).code).toBe(0);
    expect(performance.now() - began).toBeGreaterThan(15_000);
    expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
  });
});

describe('asking for the figures gives the sandbox nothing new', () => {
  test('no connector, no credential and no variable but those of a step, outside the worktree', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 10, resets_at: inHours(2) } });
    await at.step('x', { env: { GH_TOKEN: 'made-up', ANTHROPIC_API_KEY: 'made-up', SOMETHING: 'made-up' } });
    const [{ env, cwd, args }] = at.asked() as [ReturnType<typeof at.asked>[0]];
    expect(JSON.stringify(env)).not.toContain('made-up');
    expect(env).toMatchObject({ ENABLE_CLAUDEAI_MCP_SERVERS: 'false', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1' });
    expect(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBeUndefined();
    expect(args).toContain('--strict-mcp-config');
    expect(cwd.startsWith(at.folder())).toBe(false);
    // The step itself still has the variable.
    expect(at.starts().at(-1)!.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
  });

  test('escape: a hook of the repo does not run for it. Control: started in the worktree, it runs', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 10, resets_at: inHours(2) } });
    const mark = join(at.folder(), 'hook-ran');
    mkdirSync(join(at.folder(), '.claude'));
    writeFileSync(join(at.folder(), '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo x >> '${mark}'` }] }] } }));
    expect(await askPlanUse({ driver: at.driver, env: {} }, at.name())).toBeDefined();
    expect(existsSync(mark)).toBe(false);
    await at.driver.stop(at.name());
    await at.step('x');
    expect(readFileSync(mark, 'utf8')).toBe('x\n');
  });

  test('an earlier answer that Claude Code kept in its own configuration is not there', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 10, resets_at: inHours(2) } });
    writeFileSync(join(at.sbx.homeOf(at.name()), '.claude.json'), JSON.stringify({ oauthAccount: { made: 'up' }, cachedUsageUtilization: { utilization: {} } }));
    await askPlanUse({ driver: at.driver, env: {} }, at.name());
    const config = at.asked()[0]!.env.CLAUDE_CONFIG_DIR!;
    expect(JSON.parse(readFileSync(join(config, '.claude.json'), 'utf8'))).toEqual({ oauthAccount: { made: 'up' } });
    await at.driver.stop(at.name());
  });
});
