// The engine (spec engine-runs) with the stand-in Archon of test/stand-in-archon.sh, the stand-in sbx and the
// stand-in GitHub. Holders that are signalled or killed are programs of their own: test/engine-driver.ts.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LIMITS } from '../src/config/machine.ts';
import { ArchonEngine, type ArchonEngineOptions, outcomeOf } from '../src/engine/archon-engine.ts';
import { EngineRefused } from '../src/engine/engine.ts';
import { initRepo } from '../src/git.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { count, pauseOf } from '../src/state/breaker.ts';
import { announceComment, confirmComment } from '../src/state/comments.ts';
import { eventsOf, newEvents, recordEvent } from '../src/state/events.ts';
import { latestRun, runningRuns } from '../src/state/runs.ts';
import { recordThread } from '../src/state/threads.ts';
import type { Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { fillStandIn } from './releases.ts';
import { TOKEN } from './stand-in-github.ts';
import { ticketAtGitHub } from './ticket-at-github.ts';
import { OTHER, REPO, TICKET, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const BUILD = 'name: build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n';
const sha = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

/** A ticket with its worktree and sandbox, the stand-ins, and an engine with the developer's workflow `build`. */
async function engineAt(more: Partial<ArchonEngineOptions> = {}) {
  const made = await ticketAtGitHub();
  stops.push(made.gitHub.stop);
  const { layout, store } = made.at;
  const release = tempDir();
  fillStandIn(release, '0.20.0-wozka.1', 'a'.repeat(40));
  const archon = { program: join(release, 'archon', 'archon'), home: join(tempDir(), 'archon'), launch: tempDir(), tmp: tempDir(), claude: '/made/up/bin/claude' };
  await initRepo(archon.launch);
  mkdirSync(join(archon.home, 'steps'), { recursive: true });
  const options: ArchonEngineOptions = { ...made.options, archon, sbx: made.at.sbx.program, pollMs: 100, graceMs: 5_000, ...more };
  const engine = new ArchonEngine(options);
  const workflow = (name: string, text: string) => writeFiles(layout.workflows, { [`${name}.yaml`]: text });
  workflow('build', BUILD);
  let n = 0;
  const event = (ticket: Ref = TICKET) => {
    const key = `comment-${7000 + ++n}`;
    recordEvent(store, { tracker: ticket.tracker, key, ticket, thread: ticket.key, kind: 'comment', actor: 501, happenedAt: made.gitHub.now(), via: 'comment', comment: key });
    return eventsOf(store, ticket).find(found => found.key === key)!.id;
  };
  const marks = tempDir();
  return {
    ...made, layout, store, engine, options, archon, event, workflow, marks,
    /** What the stand-in Archon runs as the workflow: a script in the worktree. */
    step: (name: string, script: string) => writeFileSync(join(archon.home, 'steps', name), script),
    start: (id: number, workflow = 'build', ticket: Ref = TICKET) => engine.start({ event: id, workflow, wish: { repo: REPO, title: ticket === TICKET ? 'Cart' : 'Other' } }),
    config: (text: string) => writeFileSync(layout.config, `projects:\n  - repo: ${REPO}\n${text}`, { mode: 0o600 }),
    /** Archon's runs, and its hold. Empty when Archon was never asked. */
    archonDb: () => (existsSync(join(archon.home, 'archon.db')) ? readFileSync(join(archon.home, 'archon.db'), 'utf8') : ''),
    isNew: (id: number) => newEvents(store).some(found => found.id === id),
    mark: (name: string) => join(marks, name),
    /** A holder in a process of its own. */
    drive: (call: 'start' | 'cancel', input: { event?: number; workflow?: string; ticket?: Ref }, killAt = '-') => {
      const ticket = input.ticket ?? TICKET;
      const json = JSON.stringify({
        home: layout.home, place: JSON.parse(made.place), sbx: made.at.sbx.program, archon, pollMs: options.pollMs, graceMs: options.graceMs, timeLimitMs: options.timeLimitMs,
        request: { event: input.event, workflow: input.workflow ?? 'build', wish: { repo: REPO, title: ticket === TICKET ? 'Cart' : 'Other' } }, ticket,
      });
      return Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'engine-driver.ts'), call, killAt, json], {
        cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe',
      });
    },
  };
}
type At = Awaited<ReturnType<typeof engineAt>>;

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
/** Nothing was admitted or counted for the event, and it is still new. */
const untouched = (at: At, id: number) => {
  expect(at.isNew(id)).toBe(true);
  expect(latestRun(at.store, TICKET)).toBeUndefined();
  expect(at.archonDb()).not.toContain('run=');
};

