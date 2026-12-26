// How a run ends, the parallel limit and the start of a triage. A file beside test/engine.test.ts, so that neither takes too long.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineRefused, type TriageRequest } from '../src/engine/engine.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { latestRun, runningRuns } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import type { Ref } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { type At, BUILD, engineAt } from './engine-at.ts';
import { commit } from './git-repos.ts';
import { OTHER, REPO, TICKET } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const until = async (done: () => boolean | Promise<boolean>, ms = 30_000) => {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error('It did not come to that');
    await Bun.sleep(50);
  }
};
const refusal = (call: Promise<unknown>): Promise<EngineRefused> =>
  call.then(
    () => { throw new Error('It was not refused'); },
    (error: Error) => {
      expect(error).toBeInstanceOf(EngineRefused);
      return error as EngineRefused;
    }
  );
/** A holder of a run of `build` in a process of its own, whose step waits until it is told to end. */
async function holding(at: At, ticket: Ref = TICKET, killAt = '-') {
  at.step('build', `touch "${at.mark('started')}-$(basename "$PWD")"; sleep 60; touch "${at.mark('finished')}"`);
  const id = at.event(ticket);
  const holder = at.drive('start', { event: id, ticket }, killAt);
  const output = new Response(holder.stdout).text();
  return { id, holder, output, started: () => existsSync(`${at.mark('started')}-${ticket.key}`) };
}

/** The sandboxes that are running. */
const running = async (at: At) => (await at.at.driver.list()).filter(box => box.running).map(({ name }) => name);

describe('cancelling a run', () => {
  test('from another process: Archon\'s run ends, no further step runs, and the run is recorded as cancelled', async () => {
    const at = await engineAt();
    const gitFile = at.at.gitFile();
    const { holder, output, started } = await holding(at);
    await until(started);
    const result = await at.engine.cancel(TICKET);
    expect(result).toMatchObject({ cancelled: true, run: { state: 'cancelled', reason: null } });
    expect(await holder.exited).toBe(0);
    expect(JSON.parse(await output)).toMatchObject({ started: true, run: { state: 'cancelled' } });
    expect(existsSync(at.mark('finished'))).toBe(false);
    expect(at.archonDb()).toMatch(/\|build\|failed\|/);
    expect(await running(at)).toEqual([]);
    expect(at.at.gitFile()).toBe(gitFile);
  });

  test('nothing to cancel: nothing changes, and the caller is told', async () => {
    const at = await engineAt();
    expect(await at.engine.cancel(TICKET)).toEqual({ cancelled: false });
    await at.start(at.event());
    expect(await at.engine.cancel(TICKET)).toEqual({ cancelled: false });
    expect(at.engine.status(TICKET)).toMatchObject({ state: 'succeeded', cancelAsked: false });
  });

  test('asked before Archon\'s id is known', async () => {
    const at = await engineAt();
    writeFileSync(join(at.archon.home, 'delay'), '30');
    const { holder, started } = await holding(at);
    await until(() => existsSync(join(at.archon.home, 'started')));
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'running', engineId: null });
    expect(await at.engine.cancel(TICKET)).toMatchObject({ cancelled: true, run: { state: 'cancelled' } });
    expect(await holder.exited).toBe(0);
    expect(started()).toBe(false);
    expect(await running(at)).toEqual([]);
  });

  test('a run left behind is cleaned up by the cancel itself', async () => {
    const at = await engineAt();
    const { holder, started } = await holding(at);
    await until(started);
    await until(() => latestRun(at.store, TICKET)?.engineId !== null);
    holder.kill('SIGKILL');
    await holder.exited;
    expect(await at.engine.cancel(TICKET)).toMatchObject({ cancelled: true, run: { state: 'interrupted', reason: 'left-behind' } });
    expect(at.archonDb()).toMatch(/\|build\|failed\|/);
  });
});

