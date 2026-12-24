// Which events start which runs (spec ticket-dispatch), with the poller, the engine on the stand-ins and triage, as
// `wozka watch` runs them after each pass. The work on a routed ticket, a developer's spec and a spec from the terminal are
// in test/dispatch-work.test.ts. People: ana is the developer, bob can not start work.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '../src/config/machine.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { count, resume } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { latestRun, runOf } from '../src/state/runs.ts';
import { recordPath } from '../src/poller/thread.ts';
import { admitRun } from '../src/state/admission.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { TOKEN } from './stand-in-github.ts';
import { REPO } from './ticket-factory.ts';
import { until } from './triage-at.ts';
import { pullAt } from './pull-at.ts';
import { dispatchAt } from './dispatch-at.ts';

setDefaultTimeout(120_000);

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

describe('a pull request ticket', () => {
  test('a pull request with red CI: pr-fix starts for the trigger, without a triage', async () => {
    const at = await pullAt();
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    await at.pass();
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect(latestRun(at.store, ref)?.event).toBe(eventsOf(at.store, ref).find(({ kind }) => kind === 'triggered')!.id);
    expect(at.sources).toEqual([]);
  });

  test('a pull request whose CI runs: nothing starts, and the trigger stays new', async () => {
    const at = await pullAt();
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', status: 'queued' });
    at.trigger(number);
    await at.pass();
    expect(at.workflows(ref)).toEqual([]);
    expect(at.events(ref, 'triggered')).toEqual(['new']);
  });

  test('a pull request closed in review: no run starts, and the ticket ends', async () => {
    const at = await pullAt();
    const { number, ref } = await at.pull();
    at.trigger(number);
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'review');
    at.gitHub.act.comment(number, 'Also this', 'ana');
    at.gitHub.act.close(number, 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['pr-check']);
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
  });

  test('a failed fix of red CI: the pull request gets the comment once, and a comment from the developer starts pr-fix again', async () => {
    const at = await pullAt();
    at.copying('pr-fix', 'exit 1');
    const { number, ref, sha } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'build');
    await at.pass();
    await at.pass();
    expect(at.commentsOn(number)).toEqual([WORK_FAILED_COMMENT]);
    at.gitHub.act.comment(number, 'Again', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['pr-fix', 'pr-fix']);
  });

  test('a check that reaches its time limit: its pull request gets the comment once, and no verdict is posted', async () => {
    const at = await pullAt({ timeLimitMs: 1_500 });
    at.copying('pr-check', 'sleep 30');
    const { number, ref } = await at.pull();
    at.trigger(number);
    await at.pass();
    moveTicket(at.store, ref, 'spec', 'build');
    await at.pass();
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ state: 'interrupted', reason: 'time-limit' });
    expect(at.commentsOn(number)).toEqual([WORK_FAILED_COMMENT]);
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
    const left = admitRun(at.store, eventsOf(at.store, first.ref)[0]!.id, DEFAULT_LIMITS, { workflow: 'triage', parallel: 1, budget: DEFAULT_BUDGET });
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
