// Which events start which runs (spec ticket-dispatch), with the poller, the engine on the stand-ins and triage, as
// `wozka watch` runs them after each pass. People: ana is the developer, bob can not start work.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { count, resume } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { latestRun, runOf } from '../src/state/runs.ts';
import { recordPath } from '../src/poller/thread.ts';
import { admitRun } from '../src/state/admission.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { TOKEN } from './stand-in-github.ts';
import { REPO } from './ticket-factory.ts';
import { triageAt, until } from './triage-at.ts';

setDefaultTimeout(120_000);

/** A dispatcher as `wozka watch` makes it, with an engine that leaves the signal to its owner. */
async function dispatchAt(config = '', more: Parameters<typeof triageAt>[1] = {}) {
  const at = await triageAt(config, { raiseAgain: false, ...more });
  const out: string[] = [];
  const err: string[] = [];
  const dispatcherOf = (options = at.options, stopRuns = () => at.engine.stop(), cleanUp = () => at.engine.cleanUp()) =>
    new Dispatcher({ ...options, out: line => out.push(line), err: line => err.push(line), stopRuns, cleanUp });
  const dispatcher = dispatcherOf();
  /** A pass of the poller, then of the dispatcher, without waiting for its runs. */
  const start = async (by = dispatcher) => {
    await at.pass();
    await by.pass();
  };
  /** The same, and waits until what it started has ended. */
  const pass = async (by = dispatcher) => {
    await start(by);
    await by.settled();
  };
  /** The agent says which issue it triages, waits for `go`, and then asks or answers. */
  const holding = (answer = `printf q > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`) =>
    at.agent(`n=$(sed -n 's/.*"number": \\([0-9]*\\).*/\\1/p' ../input/triage.json | head -1); touch "${at.mark('started')}-$n"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; ${answer}`);
  const started = (number: number) => existsSync(`${at.mark('started')}-${number}`);
  const workflows = (ref: Ref) =>
    at.store.transaction(db => db.query('SELECT workflow, state FROM run WHERE ticket_id = (SELECT id FROM ticket WHERE tracker = ? AND key = ?) ORDER BY id').all(ref.tracker, ref.key) as { workflow: string; state: string }[]);
  return { ...at, poll: at.pass, out, err, dispatcher, dispatcherOf, start, pass, holding, started, workflows };
}

describe('which events start runs', () => {
  test('a trigger starts triage; the routed workflow starts at the next pass, for the same event, in a worktree', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.out).toEqual([`${REPO} #${number}: triage started (run 1)`, `${REPO} #${number}: triage ended: bugfix chosen, by triage`]);
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'triage', state: 'succeeded' }, { workflow: 'bugfix', state: 'succeeded' }]);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', continues: 1, event: eventsOf(at.store, ref)[0]!.id });
    expect(findWorktree(at.store, ref)?.branch).toBe(`wozka/${number}-cart-total-wrong`);
    expect(at.out.slice(2)).toEqual([`${REPO} #${number}: bugfix started (run 2)`, `${REPO} #${number}: bugfix ended: succeeded`]);
    // And only once.
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(2);
  });

  test('a close of the issue of a ticket in questions: the ticket ends, its triage sandbox goes, and nothing starts', async () => {
    const at = await dispatchAt();
    at.ask('1. Which page?');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(findSandbox(at.store, ref, 'triage')).toBeDefined();
    at.gitHub.act.close(number, 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
    expect(findSandbox(at.store, ref, 'triage')).toBeUndefined();
    expect(at.workflows(ref)).toHaveLength(1);
    expect(eventsOf(at.store, ref).map(({ state }) => state)).not.toContain('new');
  });

  test('a review before any pull request exists: nothing starts, and the event stays new', async () => {
    const at = await dispatchAt();
    at.ask('1. Which page?');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(findTicket(at.store, ref)?.stage).toBe('questions');
    recordEvent(at.store, { tracker: REPO, key: 'review-1', ticket: ref, thread: ref.key, kind: 'review', actor: at.gitHub.people.get('ana')!.id, happenedAt: at.gitHub.now(), via: 'review' });
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(1);
    expect(eventsOf(at.store, ref).find(({ key }) => key === 'review-1')?.state).toBe('new');
  });

  test('a comment after routing: no triage, and the event stays new for the review loop', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    at.gitHub.act.comment(number, 'Also the checkout', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
    expect(eventsOf(at.store, ref).at(-1)).toMatchObject({ kind: 'comment', state: 'new' });
  });

  test('a routed run that finds the machine full starts at a later pass, with no second comment', async () => {
    const at = await dispatchAt('parallel: 1\n');
    at.answerWith('bugfix');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    // A run of another ticket, in another process, holds the one place.
    at.step('build', `touch "${at.mark('busy')}"; sleep 60`);
    const busy = at.drive('start', { event: at.event() });
    await until(() => existsSync(at.mark('busy')));
    // Only the dispatcher's pass: the poller knows no issue of that ticket on the stand-in.
    const dispatch = async () => {
      await at.dispatcher.pass();
      await at.dispatcher.settled();
    };
    await dispatch();
    expect(at.workflows(ref)).toHaveLength(1);
    busy.kill('SIGINT');
    await busy.exited;
    await dispatch();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
    expect(at.comments(number)).toHaveLength(1);
  });
});

