// `wozka resume --usage`: spec usage-budget, "The developer can make the factory look again". On the state store and the
// admission. That a run reads the figures before it uses a model is in the tests of the agent step. All figures are made up.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, runCli } from '../src/cli.ts';
import { DEFAULT_BUDGET, DEFAULT_LIMITS, type Budget } from '../src/config/machine.ts';
import { layoutOf } from '../src/layout.ts';
import { admitRun } from '../src/state/admission.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { holdOf, isReadWithin, knownOf, limitReached, recordPlan, runsToday } from '../src/state/plan.ts';
import { endRun, runOf, setWait } from '../src/state/runs.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { exampleManifest, tempDir } from './helpers.ts';

const REPO = 'github.com/acme/webshop';
const inHours = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();

const open: Store[] = [];
afterEach(() => open.splice(0).forEach(store => store.close()));

function factory({ state = true, config }: { state?: boolean; config?: string } = {}) {
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.releases, { recursive: true });
  if (config !== undefined) writeFileSync(layout.config, config, { mode: 0o600 });
  const store = state ? openStore(layout) : undefined;
  if (store !== undefined) open.push(store);
  const resume = async (...args: string[]) => {
    const [out, err]: [string[], string[]] = [[], []];
    const code = await runCli(['resume', ...args], { manifest: exampleManifest(), env: { WOZKA_HOME: layout.home }, out: line => out.push(line), err: line => err.push(line) }, COMMANDS);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  /** A ticket with an event that waits. Returns the event's id. */
  const asked = (key: string): number => {
    const ticket = { tracker: REPO, key };
    recordTicket(store!, ticket);
    recordEvent(store!, { tracker: REPO, key: `trigger-${key}`, ticket, thread: key, kind: 'triggered', actor: 1, happenedAt: '2026-01-05T08:00:00Z', via: 'label' });
    return eventsOf(store!, ticket)[0]!.id;
  };
  const admit = (event: number, { budget = {}, continues }: { budget?: Partial<Budget>; continues?: number } = {}) =>
    admitRun(store!, event, DEFAULT_LIMITS, { workflow: 'bugfix', parallel: 5, budget: { ...DEFAULT_BUDGET, ...budget }, continues });
  /** A run that met a limit and waits until then. */
  const met = (key: string, until: string) => {
    const event = asked(key);
    const admitted = admit(event);
    if (!admitted.admitted) throw new Error(`Not admitted: ${admitted.why}`);
    setWait(store!, admitted.run, until);
    endRun(store!, admitted.run, 'interrupted', 'usage-limit');
    return { event, run: admitted.run };
  };
  return { layout, store: store!, resume, asked, admit, met };
}

describe('the developer makes the factory look again', () => {
  test('more was bought: the figures are forgotten, the waits end, and runs are admitted, which read the figures first', async () => {
    const at = factory({ config: `projects:\n  - repo: ${REPO}\nbudget: { weekly: 70 }\n` });
    const friday = inHours(70);
    const waits = [at.met('12', friday), at.met('13', friday)];
    limitReached(at.store, 'weekly', friday);
    const fresh = at.asked('14');
    // Control: without the command, nothing starts.
    expect(at.admit(fresh)).toMatchObject({ admitted: false, why: 'held', hold: { for: 'weekly', until: friday } });
    expect(at.admit(waits[0]!.event, { continues: waits[0]!.run })).toMatchObject({ admitted: false, why: 'held' });
    const config = readFileSync(at.layout.config, 'utf8');
    expect(await at.resume('--usage')).toEqual({ code: 0, out: 'The factory forgot how much of the Claude plan is used. 2 runs no longer wait for a limit. The next run reads the figures anew.', err: '' });
    expect(knownOf(at.store)).toEqual([]);
    // What was read a moment ago does not count any more, so the next step asks.
    expect(isReadWithin(at.store, 300_000)).toBe(false);
    expect(readFileSync(at.layout.config, 'utf8')).toBe(config);
    expect(runsToday(at.store)).toBe(2);
    expect(at.admit(fresh)).toMatchObject({ admitted: true });
    expect(at.admit(waits[0]!.event, { continues: waits[0]!.run })).toMatchObject({ admitted: true });
  });

  test('still used up: the next run finds that, and runs are held again', async () => {
    const at = factory();
    const friday = inHours(70);
    recordPlan(at.store, { weekly: { used: 100, resetsAt: friday } });
    expect((await at.resume('--usage')).out).toContain('No run waited for a limit.');
    const first = at.admit(at.asked('12'));
    expect(first).toMatchObject({ admitted: true });
    // What the first step of that run reads.
    recordPlan(at.store, { weekly: { used: 100, resetsAt: friday } });
    expect(holdOf(at.store, DEFAULT_BUDGET)).toEqual({ for: 'weekly', until: friday });
    expect(at.admit(at.asked('13'))).toMatchObject({ admitted: false, why: 'held' });
  });

  test('one run that waited for a limit of its own, with no figure known', async () => {
    const at = factory();
    const { run } = at.met('12', inHours(1));
    expect((await at.resume('--usage')).out).toBe('No figure of the Claude plan was known. 1 run no longer waits for a limit. The next run reads the figures anew.');
    expect(Date.parse(runOf(at.store, run)!.waitsUntil!)).toBeLessThanOrEqual(Date.now());
  });

  test('the cap on runs still holds, and it says so', async () => {
    const at = factory({ config: `projects:\n  - repo: ${REPO}\nbudget: { runs: 1 }\n` });
    expect(at.admit(at.asked('12'))).toMatchObject({ admitted: true });
    recordPlan(at.store, { five_hour: { used: 90, resetsAt: inHours(2) } });
    const { code, out } = await at.resume('--usage');
    expect(code).toBe(0);
    expect(out).toContain('The cap on runs in 24 hours still holds every run, and this does not end that.');
    expect(at.admit(at.asked('13'), { budget: { runs: 1 } })).toMatchObject({ admitted: false, why: 'held', hold: { for: 'runs' } });
  });

  test('nothing known: said with code 0, and without a state none is made', async () => {
    const nothing = { code: 0, out: 'No figure of the Claude plan was known and no run waited for a limit, so nothing was changed.', err: '' };
    expect(await factory().resume('--usage')).toEqual(nothing);
    const empty = factory({ state: false });
    expect(await empty.resume('--usage')).toEqual(nothing);
    expect(existsSync(empty.layout.state)).toBe(false);
  });

  test('neither or both of ticket and --usage: refused with code 2, and nothing changes', async () => {
    const at = factory();
    const until = inHours(2);
    const { run } = at.met('12', until);
    recordPlan(at.store, { five_hour: { used: 90, resetsAt: until } });
    for (const args of [[], ['12', '--usage'], ['--usage', '12'], ['--usage', '12', '13']]) {
      const { code, out, err } = await at.resume(...args);
      expect({ code, out }).toEqual({ code: 2, out: '' });
      expect(err).toMatch(args.length === 0 ? /<ticket>, or --usage/ : args.length === 2 ? /not both/ : /Unexpected argument/);
    }
    expect(knownOf(at.store)).toMatchObject([{ name: 'five_hour', used: 90, resetsAt: until }]);
    expect(runOf(at.store, run)!.waitsUntil).toBe(until);
  });
});
