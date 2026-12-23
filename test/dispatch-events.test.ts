// Which events start which runs (spec ticket-dispatch), with the poller, the engine on the stand-ins and triage, as
// `wozka watch` runs them after each pass: the dispatcher, up to the work on a routed ticket, a developer's spec and a
// spec from the terminal. People: ana is the developer, bob can not start work.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DEFAULT_BUDGET, DEFAULT_LIMITS } from '../src/config/machine.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { count, resume } from '../src/state/breaker.ts';
import { eventsOf, recordEvent } from '../src/state/events.ts';
import { latestRun, runOf } from '../src/state/runs.ts';
import { recordPath } from '../src/poller/thread.ts';
import { admitRun } from '../src/state/admission.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { closeSpec, commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { NOT_APPROVED_COMMENT } from '../src/triage/notices.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { TOKEN } from './stand-in-github.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { REPO, writeFiles } from './ticket-factory.ts';
import { until } from './triage-at.ts';
import { pullAt } from './pull-at.ts';
import { terminalSpecAt } from './terminal-spec-at.ts';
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

describe('the work on a routed ticket', () => {
  /** Ticket routed to bugfix by triage, and its first run of bugfix ended with the step given. */
  async function worked(step: string) {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = at.issue();
    at.gitHub.act.label(made.number, 'wozka', 'ana');
    await at.pass();
    at.step('bugfix', step);
    await at.pass();
    const at12 = `${REPO} #${made.number}`;
    const failedNotices = () => at.comments(made.number).filter(body => body.startsWith(WORK_FAILED_COMMENT));
    return { ...at, ...made, at12, failedNotices };
  }

  test('every run for work gets the ticket in .wozka/in/ticket.json, with the workflow and how it was chosen', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { number } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    at.step('bugfix', `cp .wozka/in/ticket.json "${at.mark('ticket')}"`);
    await at.pass();
    expect(JSON.parse(readFileSync(at.mark('ticket'), 'utf8'))).toMatchObject({
      ticket: { repo: REPO, number }, title: 'Cart total wrong', text: 'The total is off by one.', workflow: { name: 'bugfix', by: 'triage' },
    });
  });

  test('a failed run: said with the workflow and why, the issue told once, and nothing starts by itself', async () => {
    const at = await worked('echo left > left.txt; exit 1');
    expect(at.workflows(at.ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'bugfix failed']);
    expect(at.out.at(-1)).toBe(`${at.at12}: bugfix ended: failed`);
    expect(at.err.filter(line => line.startsWith(`${at.at12}: bugfix failed. `))).toHaveLength(1);
    expect(at.failedNotices()).toHaveLength(1);
    // The factory's own comment starts nothing, and nothing is tried again.
    await at.pass();
    await at.pass();
    expect(at.workflows(at.ref)).toHaveLength(2);
    expect(at.failedNotices()).toHaveLength(1);
  });

  test('a notice that GitHub refused is posted at a later pass, once', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = at.issue();
    at.gitHub.act.label(made.number, 'wozka', 'ana');
    await at.pass();
    at.gitHub.intercept = request => (request.method === 'POST' && /\/issues\/\d+\/comments$/.test(new URL(request.url).pathname) ? Response.json({ message: 'Server Error' }, { status: 500 }) : undefined);
    at.step('bugfix', 'exit 1');
    await at.pass();
    const notices = () => at.comments(made.number).filter(body => body.startsWith(WORK_FAILED_COMMENT));
    expect(notices()).toEqual([]);
    expect(at.err.filter(line => line.includes('the notice that the work did not finish could not be posted'))).toHaveLength(1);
    await at.pass();
    expect(at.err.filter(line => line.includes('the notice that the work did not finish could not be posted'))).toHaveLength(1);
    at.gitHub.intercept = undefined;
    await at.pass();
    await at.pass();
    expect(notices()).toHaveLength(1);
    expect(at.workflows(made.ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'bugfix failed']);
  });

  test('refused for files that wait for approval: told once, and after the approval a comment starts it again', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const made = at.issue();
    at.gitHub.act.label(made.number, 'wozka', 'ana');
    await at.pass();
    await commit(at.at.upstream.dir, { '.archon/config.yaml': 'env: {}\n' });
    await at.publish();
    at.step('bugfix', 'echo done');
    await at.pass();
    const states = () => at.workflows(made.ref).map(({ workflow, state }) => `${workflow} ${state}`);
    expect(states()).toEqual(['triage succeeded', 'bugfix refused']);
    expect(at.comments(made.number).filter(body => body.startsWith(NOT_APPROVED_COMMENT))).toHaveLength(1);
    expect(at.err.filter(line => line.startsWith(`${REPO} #${made.number}: bugfix refused: files wait for your approval. See it, and approve it, with: wozka approve ${REPO}`))).toHaveLength(1);
    await at.pass();
    expect(states()).toHaveLength(2);
    await at.at.approveBase();
    at.gitHub.act.comment(made.number, 'Approved now', 'ana');
    await at.pass();
    expect(states()).toEqual(['triage succeeded', 'bugfix refused', 'bugfix succeeded']);
  });

  test('a comment of someone who cannot start work starts nothing', async () => {
    const at = await worked('exit 1');
    at.gitHub.act.comment(at.number, 'try again', 'bob');
    await at.pass();
    expect(at.workflows(at.ref)).toHaveLength(2);
  });

  test('two comments of the developer: one run of the routed workflow, in the same worktree, and both events done', async () => {
    const at = await worked('echo left > left.txt; exit 1');
    const folder = findWorktree(at.store, at.ref)!.folder;
    at.gitHub.act.comment(at.number, 'try again', 'ana');
    at.gitHub.act.comment(at.number, 'please', 'ana');
    at.step('bugfix', `cat left.txt > "${at.mark('left')}"`);
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'bugfix failed', 'bugfix succeeded']);
    expect(latestRun(at.store, at.ref)).toMatchObject({ continues: null, event: eventsOf(at.store, at.ref).filter(({ kind }) => kind === 'comment').at(-1)!.id });
    expect(eventsOf(at.store, at.ref).filter(({ kind }) => kind === 'comment').map(({ state }) => state)).toEqual(['done', 'done']);
    expect(findWorktree(at.store, at.ref)!.folder).toBe(folder);
    expect(readFileSync(at.mark('left'), 'utf8')).toBe('left\n');
  });

  test('a comment during the work: nothing more starts, and the event stays new', async () => {
    const at = await worked('exit 1');
    at.step('bugfix', `touch "${at.mark('working')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; exit 1`);
    at.gitHub.act.comment(at.number, 'try again', 'ana');
    await at.start();
    await until(() => existsSync(at.mark('working')));
    at.gitHub.act.comment(at.number, 'Also the checkout', 'ana');
    await at.start();
    expect(at.workflows(at.ref).map(({ state }) => state)).toEqual(['succeeded', 'failed', 'running']);
    writeFileSync(at.mark('go'), '');
    await at.dispatcher.settled();
    expect(eventsOf(at.store, at.ref).at(-1)).toMatchObject({ kind: 'comment', state: 'new' });
    // Recorded before that run failed: it does not start the work again, and the second failure is told too.
    await at.pass();
    expect(at.workflows(at.ref).map(({ state }) => state)).toEqual(['succeeded', 'failed', 'failed']);
    expect(at.failedNotices()).toHaveLength(2);
  });

  test('a run that succeeded without reaching review: said, and nothing is posted', async () => {
    const at = await worked('echo done');
    expect(at.err).toContain(`${at.at12}: bugfix succeeded, but the ticket did not reach review: no pull request that is ready for review was opened.`);
    expect(at.failedNotices()).toEqual([]);
  });

  test('a thousand events of other kinds after the failure do not hide a comment that starts it again, and stay new', async () => {
    const at = await worked('exit 1');
    await Bun.sleep(5);
    const ana = at.gitHub.people.get('ana')!.id;
    for (let n = 0; n < 1_000; n++) {
      recordEvent(at.store, { tracker: REPO, key: `triggered-${90_000 + n}`, ticket: at.ref, thread: at.ref.key, kind: 'triggered', actor: ana, happenedAt: at.gitHub.now(), via: 'label' });
    }
    at.gitHub.act.comment(at.number, 'try again', 'ana');
    at.step('bugfix', 'exit 1');
    await at.pass();
    expect(at.workflows(at.ref).map(({ workflow, state }) => `${workflow} ${state}`)).toEqual(['triage succeeded', 'bugfix failed', 'bugfix failed']);
    expect(new Set(eventsOf(at.store, at.ref).filter(({ key }) => key.startsWith('triggered-')).map(({ state }) => state))).toEqual(new Set(['new']));
  });

  test('a ticket in build with a thousand comments that wait does not hide a new trigger of another ticket', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const routed = at.issue();
    at.gitHub.act.label(routed.number, 'wozka', 'ana');
    await at.pass();
    await at.pass();
    at.store.transaction(db => db.run("UPDATE ticket SET stage = 'build' WHERE key = ?", [routed.ref.key]));
    const ana = at.gitHub.people.get('ana')!.id;
    for (let n = 0; n < 1_000; n++) {
      recordEvent(at.store, { tracker: REPO, key: `comment-${90_000 + n}`, ticket: routed.ref, thread: routed.ref.key, kind: 'comment', actor: ana, happenedAt: at.gitHub.now(), via: 'comment', comment: `comment-${90_000 + n}` });
    }
    const { number, ref } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage']);
    expect(at.workflows(routed.ref)).toHaveLength(2);
  });
});