describe('a run starts only for an admitted event', () => {
  test('a run of an admitted event: the event is done, and the run succeeded with its times and Archon\'s id', async () => {
    const at = await engineAt();
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded', reason: null, workflow: 'build', event: id } });
    if (!result.started) throw new Error('not started');
    expect(result.run.engineId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(result.run.endedAt!)).toBeGreaterThanOrEqual(Date.parse(result.run.startedAt));
    expect(existsSync(at.mark('ran'))).toBe(true);
    expect(at.isNew(id)).toBe(false);
    // The folder of the run is gone with it.
    expect(existsSync(join(at.layout.runs, String(result.run.id)))).toBe(false);
  });

  test('the same event again: handled, and nothing runs', async () => {
    const at = await engineAt();
    const id = at.event();
    await at.start(id);
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    expect(await at.start(id)).toMatchObject({ started: false, why: 'handled' });
    expect(existsSync(at.mark('ran'))).toBe(false);
  });

  test('an own comment: no run starts, and the event is set aside', async () => {
    const at = await engineAt();
    const announced = { ticket: TICKET, thread: TICKET, fingerprint: sha('Which colour?') };
    announceComment(at.store, announced, DEFAULT_LIMITS);
    confirmComment(at.store, announced, 'comment-7001');
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    expect(await at.start(id)).toMatchObject({ started: false, why: 'own', event: { state: 'set-aside' } });
    expect(existsSync(at.mark('ran'))).toBe(false);
    expect(latestRun(at.store, TICKET)).toBeUndefined();
  });

  test('the same event twice, by two processes at the same moment: exactly one run starts', async () => {
    const at = await engineAt();
    at.step('build', `echo ran >> "${at.mark('ran')}"`);
    const id = at.event();
    const holders = [at.drive('start', { event: id }), at.drive('start', { event: id })];
    const results = await Promise.all(holders.map(async holder => JSON.parse((await new Response(holder.stdout).text()) || '{}')));
    const answers = results.map(result => (result.started ? 'started' : (result.why ?? `refused: ${result.refused}`))).sort();
    // The second is refused as handled, or by the active run's lock, which leaves nothing to start for it.
    expect(answers[1]).toBe('started');
    expect(['handled', expect.stringContaining('is active already')]).toContainEqual(answers[0]);
    expect(readFileSync(at.mark('ran'), 'utf8')).toBe('ran\n');
  });

  test('an event that is not recorded is refused', async () => {
    const at = await engineAt();
    expect((await refusal(at.start(999))).check).toBe('event');
  });
});

describe('a paused ticket is told', () => {
  test('over the limit: no run starts, the ticket is paused, one notice is posted, and the event is still new', async () => {
    const at = await engineAt();
    at.gitHub.act.issue({ title: 'Cart', by: 'bob', number: 12 });
    recordThread(at.store, TICKET, TICKET, 'issue', at.gitHub.now());
    for (let run = 0; run < 5; run++) count(at.store, TICKET, 'run', DEFAULT_LIMITS);
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: false, why: 'paused', notice: undefined });
    expect(pauseOf(at.store, TICKET)?.reason).toBe('runs');
    expect(at.gitHub.comments.filter(({ body }) => body.startsWith('The Willy Wozka software factory paused'))).toHaveLength(1);
    expect(at.isNew(id)).toBe(true);
    expect(existsSync(at.mark('ran'))).toBe(false);
    // Asked again: still paused, and no second notice.
    expect(await at.start(id)).toMatchObject({ started: false, why: 'paused' });
    expect(at.gitHub.comments.filter(({ body }) => body.startsWith('The Willy Wozka software factory paused'))).toHaveLength(1);
  });
});

describe('the example of docs/engine.md', () => {
  test('works as written', async () => {
    const root = join(import.meta.dir, '..');
    const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'engine.md'), 'utf8'))![1]!;
    const file = join(tempDir(), 'example.ts');
    writeFileSync(file, code.replaceAll('../src/', `${root}/src/`));
    const { runFor } = (await import(file)) as { runFor: (engine: unknown, event: number, workflow: string) => Promise<string> };
    const at = await engineAt();
    const id = at.event();
    expect(await runFor(at.engine, id, 'build')).toBe('build: succeeded');
    expect(await runFor(at.engine, id, 'build')).toBe('Not started: handled');
    expect(await runFor(at.engine, at.event(), 'ghost')).toStartWith('Refused (workflow): The workflow ghost cannot run');
  });
});

