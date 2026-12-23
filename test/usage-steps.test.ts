// Agent steps that meet a limit of the Claude plan or the budget (spec agent-step and usage-budget), with the stand-ins for
// sbx and Claude Code. A file beside test/agent-step.test.ts, so that neither takes too long. What the stand-in says at a
// limit follows the types of Claude Code: it was not seen at a real one. All figures are made up.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runAgentStep } from '../src/sandbox/agent-step.ts';
import { Talk } from '../src/sandbox/claude-talk.ts';
import { openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { DEFAULT_BUDGET } from '../src/config/machine.ts';
import { holdOf, knownOf } from '../src/state/plan.ts';
import { endRun, runOf } from '../src/state/runs.ts';
import { usageByRun, usageOf } from '../src/state/usage.ts';
import { inHours, type StepAt, stepAt } from './plan-at.ts';
import { isIdle, isResult, prompt, TALK } from './step.ts';
import { REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
/** A whole second, as Claude Code gives it. */
const reset = (hours: number) => new Date(seconds(inHours(hours)) * 1000).toISOString();
const event = (info: object) => `SAY{${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, session_id: 's', uuid: 'u' })}}SAY`;
const rejected = (type: string, resetsAt: string) => `${event({ status: 'rejected', rateLimitType: type, resetsAt: seconds(resetsAt) })} ERROR{rate_limit}ERROR`;
const running = async (at: StepAt) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
const minutesAhead = (iso: string | null) => (Date.parse(iso!) - Date.now()) / 60_000;

describe('a step that met a limit is not reported to Archon', () => {
  test('the five-hour limit: Archon gets no word of it, the sandbox is stopped, the tokens are recorded, and all runs are held', async () => {
    const at = await stepAt();
    const until = reset(3);
    const { messages, stdout, code } = await at.step(`${rejected('five_hour', until)} SH{echo work}SH`);
    expect(code).not.toBe(0);
    expect(messages.map(({ type }) => type)).toEqual(['control_response', 'system']);
    expect(stdout).not.toContain('rate_limit');
    expect(await running(at)).toEqual([]);
    expect(at.recorded().waitsUntil).toBe(until);
    expect(holdOf(at.store, DEFAULT_BUDGET)).toEqual({ for: 'five_hour', until });
    expect(usageByRun(at.store, TICKET).get(at.run)).toEqual([{ model: 'example', input: 3, output: 5, cacheRead: 7, cacheWrite: 11 }]);
  });

  test('tried again by Archon: it says nothing and stops before it opens the sandbox, when the run is ended or after a while', async () => {
    const at = await stepAt();
    await at.step(rejected('five_hour', reset(3)));
    const starts = at.starts().length;
    const again = async (stop: AbortSignal, endMs: number) => {
      const said: string[] = [];
      const code = await runAgentStep({
        layout: at.layout, store: at.store, driver: at.driver, args: TALK, env: {}, cwd: at.folder(), stop, endMs,
        input: Readable.from([`${JSON.stringify(prompt('SH{touch again}SH'))}\n`]), output: async data => void said.push(String(data)), error: text => void said.push(String(text)),
      });
      return [code, said];
    };
    expect(await again(AbortSignal.timeout(300), 30_000)).toEqual([143, []]);
    expect(await again(new AbortController().signal, 300)).toEqual([1, []]);
    expect(at.starts()).toHaveLength(starts);
    expect(existsSync(join(at.folder(), 'again'))).toBe(false);
    expect(await running(at)).toEqual([]);
  });

  test('that also changed the .git file: the check wins, the step fails, and the limit holds the other runs all the same', async () => {
    const at = await stepAt();
    const { code, stderr } = await at.step(`${rejected('five_hour', reset(3))} SH{echo 'gitdir: /planted' > .git}SH`);
    expect(code).toBe(1);
    expect(stderr).toContain('used root to change');
    expect(at.recorded().waitsUntil).toBeNull();
    expect(holdOf(at.store, DEFAULT_BUDGET)?.for).toBe('five_hour');
  });

  test('another failure, as of the sign-in: Archon gets it, and nothing waits', async () => {
    const at = await stepAt();
    const { messages } = await at.step('ERROR{authentication_failed}ERROR');
    expect(messages.find(({ type }) => type === 'assistant')).toMatchObject({ error: 'authentication_failed' });
    expect(messages.find(isResult)).toMatchObject({ is_error: true });
    expect(messages.some(isIdle)).toBe(true);
    expect(at.recorded().waitsUntil).toBeNull();
  });
});

describe('the budget at the start of a step', () => {
  test('over the share at the first step: no model is used, and the run waits. A later step of a run at work goes on', async () => {
    const at = await stepAt();
    const until = inHours(2);
    at.plan({ five_hour: { utilization: 85, resets_at: until } });
    const { messages } = await at.step('SH{touch ran}SH');
    expect(messages).toEqual([]);
    expect(at.starts()).toEqual([]);
    expect(at.recorded().waitsUntil).toBe(until);
    expect(usageOf(at.store, TICKET)).toEqual([]);
    endRun(at.store, at.run, 'interrupted', 'usage-limit');

    // A run whose first step was before the share was reached.
    const run = at.begin();
    at.store.transaction(db => db.run('DELETE FROM plan_limit'));
    at.plan({ five_hour: { utilization: 20, resets_at: until } });
    expect((await at.step('x', { ofRun: run })).code).toBe(0);
    at.store.transaction(db => db.run('DELETE FROM plan_limit'));
    at.plan({ five_hour: { utilization: 85, resets_at: until } });
    expect((await at.step('SH{touch ran}SH', { ofRun: run })).code).toBe(0);
    expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
    expect(runOf(at.store, run)!.waitsUntil).toBeNull();

    // Used up between two steps.
    at.store.transaction(db => db.run('UPDATE plan_limit SET read_at = ?', [inHours(-1)]));
    at.plan({ five_hour: { utilization: 100, resets_at: until } });
    const starts = at.starts().length;
    await at.step('SH{touch third}SH', { ofRun: run });
    expect(at.starts()).toHaveLength(starts);
    expect(runOf(at.store, run)!.waitsUntil).toBe(until);
  });

  test('the share is read at each step: raised in the file, the first step runs', async () => {
    const at = await stepAt();
    at.plan({ weekly: { utilization: 0, resets_at: null }, seven_day: { utilization: 85, resets_at: inHours(50) } });
    writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\nbudget: { weekly: 95 }\n`, { mode: 0o600 });
    expect((await at.step('SH{touch ran}SH')).code).toBe(0);
    expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
  });

  test('a mistake that came into the file: the defaults count, and it is said', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 50, resets_at: inHours(2) } });
    writeFileSync(at.layout.config, 'budget: { five_hour: 0 }\n', { mode: 0o600 });
    const { code, stderr } = await at.step('x');
    expect([code, stderr]).toEqual([0, expect.stringContaining('its defaults count for this step')]);
  });

  test('a triage is a run too', async () => {
    const at = await stepAt();
    endRun(at.store, at.run, 'succeeded');
    const run = at.begin(TICKET, 'triage');
    const { folder } = await openTriage(at.options, TICKET, { repo: REPO });
    const until = reset(3);
    await at.step(rejected('five_hour', until), { cwd: folder, ofRun: run });
    expect(runOf(at.store, run)!.waitsUntil).toBe(until);
  });
});

describe('what else ends a step at a limit', () => {
  test('paid extra usage: the step ends while the agent works, and all runs are held', async () => {
    const at = await stepAt();
    const until = reset(3);
    const began = performance.now();
    const { messages } = await at.step(`${event({ status: 'allowed', rateLimitType: 'five_hour', resetsAt: seconds(until), isUsingOverage: true })} SH{sleep 40; touch finished}SH`);
    expect(performance.now() - began).toBeLessThan(30_000);
    expect(messages.map(({ type }) => type)).toEqual(['control_response', 'system']);
    expect(existsSync(join(at.folder(), 'finished'))).toBe(false);
    expect(at.recorded().waitsUntil).toBe(until);
    expect(knownOf(at.store)).toMatchObject([{ name: 'five_hour', used: 100 }]);
  });

  test('a limit for one model: only that run waits, until its reset, and for at most 7 days', async () => {
    const at = await stepAt();
    const until = reset(60);
    await at.step(rejected('seven_day_opus', until));
    expect(at.recorded().waitsUntil).toBe(until);
    expect(holdOf(at.store, DEFAULT_BUDGET)).toBeUndefined();
    endRun(at.store, at.run, 'interrupted', 'usage-limit');
    const run = at.begin();
    await at.step(rejected('seven_day_opus', reset(24 * 365)), { ofRun: run });
    expect(minutesAhead(runOf(at.store, run)!.waitsUntil) / 60 / 24).toBeWithin(6.9, 7.01);
  });

  test('throttled, with no limit of the plan: only that run waits, for 15 minutes', async () => {
    const at = await stepAt();
    await at.step('ERROR{rate_limit}ERROR');
    expect(minutesAhead(at.recorded().waitsUntil)).toBeWithin(14, 15.01);
    expect(holdOf(at.store, DEFAULT_BUDGET)).toBeUndefined();
  });
});

describe('what Archon gets of a limit', () => {
  const say = (talk: Talk, ...messages: object[]) => messages.flatMap(message => talk.fromSandbox(JSON.stringify(message))?.split('\n').map(line => JSON.parse(line)) ?? []);
  const refusal = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1 } };
  const [warning, limited, work, failed, done] = [
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning' } }, { type: 'assistant', error: 'rate_limit' }, { type: 'assistant' }, { type: 'result', is_error: true }, { type: 'result', is_error: false },
  ];

  test('all of it, later, when the work goes on after all', () => {
    const talk = new Talk(true);
    expect(say(talk, refusal, limited)).toEqual([]);
    expect(say(talk, work, done)).toEqual([refusal, limited, work, done]);
    expect(talk.limit).toBeUndefined();
    // The refusal is over: a failure of another kind is one.
    expect(say(talk, failed)).toEqual([failed]);
  });

  test('a subagent that still talks does not hide the limit of the agent, and its own limit does not end the step', () => {
    const [its, itsLimit] = [{ type: 'assistant', parent_tool_use_id: 'toolu_1' }, { type: 'assistant', error: 'rate_limit', parent_tool_use_id: 'toolu_1' }];
    const met = new Talk(true);
    expect(say(met, refusal, limited, its)).toEqual([its]);
    expect(say(met, failed)).toEqual([]);
    expect(met.limit?.type).toBe('five_hour');
    // Another failure of the agent is one, and Archon gets it with what was kept.
    const other = new Talk(true);
    expect(say(other, itsLimit)).toEqual([]);
    expect(say(other, failed)).toEqual([itsLimit, failed]);
    expect(other.limit).toBeUndefined();
  });

  test('a warning as it is, and nothing after the end at a limit', () => {
    const talk = new Talk(true);
    expect(say(talk, warning, work)).toEqual([warning, work]);
    expect(say(talk, refusal, limited, failed, work, done)).toEqual([]);
    expect(talk.limit).toEqual({ type: 'five_hour', resetsAt: '1970-01-01T00:00:01.000Z' });
  });

  test('everything, for a step that belongs to no run', () => {
    const talk = new Talk();
    const overage = { type: 'rate_limit_event', rate_limit_info: { isUsingOverage: true } };
    expect(say(talk, refusal, limited, failed, overage)).toEqual([refusal, limited, failed, overage]);
    expect(talk.limit).toBeUndefined();
  });

  test.each([[{ rate_limit_info: null }], [{ rate_limit_info: 'x' }], [{ rate_limit_info: { status: 'rejected', rateLimitType: 7, resetsAt: 'soon' } }], [{ rate_limit_info: { status: 'rejected', resetsAt: 1e300 } }]])('odd: %j', odd => {
    const talk = new Talk(true);
    say(talk, { type: 'rate_limit_event', ...odd }, limited, failed);
    expect(talk.limit).toEqual({ type: undefined, resetsAt: undefined });
  });
});

describe('tokens are recorded per run', () => {
  test('two runs of a ticket can be told apart, and the ticket has their sum', async () => {
    const at = await stepAt();
    await at.step('TOKENS{{"example": {"inputTokens": 1}}}TOKENS');
    endRun(at.store, at.run, 'succeeded');
    const second = at.begin();
    await at.step('TOKENS{{"example": {"inputTokens": 20}}}TOKENS', { ofRun: second });
    expect([...usageByRun(at.store, TICKET)].map(([run, usage]) => [run, usage.map(({ input }) => input)])).toEqual([[at.run, [1]], [second, [20]]]);
    expect(usageOf(at.store, TICKET)).toMatchObject([{ model: 'example', input: 21 }]);
  });

  test('without a run: the step is not asked about the plan, a limit is passed on, and the tokens count for the ticket', async () => {
    const at = await stepAt();
    at.plan({ five_hour: { utilization: 100, resets_at: inHours(2) } });
    endRun(at.store, at.run, 'succeeded');
    const started = at.launch();
    started.send(prompt(rejected('five_hour', reset(3))));
    await started.until(isIdle);
    started.child.stdin.end();
    const { messages, code } = await started.done;
    expect(code).toBe(0);
    expect(messages.map(({ type }) => type)).toContain('rate_limit_event');
    expect(at.asked()).toEqual([]);
    expect(usageOf(at.store, TICKET)).toHaveLength(1);
    expect(usageByRun(at.store, TICKET).size).toBe(0);
  });
});