describe('a run ends with the factory', () => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    test(`stopped with ${signal}: Archon's run ends, the sandbox stopped, the .git file checked, the run recorded, and then the process ends`, async () => {
      const at = await engineAt();
      const gitFile = at.at.gitFile();
      const { holder, started } = await holding(at);
      await until(started);
      holder.kill(signal);
      await holder.exited;
      expect(holder.signalCode).toBe(signal);
      expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'cancelled', reason: 'stopped' });
      expect(existsSync(at.mark('finished'))).toBe(false);
      expect(at.archonDb()).toMatch(/\|build\|failed\|/);
      expect(await running(at)).toEqual([]);
      expect(at.at.gitFile()).toBe(gitFile);
      expect(new SandboxLocks(at.layout, TICKET, 'work').isActive()).resolves.toBe(false);
    });
  }

  test('with raiseAgain false, the owner ends on the signal: the run is recorded as stopped, and the process ends with 0', async () => {
    const at = await engineAt();
    at.step('build', `touch "${at.mark('started')}-$(basename "$PWD")"; sleep 60`);
    const holder = at.drive('start', { event: at.event(), raiseAgain: false });
    await until(() => existsSync(`${at.mark('started')}-${TICKET.key}`));
    holder.kill('SIGINT');
    // The driver installs no handler of its own: only the engine's keeps it from ending at once.
    await holder.exited;
    expect([holder.signalCode, holder.exitCode]).toEqual([null, 0]);
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'cancelled', reason: 'stopped' });
  });

  test('killed: the run left behind is ended in Archon and recorded as interrupted before the next run starts', async () => {
    const at = await engineAt();
    const { holder, started } = await holding(at);
    await until(started);
    await until(() => latestRun(at.store, TICKET)?.engineId !== null);
    const left = latestRun(at.store, TICKET)!;
    holder.kill('SIGKILL');
    await holder.exited;
    // Archon goes on until the next start, with the git of its run.
    const git = join(at.layout.runs, String(left.id), 'run-git', 'bin', 'git');
    expect(existsSync(git)).toBe(true);
    expect(at.archonDb()).toContain(`run=${left.engineId}|build|running|`);
    at.step('other', `grep -q "run=${left.engineId}|build|failed|" "${join(at.archon.home, 'archon.db')}" && touch "${at.mark('after')}"`);
    at.workflow('other', BUILD.replace('name: build', 'name: other'));
    const result = await at.start(at.event(OTHER), 'other', OTHER);
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(existsSync(at.mark('after'))).toBe(true);
    expect(existsSync(at.layout.runs) ? readdirSync(at.layout.runs) : []).toEqual([]);
    expect(latestRun(at.store, TICKET)).toMatchObject({ id: left.id, state: 'interrupted', reason: 'left-behind' });
  });

  test('killed right after the admission: the run is in the state, and the next start records it as interrupted', async () => {
    const at = await engineAt();
    const { holder } = await holding(at, TICKET, 'sandbox tested');
    await holder.exited;
    expect(holder.signalCode).toBe('SIGKILL');
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'running', engineId: null });
    expect(at.archonDb()).not.toContain('|build|');
    await at.start(at.event(OTHER), 'build', OTHER);
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'interrupted', reason: 'left-behind' });
  });
});

describe('a time limit per run', () => {
  test('a run that hangs: cancelled, its sandbox stopped, and recorded as interrupted with time-limit', async () => {
    const at = await engineAt({ timeLimitMs: 1_500 });
    at.step('build', `sleep 60; touch "${at.mark('finished')}"`);
    const startedAt = Date.now();
    const result = await at.start(at.event());
    expect(Date.now() - startedAt).toBeLessThan(30_000);
    expect(result).toMatchObject({ started: true, run: { state: 'interrupted', reason: 'time-limit' } });
    expect(existsSync(at.mark('finished'))).toBe(false);
    expect(at.archonDb()).toMatch(/\|build\|failed\|/);
    expect(await running(at)).toEqual([]);
  });
});

describe('the parallel limit', () => {
  test('the limit is reached: no run starts, the caller is told, and the event is still new', async () => {
    const at = await engineAt();
    at.config('parallel: 1\n');
    const { holder, started } = await holding(at);
    await until(started);
    const id = at.event(OTHER);
    expect(await at.start(id, 'build', OTHER)).toMatchObject({ started: false, why: 'full', parallel: 1 });
    expect(at.isNew(id)).toBe(true);
    expect(latestRun(at.store, OTHER)).toBeUndefined();
    holder.kill('SIGINT');
    await holder.exited;
    at.step('build', 'echo');
    expect(await at.start(id, 'build', OTHER)).toMatchObject({ started: true, run: { state: 'succeeded' } });
  });

  test('two processes at once, with one place: one run starts, and the other is told', async () => {
    const at = await engineAt();
    at.config('parallel: 1\n');
    // The other ticket has its worktree and sandbox already, so that both reach the admission at about the same time.
    await at.open(OTHER);
    at.step('build', 'sleep 2');
    const holders = [at.drive('start', { event: at.event(TICKET), ticket: TICKET }), at.drive('start', { event: at.event(OTHER), ticket: OTHER })];
    const results = await Promise.all(holders.map(async holder => JSON.parse(await new Response(holder.stdout).text())));
    expect(results.map(result => (result.started ? result.run.state : result.why)).sort()).toEqual(['full', 'succeeded']);
  });

  test('tickets that wait do not count: their sandboxes and worktrees are there, and no run is active', async () => {
    const at = await engineAt();
    at.config('parallel: 1\n');
    await at.open(OTHER);
    expect(runningRuns(at.store)).toEqual([]);
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
  });
});