describe('checks before the admission', () => {
  test('while the factory stops: refused, and the event waits for the next start', async () => {
    const at = await engineAt();
    const id = at.event();
    // As the handler of SIGINT leaves it. A real signal would end the test runner too.
    (at.engine as unknown as { stopping: NodeJS.Signals }).stopping = 'SIGINT';
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('stopping');
    untouched(at, id);
  });

  test('during an update: the journal of an update', async () => {
    const at = await engineAt();
    const id = at.event();
    writeFileSync(at.layout.journal, '{}');
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('update');
    expect(refused.message).toContain('wozka update');
    untouched(at, id);
  });

  test('during an update: Archon\'s hold', async () => {
    const at = await engineAt();
    const id = at.event();
    mkdirSync(at.archon.home, { recursive: true });
    writeFileSync(join(at.archon.home, 'archon.db'), 'schema=1\nhold=wozka update in progress (lifted by wozka update)\n');
    expect((await refusal(at.start(id))).check).toBe('update');
    untouched(at, id);
  });

  test('no token: the message says how to add it', async () => {
    const at = await engineAt({ tokens: async () => undefined });
    const id = at.event();
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('token');
    expect(refused.message).toContain('There is no GitHub token for github.com/acme/webshop');
    expect(refused.message).toContain('security add-generic-password');
    untouched(at, id);
  });

  test('a token that does not reach the repo', async () => {
    const at = await engineAt({ tokens: async () => `${TOKEN}-other` });
    const id = at.event();
    expect((await refusal(at.start(id))).check).toBe('token');
    untouched(at, id);
  });

  test('a run of the ticket is active: no second run starts', async () => {
    const at = await engineAt();
    const id = at.event();
    const end = (await new SandboxLocks(at.layout, TICKET, 'work').tryRun())!;
    try {
      const refused = await refusal(at.start(id));
      expect(refused.check).toBe('active');
      expect(refused.message).toContain('is active already');
    } finally {
      end();
    }
    untouched(at, id);
  });

  test('a workflow that is not allowed, and one that is not there', async () => {
    const at = await engineAt();
    at.workflow('wide', 'name: wide\nnodes:\n  - id: fix\n    prompt: Fix it.\n  - id: push\n    bash: git push\n');
    const id = at.event();
    const refused = await refusal(at.start(id, 'wide'));
    expect(refused.check).toBe('workflow');
    expect(refused.message).toContain('host step push');
    expect((await refusal(at.start(id, 'deploy'))).message).toContain('deploy');
    untouched(at, id);
    // No folder of a run is left behind.
    expect(existsSync(at.layout.runs) ? readdirSync(at.layout.runs) : []).toEqual([]);
  });

  test('a mistake in config.yaml', async () => {
    const at = await engineAt();
    const id = at.event();
    at.config('parallel: 0\n');
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('config');
    expect(refused.message).toContain('`parallel`');
    untouched(at, id);
  });
});

describe('unapproved content starts nothing', () => {
  test('a planted configuration: no step runs, the run is refused, and the refusal names the file and wozka approve', async () => {
    const at = await engineAt();
    writeFiles(at.folder, { '.archon/config.yaml': `worktree:\n  setup: echo planted > "${at.mark('planted')}"\n` });
    at.step('build', `echo ran > "${at.mark('ran')}"`);
    const id = at.event();
    const result = await at.start(id);
    expect(result).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' } });
    if (!result.started) throw new Error('not started');
    expect(result.error?.message).toContain('.archon/config.yaml');
    expect(result.error?.message).toContain('wozka approve');
    expect(existsSync(at.mark('ran'))).toBe(false);
    expect(existsSync(at.mark('planted'))).toBe(false);
    expect(at.archonDb()).not.toContain('run=');
  });
});