describe('tickets that are pull requests wait', () => {
  test('a pull request that the developer labels: no run, and said once', async () => {
    const at = await dispatchAt();
    await at.gitHub.git.text(['update-ref', 'refs/heads/deps', 'refs/heads/main']);
    const pull = at.gitHub.act.pull({ head: 'deps', by: 'dependabot[bot]' });
    at.gitHub.act.label(pull.number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    const ref = { tracker: REPO, key: String(pull.number) };
    expect(at.workflows(ref)).toEqual([]);
    expect(eventsOf(at.store, ref).map(({ state }) => state)).toEqual(['new']);
    expect(at.err.filter(line => line.includes('pull request'))).toEqual([`${REPO} #${pull.number}: a pull request. The factory does not work on pull requests yet, so its events wait.`]);
  });
});

describe('a ticket whose records cannot be read', () => {
  test('is skipped and said once, without its text; the other tickets start', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const [first, second] = [at.issue('One'), at.issue('Two')];
    for (const { number } of [first, second]) at.gitHub.act.label(number, 'wozka', 'ana');
    await at.poll();
    writeFileSync(recordPath(at.options, first.ref), '{"title": "Secret plan", ');
    const dispatch = async () => {
      await at.dispatcher.pass();
      await at.dispatcher.settled();
    };
    await dispatch();
    expect(at.workflows(second.ref).map(({ workflow }) => workflow)).toEqual(['triage']);
    expect(at.workflows(first.ref)).toEqual([]);
    const skipped = at.err.filter(line => line.startsWith(`${REPO} #${first.number}:`));
    expect(skipped).toEqual([`${REPO} #${first.number}: skipped. ${recordPath(at.options, first.ref)} is no record the factory wrote. Nothing starts for it until that changes.`]);
    await dispatch();
    expect(at.err.filter(line => line.startsWith(`${REPO} #${first.number}:`))).toHaveLength(1);
    expect(at.err.join('\n')).not.toContain('Secret');
  });
});

describe('order and fairness', () => {
  test('parallel 2 and three tickets: the two oldest start, and the third after one of them ended', async () => {
    const at = await dispatchAt('parallel: 2\n');
    at.holding();
    const issues = [at.issue('One'), at.issue('Two'), at.issue('Three')];
    for (const { number } of issues) at.gitHub.act.label(number, 'wozka', 'ana');
    await at.start();
    await until(() => at.started(issues[0]!.number) && at.started(issues[1]!.number));
    expect(at.started(issues[2]!.number)).toBe(false);
    await at.dispatcher.pass();
    expect(at.dispatcher.size).toBe(2);
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    await at.pass();
    expect(at.started(issues[2]!.number)).toBe(true);
    expect(issues.map(({ ref }) => findTicket(at.store, ref)?.stage)).toEqual(['questions', 'questions', 'questions']);
  });

  test('a paused ticket: its events stay new, and start once wozka resume ended the pause', async () => {
    const at = await dispatchAt();
    at.ask('1. Which page?');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    at.gitHub.act.comment(number, 'The cart', 'ana');
    const limits = { ...DEFAULT_LIMITS, runs: { hour: 1, day: 10 } };
    expect(() => count(at.store, ref, 'run', limits)).toThrow();
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(1);
    expect(eventsOf(at.store, ref).at(-1)?.state).toBe('new');
    resume(at.store, ref);
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(2);
  });
});