describe('a triage start', () => {
  const TRIAGE = 'name: triage\ndescription: Triage.\nnodes:\n  - id: look\n    bash: echo\n';
  /** The developer's `triage` workflow, and a step that reads the input and writes an answer, as an agent would. */
  const triaging = (at: At, answer = '{"workflow":"build","why":"why.md"}') => {
    at.workflow('triage', TRIAGE);
    at.step('triage', `cat ../input/triage.json > "${at.mark('input')}"; pwd > "${at.mark('cwd')}"; ls > "${at.mark('ls')}"; echo '${answer}' > ../answer/answer.json`);
  };
  const startTriage = (at: At, id: number, more: Pick<TriageRequest['triage'], 'prepare' | 'answered'> = {}) =>
    at.engine.start({ event: id, workflow: 'triage', triage: { repo: REPO, ...more } });

  test('runs in the copy of the base branch, with the input written before and the answer read after, and makes no worktree', async () => {
    const at = await engineAt();
    triaging(at);
    const id = at.event(OTHER);
    let source = '';
    let answer = '';
    const result = await startTriage(at, id, {
      prepare: place => {
        source = readdirSync(join(place.source, '.archon', 'workflows')).sort().join(',');
        writeFileSync(join(place.input, 'triage.json'), '{"title":"Other"}');
      },
      answered: async place => {
        answer = readFileSync(join(place.answer, 'answer.json'), 'utf8');
        return db => db.run("UPDATE run SET routed_to = 'build', routed_by = 'triage' WHERE workflow = 'triage'");
      },
    });
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded', workflow: 'triage', routedTo: 'build', routedBy: 'triage' } });
    // The developer's build, and the factory's own workflows.
    expect(source).toBe('bugfix.yaml,build.yaml,pr-check.yaml,pr-fix.yaml,review-fix.yaml,spec-fix.yaml,story-build.yaml,story.yaml,triage.yaml,trivial.yaml');
    expect(readFileSync(at.mark('input'), 'utf8')).toBe('{"title":"Other"}');
    expect(answer).toBe('{"workflow":"build","why":"why.md"}\n');
    // The copy: the repo's files, and no .git.
    expect(readFileSync(at.mark('ls'), 'utf8')).toBe('README.md\nsrc\n');
    expect(readFileSync(at.mark('cwd'), 'utf8').trim()).toMatch(/\/code-[0-9a-f]{12}$/);
    expect(findWorktree(at.store, OTHER)).toBeUndefined();
    expect(findSandbox(at.store, OTHER, 'work')).toBeUndefined();
    expect(await running(at)).not.toContain(findSandbox(at.store, OTHER, 'triage')!.name);
    expect(at.isNew(id)).toBe(false);
  });

  test('what `answered` throws makes the run failed, and nothing of it is written', async () => {
    const at = await engineAt();
    triaging(at, 'not json');
    const result = await startTriage(at, at.event(OTHER), {
      answered: async () => {
        throw new Error('The answer is not JSON');
      },
    });
    expect(result).toMatchObject({ started: true, run: { state: 'failed', routedTo: null } });
    if (!result.started) throw new Error('not started');
    expect(result.error?.message).toBe('The answer is not JSON');
  });

  test('a triage that Archon fails is not answered', async () => {
    const at = await engineAt();
    triaging(at);
    at.step('triage', 'exit 3');
    let asked = false;
    const result = await startTriage(at, at.event(OTHER), { answered: async () => void (asked = true) });
    expect(result).toMatchObject({ started: true, run: { state: 'failed' } });
    expect(asked).toBe(false);
  });

  test('unapproved content on the base branch: refused with not-approved, and no step runs', async () => {
    const at = await engineAt();
    triaging(at);
    await commit(at.at.upstream.dir, { '.archon/config.yaml': 'env: {}\n' });
    await at.publish();
    const result = await startTriage(at, at.event(OTHER));
    expect(result).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' } });
    if (!result.started) throw new Error('not started');
    expect(result.error).toBeInstanceOf(NotApproved);
    expect(existsSync(at.mark('input'))).toBe(false);
  });

  test('refused as active while a run for work of the ticket is active, and the other way round', async () => {
    const at = await engineAt();
    triaging(at);
    const { holder, started } = await holding(at);
    await until(started);
    const id = at.event();
    expect((await refusal(startTriage(at, id))).check).toBe('active');
    expect(at.isNew(id)).toBe(true);
    holder.kill('SIGINT');
    await holder.exited;
    // A triage held in another process: a run for work of the ticket is refused.
    at.step('triage', `touch "${at.mark('triaging')}"; sleep 60`);
    const driven = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'engine-driver.ts'), 'start', '-', JSON.stringify({
      home: at.layout.home, place: JSON.parse(at.place), sbx: at.at.sbx.program, archon: at.archon, pollMs: 100, graceMs: 5_000,
      request: { event: id, workflow: 'triage', triage: { repo: REPO } },
    })], { cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe' });
    await until(() => existsSync(at.mark('triaging')));
    const other = at.event();
    expect((await refusal(at.start(other))).check).toBe('active');
    expect(at.isNew(other)).toBe(true);
    driven.kill('SIGINT');
    await driven.exited;
    expect(latestRun(at.store, TICKET)).toMatchObject({ workflow: 'triage', state: 'cancelled', reason: 'stopped' });
  });
});