describe("a developer's spec", () => {
  const BRANCH = 'ana/export-orders';
  const CHANGE = {
    'openspec/changes/export-orders/proposal.md': '# Proposal\n\nExport the orders.\n',
    'openspec/changes/export-orders/tasks.md': '# Tasks\n\n- [ ] 1.1 Add the export\n',
  };

  /** Spec pull request 57's kind: ana's draft that adds one change. Its build copies its head, and then runs `script`. */
  async function developerSpecAt({ files = CHANGE as Record<string, string>, script = 'true' } = {}) {
    const at = await pullAt();
    at.workflow('story-build', 'name: story-build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
    at.step('story-build', `git rev-parse HEAD > "${at.mark('head')}-$(ls "${at.mark('')}" | grep -c '^head-')"; ${script}`);
    const spec = await at.pull({ head: BRANCH, files, by: 'ana', draft: true, title: 'Export orders' });
    const runs = () => at.workflows(spec.ref).map(({ workflow, state }) => `${workflow} ${state}`);
    /** What the steps `commit`, `push`, `pull-request` and `close-spec` of story-build leave, after a build that succeeded. */
    const openCode = async () => {
      moveTicket(at.store, spec.ref, 'spec', 'build');
      writeFiles(at.folder(spec.ref), { 'src/export.ts': 'export {}\n', '.wozka/out/commit.md': 'Export the orders', '.wozka/out/pull-request.md': 'Export the orders' });
      await commitWork(at.options, spec.ref, { author: AUTHOR, text: '.wozka/out/commit.md' });
      await pushWork(at.options, spec.ref);
      const code = (await openPullRequest(at.options, spec.ref, { text: '.wozka/out/pull-request.md' })).number;
      await closeSpec(at.options, spec.ref);
      return code;
    };
    return { ...at, spec, runs, openCode };
  }

  test('a developer\'s spec: story-build starts for the trigger, without a triage, a spec run or an approval', async () => {
    const at = await developerSpecAt();
    at.trigger(at.spec.number);
    await at.pass();
    expect(at.runs()).toEqual(['story-build succeeded']);
    expect(at.out).toContain(`${REPO} #${at.spec.number}: story-build started (run 1)`);
    expect(at.events(at.spec.ref, 'triggered')).toEqual(['done']);
  });

  test('a developer\'s spec that fails its check: nothing starts, the trigger is done, and the ticket stays in triage', async () => {
    const at = await developerSpecAt({ files: { 'openspec/changes/export-orders/proposal.md': '# Proposal\n' } });
    at.trigger(at.spec.number);
    await at.pass();
    expect(at.runs()).toEqual([]);
    expect(at.events(at.spec.ref, 'triggered')).toEqual(['done']);
    expect(at.stage(at.spec.ref)).toBe('triage');
  });

  test('a failed build: the spec pull request told once, and a comment starts story-build again in the same worktree', async () => {
    const at = await developerSpecAt({ script: 'exit 1' });
    at.trigger(at.spec.number);
    await at.pass();
    expect(at.runs()).toEqual(['story-build failed']);
    expect(at.gitHub.comments.filter(({ number, body }) => number === at.spec.number && body === WORK_FAILED_COMMENT)).toHaveLength(1);
    const folder = at.folder(at.spec.ref);
    at.step('story-build', 'true');
    at.gitHub.act.comment(at.spec.number, 'Try again', 'ana');
    await at.pass();
    expect(at.runs()).toEqual(['story-build failed', 'story-build succeeded']);
    expect(at.folder(at.spec.ref)).toBe(folder);
  });

  test('a developer\'s spec closed before its code: the active run is cancelled, and the ticket ends', async () => {
    const at = await developerSpecAt();
    at.step('story-build', `touch "${at.mark('building')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done`);
    at.trigger(at.spec.number);
    await at.start();
    await until(() => existsSync(at.mark('building')));
    expect(at.stage(at.spec.ref)).toBe('spec');
    at.gitHub.act.close(at.spec.number, 'ana');
    await at.start();
    await at.dispatcher.settled();
    expect(at.runs()).toEqual(['story-build cancelled']);
    await at.pass();
    expect(at.stage(at.spec.ref)).toBe('ended');
    expect(findWorktree(at.store, at.spec.ref)).toBeUndefined();
    expect(await at.headOf(BRANCH)).toBe(at.spec.sha);
  });

  test('a developer\'s spec closed by the factory: that close starts nothing and ends nothing; a review on the code pull request starts review-fix', async () => {
    const at = await developerSpecAt();
    at.trigger(at.spec.number);
    await at.pass();
    const code = await at.openCode();
    expect(at.stage(at.spec.ref)).toBe('review');
    expect(at.gitHub.pulls.find(({ number }) => number === at.spec.number)?.state).toBe('closed');
    await at.pass();
    expect(at.stage(at.spec.ref)).toBe('review');
    expect(at.events(at.spec.ref, 'closed')).toEqual(['done']);
    // A comment on the closed spec pull request starts nothing.
    at.gitHub.act.comment(at.spec.number, 'One more thing', 'ana');
    await at.pass();
    expect(at.runs()).toEqual(['story-build succeeded']);
    expect(at.events(at.spec.ref, 'comment')).toEqual(['done']);
    // A colleague's review on the code pull request.
    at.step('review-fix', 'true');
    await at.gitHub.act.review(code, 'bob', 'CHANGES_REQUESTED', { body: 'Round it' });
    await at.pass();
    expect(at.runs()).toEqual(['story-build succeeded', 'review-fix succeeded']);
  });
});

describe('a spec from the terminal', () => {
  test('a spec handed over from the terminal: story-build starts for its event, on its own branch', async () => {
    const at = await terminalSpecAt();
    at.handOver();
    await at.pass();
    expect(at.runs()).toEqual(['story-build succeeded']);
    expect(readFileSync(`${at.mark('head')}-0`, 'utf8').trim()).toBe(at.commit);
    expect(findWorktree(at.store, at.ref)?.branch).toBe('wozka/spec-export-orders');
    expect(eventsOf(at.store, at.ref).map(({ state }) => state)).toEqual(['done']);
    // And only once.
    await at.pass();
    expect(at.runs()).toHaveLength(1);
  });

  test('a spec handed over again after a failed build: story-build starts for the new event; nothing is posted on GitHub', async () => {
    const at = await terminalSpecAt('exit 1');
    at.handOver();
    await at.pass();
    expect(at.runs()).toEqual(['story-build failed']);
    expect(at.err.filter(line => line.includes('wozka spec hand-off export-orders'))).toHaveLength(1);
    expect(at.gitHub.comments).toEqual([]);
    // Nothing starts again by itself.
    await at.pass();
    expect(at.runs()).toEqual(['story-build failed']);
    at.step('story-build', 'true');
    at.handOver();
    await at.pass();
    expect(at.runs()).toEqual(['story-build failed', 'story-build succeeded']);
  });
});
