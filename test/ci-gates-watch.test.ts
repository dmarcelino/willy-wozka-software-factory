// No run starts in a repo whose CI would give secrets to code that nobody read: the spec ci-secrets, with `wozka watch` and
// its dispatcher as they run, on the stand-ins. What is found and said per repo is in `ci-gates.test.ts`. ana is the developer.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { LOOK_EVERY_MS } from '../src/ci/gates.ts';
import { refusedLine } from '../src/ci/said.ts';
import { Dispatcher } from '../src/dispatch/dispatch.ts';
import { GitHub } from '../src/github/api.ts';
import { watch, type WatchOptions } from '../src/poller/watch.ts';
import { eventsOf } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { dispatchAt } from './dispatch-at.ts';
import { pullAt } from './pull-at.ts';
import { TOKEN } from './stand-in-github.ts';
import { REPO } from './ticket-factory.ts';
import { triageAt, until } from './triage-at.ts';

setDefaultTimeout(120_000);

const FILE = '.github/workflows/test.yml';
const REFUSED = (repo: string) => refusedLine(repo, { findings: [{ file: 'test.yml', job: 'e2e', why: 'none', gets: [{ kind: 'secrets' }] }], hidden: [] }, repo);
const OPEN_AGAIN = (repo: string) => `${repo}: the check found no job in its CI that gives secrets, a token that can write or a runner of the repo's own to code that nobody read. Runs start there.`;