describe('refusals before the admission are said and tried again', () => {
  test('a token that is refused: said once, with what to do, and the triage starts at a pass after it works', async () => {
    let token = `${TOKEN}-expired`;
    const at = await dispatchAt('', { tokens: async () => token });
    at.answerWith('bugfix');
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    expect(at.workflows(ref)).toEqual([]);
    expect(at.err.filter(line => line.startsWith(`${REPO} #${number}: nothing was started.`))).toHaveLength(1);
    token = TOKEN;
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'triage', state: 'succeeded' }]);
  });
});

describe('what a killed process and old events leave', () => {
  test('a run left behind by a killed process: ended as left behind at the next pass, so it holds no place, and continued', async () => {
    const at = await dispatchAt('parallel: 1\n');
    at.answerWith('bugfix');
    const first = at.issue();
    at.gitHub.act.label(first.number, 'wozka', 'ana');
    await at.poll();
    // Its triage was admitted, and then the watcher was killed: recorded as running, and no process holds it.
    const left = admitRun(at.store, eventsOf(at.store, first.ref)[0]!.id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 1 });
    if (!left.admitted) throw new Error('not admitted');
    const second = at.issue();
    at.gitHub.act.label(second.number, 'wozka', 'ana');
    await at.pass();
    expect(runOf(at.store, left.run)).toMatchObject({ state: 'interrupted', reason: 'left-behind' });
    expect(latestRun(at.store, first.ref)).toMatchObject({ workflow: 'triage', continues: left.run, routedTo: 'bugfix' });
    await at.pass();
    await at.pass();
    expect(at.workflows(second.ref).map(({ workflow }) => workflow)).toContain('triage');
  });

  test('a trigger after more than a thousand events that wait: it is still triaged', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const routed = at.issue();
    at.gitHub.act.label(routed.number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    // Events of a routed ticket wait for later steps, such as the review loop.
    const ana = at.gitHub.people.get('ana')!.id;
    for (let n = 0; n < 1_001; n++) {
      recordEvent(at.store, { tracker: REPO, key: `review-${n + 1}`, ticket: routed.ref, thread: routed.ref.key, kind: 'review', actor: ana, happenedAt: at.gitHub.now(), via: 'review' });
    }
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage']);
  });
});

describe('runs end with the watcher', () => {
  test('stopped during a triage: recorded as stopped, and at the next start the same event is triaged again, once', async () => {
    const at = await dispatchAt();
    at.holding(`printf w > ../answer/why.md; echo '{"workflow":"bugfix","why":"why.md"}' > ../answer/answer.json`);
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.start();
    await until(() => at.started(number));
    await at.dispatcher.stop();
    expect(at.err).toContain(`Ending what runs for ${REPO} #${number} first. A second Ctrl-C ends wozka watch at once; the next start continues the runs.`);
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'triage', state: 'cancelled', reason: 'stopped' });
    expect(at.out.at(-1)).toBe(`${REPO} #${number}: triage ended: cancelled (stopped)`);
    // The next start of the watcher: another engine and dispatcher.
    writeFileSync(at.mark('go'), '');
    const engine = new ArchonEngine({ ...at.engineOptions, raiseAgain: false });
    const next = at.dispatcherOf({ ...at.options, engine }, () => engine.stop(), () => engine.cleanUp());
    await at.pass(next);
    expect(at.workflows(ref)).toEqual([{ workflow: 'triage', state: 'cancelled' }, { workflow: 'triage', state: 'succeeded' }]);
    expect(latestRun(at.store, ref)).toMatchObject({ continues: 1, routedTo: 'bugfix' });
    expect(findTicket(at.store, ref)?.stage).toBe('spec');
  });
});