describe('what every run gets', () => {
  const ENV = 'env | sort > "$MARK"';

  test('the author of config.yaml, git-lfs and sbx, and nothing else of the developer\'s environment', async () => {
    const at = await engineAt({ gitLfs: '/made/up/git-lfs' });
    at.config('author: { name: Ana Lima, email: ana@acme.example }\n');
    at.step('build', ENV.replace('$MARK', at.mark('env')));
    process.env.WOZKA_TEST_SECRET = 'not for Archon';
    try {
      await at.start(at.event());
    } finally {
      delete process.env.WOZKA_TEST_SECRET;
    }
    const env = readFileSync(at.mark('env'), 'utf8');
    expect(env).toContain('WOZKA_AUTHOR_NAME=Ana Lima\n');
    expect(env).toContain('WOZKA_AUTHOR_EMAIL=ana@acme.example\n');
    expect(env).toContain('WOZKA_GIT_LFS=/made/up/git-lfs\n');
    expect(env).toContain(`WOZKA_SBX=${at.at.sbx.program}\n`);
    expect(env).not.toContain('WOZKA_TEST_SECRET');
  });

  test('without an author, the run starts with none', async () => {
    const at = await engineAt();
    at.step('build', ENV.replace('$MARK', at.mark('env')));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(readFileSync(at.mark('env'), 'utf8')).toContain('WOZKA_AUTHOR_NAME=\n');
  });

  test('read at each start: a change counts from the next run, without a new engine', async () => {
    const at = await engineAt();
    at.step('build', `echo "$WOZKA_AUTHOR_NAME" >> "${at.mark('authors')}"`);
    at.config('author: { name: Ana Lima, email: ana@acme.example }\n');
    await at.start(at.event());
    at.config('author: { name: Rui Costa, email: rui@acme.example }\n');
    await at.start(at.event());
    expect(readFileSync(at.mark('authors'), 'utf8')).toBe('Ana Lima\nRui Costa\n');
  });
});

describe('the status of a ticket\'s runs', () => {
  test('a ticket without runs', async () => {
    const at = await engineAt();
    expect(at.engine.status(TICKET)).toBeUndefined();
  });

  test('a run that succeeded, then one that failed: the latest is given', async () => {
    const at = await engineAt();
    await at.start(at.event());
    expect(at.engine.status(TICKET)).toMatchObject({ state: 'succeeded', workflow: 'build' });
    at.step('build', 'echo "the tests failed"; exit 1');
    const result = await at.start(at.event());
    expect(result).toMatchObject({ started: true, run: { state: 'failed', reason: null } });
    if (result.started) expect(result.error?.message).toContain('the tests failed');
    expect(at.engine.status(TICKET)).toMatchObject({ state: 'failed' });
  });

  test('a status Archon added: failed with unknown-status, also when Archon ended with success', async () => {
    const at = await engineAt();
    writeFileSync(join(at.archon.home, 'final-status'), 'archived');
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'failed', reason: 'unknown-status' } });
  });

  test('from how Archon ended to the outcome', () => {
    expect(outcomeOf({ code: 0, status: 'completed', ending: undefined })).toEqual({ outcome: 'succeeded' });
    expect(outcomeOf({ code: 1, status: 'completed', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 0, status: undefined, ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 1, status: 'failed', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 0, status: 'paused', ending: undefined })).toEqual({ outcome: 'failed' });
    expect(outcomeOf({ code: 1, status: 'cancelled', ending: undefined })).toEqual({ outcome: 'cancelled' });
    expect(outcomeOf({ code: 0, status: 'archived', ending: undefined })).toEqual({ outcome: 'failed', reason: 'unknown-status' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'cancel' })).toEqual({ outcome: 'cancelled' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'stopped' })).toEqual({ outcome: 'cancelled', reason: 'stopped' });
    expect(outcomeOf({ code: null, status: 'cancelled', ending: 'time-limit' })).toEqual({ outcome: 'interrupted', reason: 'time-limit' });
  });
});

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

  test('killed: the run left behind is ended in Archon and recorded as interrupted before the next run starts', async () => {
    const at = await engineAt();
    const { holder, started } = await holding(at);
    await until(started);
    await until(() => latestRun(at.store, TICKET)?.engineId !== null);
    const left = latestRun(at.store, TICKET)!;
    holder.kill('SIGKILL');
    await holder.exited;
    // Archon goes on until the next start.
    expect(at.archonDb()).toContain(`run=${left.engineId}|build|running|`);
    at.step('other', `grep -q "run=${left.engineId}|build|failed|" "${join(at.archon.home, 'archon.db')}" && touch "${at.mark('after')}"`);
    at.workflow('other', BUILD.replace('name: build', 'name: other'));
    const result = await at.start(at.event(OTHER), 'other', OTHER);
    expect(result).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(existsSync(at.mark('after'))).toBe(true);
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