describe('the dispatcher', () => {
  test('a refused ticket: neither its triage nor its routed work starts, its events stay new, and it goes on where it was', async () => {
    const at = await dispatchAt();
    at.answerWith('bugfix');
    const { ref, number } = at.issue();
    at.gitHub.act.label(number, 'wozka', 'ana');
    at.ci.allows = false;
    await at.pass();
    expect([at.workflows(ref), eventsOf(at.store, ref).map(({ state }) => state)]).toEqual([[], ['new']]);
    at.ci.allows = true;
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage']);
    // The run that waits to be continued, with the workflow that triage chose.
    at.ci.allows = false;
    await at.pass();
    expect(at.workflows(ref)).toHaveLength(1);
    at.ci.allows = true;
    await at.pass();
    expect(at.workflows(ref).map(({ workflow }) => workflow)).toEqual(['triage', 'bugfix']);
  });

  test('a merge meanwhile ends the ticket, and the CI of a pull request that waits is not read', async () => {
    const at = await pullAt();
    const merged = await at.pull();
    at.trigger(merged.number);
    await at.pass();
    moveTicket(at.store, merged.ref, 'spec', 'review');
    const waiting = await at.pull({ head: 'deps/left-pad' });
    at.gitHub.ci.check(waiting.sha, { name: 'test', conclusion: 'failure' });
    at.trigger(waiting.number);
    at.gitHub.act.merge(merged.number, 'ana');
    at.gitHub.requests.length = 0;
    at.ci.allows = false;
    await at.pass();
    expect([at.stage(merged.ref), at.workflows(waiting.ref), at.events(waiting.ref)]).toEqual(['ended', [], ['new']]);
    expect(at.gitHub.requests.filter(line => /\/(check-runs|check-suites|status|statuses|actions)\b/.test(line))).toEqual([]);
    at.ci.allows = true;
    await at.pass();
    expect(at.workflows(waiting.ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
  });

  test('a pull request that was handed over is worked on alone, so only its own repo counts; control: an issue is not', async () => {
    const at = await pullAt();
    const dispatcher = at.dispatcherOf({ ciAllows: (_, alone) => alone === true });
    const { number, sha, ref } = await at.pull();
    at.gitHub.ci.check(sha, { name: 'test', conclusion: 'failure' });
    at.trigger(number);
    const issue = at.issue();
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    await at.pass(dispatcher);
    expect(at.workflows(ref)).toEqual([{ workflow: 'pr-fix', state: 'succeeded' }]);
    expect([at.workflows(issue.ref), at.events(issue.ref)]).toEqual([[], ['new']]);
  });
});

describe('wozka watch', () => {
  /** The watcher and its dispatcher on the engine of the stand-ins. `each` is called after each pass. */
  async function watching(config = '') {
    const at = await triageAt(`trigger: { mode: label }\n${config}`, { raiseAgain: false });
    const lines = { out: [] as string[], err: [] as string[] };
    const run = async (each: (pass: number, stop: () => void) => void | Promise<void> = () => {}, more: Partial<WatchOptions> & { tokens?: () => Promise<string | undefined> } = {}) => {
      const stopping = new AbortController();
      let pass = 0;
      [lines.out.length, lines.err.length] = [0, 0];
      const { tokens = async () => TOKEN, ...rest } = more;
      return await watch({
        layout: at.layout, out: line => lines.out.push(line), err: line => lines.err.push(line), signal: stopping.signal, openStore: () => openStore(at.layout),
        gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens, address: at.gitHub.address }), appFor: async () => { throw new Error('This test has no app'); }, sweep: async () => ({ done: [], failed: [] }),
        dispatch: (store, ciAllows) => new Dispatcher({ ...at.options, store, ciAllows, out: line => lines.out.push(line), err: line => lines.err.push(line), stopRuns: () => at.engine.stop(), cleanUp: () => at.engine.cleanUp() }),
        sleep: async () => {
          await Bun.sleep(20);
          await each(++pass, () => stopping.abort());
        },
        ...rest,
      });
    };
    // The first pass sets where reading starts.
    expect(await run(undefined, { once: true })).toBe(0);
    at.ask('1. Which page?');
    const triggered = () => {
      const made = at.issue();
      at.gitHub.act.label(made.number, 'wozka', 'ana');
      return made;
    };
    const started = () => lines.out.filter(line => line.includes('triage started')).length;
    return { ...at, lines, run, triggered, started };
  }

  test('refused at the start: a line names the way out, the event is read and stays new, and once accepted it starts, without a restart', async () => {
    const at = await watching();
    await put(at.gitHub, { [FILE]: workflow() });
    const { ref, number } = at.triggered();
    let before = -1;
    const code = await at.run(async (pass, stop) => {
      if (pass === 2) {
        before = at.started();
        writeFileSync(at.layout.config, readFileSync(at.layout.config, 'utf8').replace(/( *)- repo: (.*)\n/, '$1- repo: $2\n$1  ci_secrets: accepted\n'));
      }
      if (pass === 3) await until(() => at.lines.out.some(line => line.includes('triage ended')));
      if (pass >= 3) stop();
    });
    expect([code, before, at.started()]).toEqual([0, 0, 1]);
    expect(at.lines.err.filter(line => line.includes('secrets'))).toEqual([REFUSED(REPO), `${REPO}: you accepted that its CI gives secrets to code nobody read. In test.yml: the job e2e gets secrets.`]);
    expect(at.lines.out.find(line => line.includes('triggered'))).toContain(`#${number}: triggered by ana`);
    expect(findTicket(at.store, ref)?.stage).toBe('questions');
  });

  test('the gate is added on the default branch: the waiting ticket starts, without a restart; a run at work is not ended', async () => {
    const at = await watching();
    await put(at.gitHub, { [FILE]: workflow() });
    at.triggered();
    let clock = Date.now();
    let before = -1;
    await at.run(async (pass, stop) => {
      if (pass === 1) {
        before = at.started();
        await put(at.gitHub, { [FILE]: workflow({ more: GATE }) });
        clock += LOOK_EVERY_MS;
        at.agent(`touch "${at.mark('busy')}"; while [ ! -f "${at.mark('go')}" ]; do sleep 0.1; done; printf q > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`);
      }
      if (pass === 2) {
        await until(() => at.lines.out.some(line => line.includes('triage started')));
        await put(at.gitHub, { [FILE]: workflow() });
        clock += LOOK_EVERY_MS;
      }
      // The repo is refused again, and the run ends by itself.
      if (pass === 3) {
        await Bun.write(at.mark('go'), '');
        await until(() => at.lines.out.some(line => line.includes('triage ended')));
        stop();
      }
    }, { now: () => clock });
    expect(before).toBe(0);
    expect(at.lines.out).toContain(OPEN_AGAIN(REPO));
    expect(at.lines.err.filter(line => line === REFUSED(REPO))).toHaveLength(2);
    expect(at.lines.out.some(line => line.endsWith('triage ended: questions posted'))).toBe(true);
  });

  test('escape: no token for a repo that is not watched starts nothing there', async () => {
    const at = await watching();
    at.triggered();
    let without = false;
    await at.run((_, stop) => stop(), { tokens: async () => (without ? undefined : ((without = true), TOKEN)) });
    expect(at.started()).toBe(0);
  });

  test('with --once: it says what it found, and starts nothing', async () => {
    const at = await watching();
    await put(at.gitHub, { [FILE]: workflow() });
    expect(await at.run(undefined, { once: true })).toBe(0);
    expect(at.lines.err).toContain(REFUSED(REPO));
  });
});
