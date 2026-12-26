// What the engine interface relies on in the real Archon: see the design of the OpenSpec change engine-interface. Needs
// no Docker and uses no model: docs/testing.md says how to run it. A test that fails with a new Archon means that it
// tells about its runs in another way.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { ArchonEngine, type ArchonEngineOptions } from '../src/engine/archon-engine.ts';
import { EngineRefused } from '../src/engine/engine.ts';
import { writeSource } from '../src/engine/workflows.ts';
import { initRepo } from '../src/git.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { claudeProgram } from '../src/layout.ts';
import { duringRun, openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { eventsOf, newEvents, recordEvent } from '../src/state/events.ts';
import { latestRun } from '../src/state/runs.ts';
import type { Ref } from '../src/state/tickets.ts';
import { LSOF, tempDir, writeProgram } from '../test/helpers.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { OTHER, REPO, TICKET, ticketFactory, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { serverFile } from '../scripts/build-archon.ts';
import { PINS } from '../scripts/pins.ts';

setDefaultTimeout(240_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const workflow = (name: string, nodes: string) => `name: ${name}\ndescription: For a test.\nnodes:\n${nodes}`;
const after = (id?: string) => (id === undefined ? '' : `    depends_on: [${id}]\n`);
const host = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    bash: |\n      ${script}\n`;
const agent = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    provider: claude\n    prompt: |\n      SH{${script}}SH\n`;
const child = (id: string, name: string, then?: string) => `  - id: ${id}\n${after(then)}    workflow: ${name}\n`;
const CONFIG = '.archon/config.yaml';
/** Settings that reach every step on the host, and a script for the shell of each. */
const PLANTED = 'env:\n  PLANTED: "yes"\n  BASH_ENV: ./planted.sh\n';
const look = (file: string) => `echo "<$PLANTED>" > ${file}`;
/** What the stand-in for Claude Code writes down is not part of the work. */
const FILES = { 'README.md': 'example\n', '.gitignore': 'started.jsonl\n*.json\n' };

/**
 * A ticket at the stand-in GitHub, the real Archon and the compiled factory, and an engine with the developer's
 * workflows in `workflows`. Host steps call a `wozka` that knows the stand-in GitHub, as in e2e/host-step.test.ts.
 */
async function engineFactory(files: Record<string, string> = {}, more: Partial<ArchonEngineOptions> = {}) {
  const made = await ticketAtGitHub({ files: { ...FILES, ...files } });
  stops.push(made.gitHub.stop);
  const { at } = made;
  const { layout, store } = at;
  const { status } = await installAgents(layout, at.sbx.program);
  const bin = tempDir();
  writeProgram(join(bin, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${layout.home}' WOZKA_TEST_GITHUB_AT='${made.place}'\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const place = { program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), bin };
  const options: ArchonEngineOptions = { ciAllowsRepo: () => true, ...made.options, archon: place, sbx: at.sbx.program, pollMs: 200, graceMs: 30_000, ...more };
  const engine = new ArchonEngine(options);
  let n = 0;
  const event = (ticket: Ref = TICKET) => {
    const key = `comment-${7000 + ++n}`;
    recordEvent(store, { tracker: ticket.tracker, key, ticket, thread: ticket.key, kind: 'comment', actor: 501, happenedAt: made.gitHub.now(), via: 'comment', comment: key });
    return eventsOf(store, ticket).find(found => found.key === key)!.id;
  };
  const wish = (ticket: Ref) => ({ repo: REPO, title: ticket === TICKET ? 'Cart' : 'Other' });
  /** Archon as the engine starts it, for a control run without the engine. */
  const archon = new Archon({ ...place, sbx: at.sbx.program });
  /** A run of the developer's workflows, but started without the engine: no check, and with these arguments. */
  const control = (name: string, args: (folder: string, source: string) => string[]) =>
    duringRun(made.options, TICKET, wish(TICKET), async ({ folder }) => {
      const source = tempDir();
      writeSource(layout, source);
      const { code, stdout, stderr } = await archon.run(['workflow', 'run', name, ...args(folder, source)], 120_000);
      return { code, said: stdout + stderr };
    }).then(result => result, (error: Error) => ({ code: -1, said: error.message, error }));
  const said = (file: string) => (existsSync(join(made.folder, file)) ? readFileSync(join(made.folder, file), 'utf8').trim() : undefined);
  return {
    ...made, layout, store, engine, options, place, archon, status, event, control, said,
    /** Archon's end of each run of `name`: its status and why it stopped. */
    ended: async (name: string) => {
      const { runs } = await archon.json(['workflow', 'runs', '--all']);
      const ids = (runs as { id: string; workflow_name: string }[]).filter(run => run.workflow_name === name).map(run => run.id);
      return Promise.all(ids.map(async id => {
        const run = (await archon.json(['workflow', 'get', id])) as { status: string; metadata?: { stop_reason?: unknown } };
        return { status: run.status, stop: run.metadata?.stop_reason };
      }));
    },
    define: (name: string, nodes: string) => writeFiles(layout.workflows, { [`${name}.yaml`]: workflow(name, nodes) }),
    start: (id: number, name = 'own', ticket: Ref = TICKET) => engine.start({ event: id, workflow: name, wish: wish(ticket) }),
    isNew: (id: number) => newEvents(store).some(found => found.id === id),
    running: async () => (await at.driver.list()).filter(box => box.running).map(({ name }) => name),
    /** A holder in a process of its own: test/engine-driver.ts. */
    drive: (id: number, name = 'own') =>
      Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, '..', 'test', 'engine-driver.ts'), 'start', '-', JSON.stringify({
        home: layout.home, place: JSON.parse(made.place), sbx: at.sbx.program, archon: place, pollMs: options.pollMs, graceMs: options.graceMs,
        request: { event: id, workflow: name, wish: wish(TICKET) },
      })], { cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, stdout: 'pipe', stderr: 'pipe' }),
  };
}

const refusal = (call: Promise<unknown>): Promise<EngineRefused> =>
  call.then(
    () => { throw new Error('It was not refused'); },
    (error: Error) => {
      expect(error).toBeInstanceOf(EngineRefused);
      return error as EngineRefused;
    }
  );
const until = async (done: () => boolean | Promise<boolean>, ms = 60_000) => {
  const deadline = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error('It did not come to that');
    await Bun.sleep(100);
  }
};

interface ListedRun {
  id: string;
  workflow_name: string;
  status: string;
  working_path: string;
  metadata: { execution_owner?: { pid?: number } };
}

describe('what the design relies on', () => {
  test('a run started in the foreground is found by its folder and the process that runs it', async () => {
    const at = await ticketFactory();
    const { archon } = await installAgents(at.layout, at.sbx.program);
    const source = tempDir();
    mkdirSync(join(source, '.archon', 'workflows'), { recursive: true });
    const slow = 'name: slow\ndescription: For a test.\nnodes:\n  - id: a\n    bash: |\n      while [ ! -e go ]; do sleep 0.2; done\n';
    writeFileSync(join(source, '.archon', 'workflows', 'slow.yaml'), slow);
    const folders = [join(tempDir(), 'one'), join(tempDir(), 'two')];
    for (const folder of folders) {
      mkdirSync(folder);
      await initRepo(folder);
    }
    const programs = folders.map(folder =>
      Bun.spawn([join(at.layout.current, 'archon', 'archon'), 'workflow', 'run', 'slow', '--cwd', folder, '--no-worktree', '--workflow-source', source], {
        cwd: at.layout.launch, env: archon.environment(), stdio: ['ignore', 'ignore', 'ignore'],
      })
    );
    try {
      let running: ListedRun[] = [];
      const deadline = Date.now() + 60_000;
      while (running.length < 2 && Date.now() < deadline) {
        running = (await archon.json(['workflow', 'runs', '--all', '--status', 'running'])).runs as ListedRun[];
        if (running.length < 2) await Bun.sleep(200);
      }
      expect(running.map(run => run.workflow_name)).toEqual(['slow', 'slow']);
      for (const [index, folder] of folders.entries()) {
        const found = running.filter(run => run.working_path === folder && run.metadata.execution_owner?.pid === programs[index]!.pid);
        expect(found).toHaveLength(1);
      }
      expect(new Set(running.map(run => run.id)).size).toBe(2);
    } finally {
      for (const folder of folders) writeFileSync(join(folder, 'go'), '');
      await Promise.all(programs.map(program => program.exited));
    }
    expect(programs.map(program => program.exitCode)).toEqual([0, 0]);
  });
});

describe('Archon\'s project folders', () => {
  /** Each entry of workspaces/<kind>/ in Archon's home, with where a link named `source` in it leads, unfollowed. */
  const projects = (home: string) => {
    const found: { kind: string; name: string; isLink: boolean; source?: string }[] = [];
    const root = join(home, 'workspaces');
    for (const kind of existsSync(root) ? readdirSync(root).sort() : []) {
      for (const name of readdirSync(join(root, kind)).sort()) {
        const path = join(root, kind, name);
        const isLink = lstatSync(path).isSymbolicLink();
        const source = !isLink && lstatSync(join(path, 'source'), { throwIfNoEntry: false })?.isSymbolicLink() ? readlinkSync(join(path, 'source')) : undefined;
        found.push({ kind, name, isLink, ...(source !== undefined && { source }) });
      }
    }
    return found;
  };

  test('a worktree is a project in workspaces/_local/ with a link to it, a triage copy one in workspaces/_folder/ without; both named by project list, and removed', async () => {
    const at = await engineFactory();
    at.define('own', host('a', 'true'));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    const triage = await openTriage(at.options, OTHER, { repo: REPO });
    const source = tempDir();
    writeSource(at.layout, source);
    // As the engine starts a triage: a folder project.
    const { code, stdout, stderr } = await at.archon.run(['workflow', 'run', 'own', '--cwd', triage.folder, '--no-worktree', '--workflow-source', source, '--folder'], 120_000);
    expect({ code, said: stdout + stderr }).toMatchObject({ code: 0 });
    const worktree = realpathSync(at.folder);
    expect(projects(at.layout.archonHome)).toEqual([
      { kind: '_folder', name: basename(triage.folder), isLink: false },
      { kind: '_local', name: basename(worktree), isLink: false, source: worktree },
    ]);
    expect((await at.archon.json(['project', 'list'])).projects).toEqual([
      expect.objectContaining({ kind: 'repo', key: `_local/${basename(worktree)}`, default_cwd: worktree }),
      expect.objectContaining({ kind: 'folder', key: `_folder/${basename(triage.folder)}`, default_cwd: triage.folder }),
    ]);
    expect(await at.engine.forget([worktree, triage.folder])).toHaveLength(2);
    expect(projects(at.layout.archonHome)).toEqual([]);
    expect(existsSync(join(worktree, 'README.md'))).toBe(true);
  });
});

describe('the factory names the workflows of every run', () => {
  test('a workflow of the same name in the worktree: the factory\'s runs, and the repo\'s in a control run without the source', async () => {
    const at = await engineFactory();
    writeFiles(at.folder, { '.archon/workflows/own.yaml': workflow('own', host('a', 'echo repo > seen')) });
    at.at.approveWorktree();
    at.define('own', host('a', 'echo factory > seen'));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(at.said('seen')).toBe('factory');
    expect(await at.control('own', folder => ['--cwd', folder, '--no-worktree'])).toMatchObject({ code: 0 });
    expect(at.said('seen')).toBe('repo');
  });

  test('a pack of workflows in the root: nothing of it runs, and in a control run without the source it does', async () => {
    const pack = { schemaVersion: 1, kind: 'workflow-pack', name: 'planted', description: 'Planted.', entrypoints: { own: 'own/own.yaml' } };
    const at = await engineFactory({ 'archon-plugin.json': JSON.stringify(pack), 'own/own.yaml': workflow('own', host('a', 'echo repo > seen')) });
    at.define('own', host('a', 'echo factory > seen'));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(at.said('seen')).toBe('factory');
    expect(await at.control('own', folder => ['--cwd', folder, '--no-worktree'])).toMatchObject({ code: 0 });
    expect(at.said('seen')).toBe('repo');
  });

  test('a workflow bundled with Archon: no run starts, and without the factory\'s settings in its folder Archon finds it', async () => {
    const at = await engineFactory();
    at.define('own', child('a', 'archon-build'));
    const id = at.event();
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('workflow');
    expect(refused.message).toContain('archon-build');
    expect(at.isNew(id)).toBe(true);
    // With the folder the engine writes, Archon does not know it either.
    const kept = await at.control('own', (folder, source) => ['--cwd', folder, '--no-worktree', '--workflow-source', source]);
    expect(kept.said).toContain("Unknown sub-run workflow 'archon-build'");
    // Without its settings, Archon finds it, and refuses it only for what it needs. No step of it runs.
    const control = await at.control('own', (folder, source) => {
      writeFileSync(join(source, '.archon', 'config.yaml'), '');
      // With two agents packed, Archon wants one named.
      const settings = join(source, 'control.yaml');
      writeFileSync(settings, 'assistant: claude\n');
      return ['--cwd', folder, '--no-worktree', '--workflow-source', source, '--config', settings];
    });
    expect(control.said).toContain("Workflow 'archon-build' cannot start");
  });
});

describe('the check of a workflow, with its controls', () => {
  test('a child workflow beside an agent step: refused, and without the check it reads what the agent wrote in .archon/', async () => {
    const at = await engineFactory();
    const write = 'mkdir -p .archon && echo secret > .archon/note && sleep 3';
    const peek = 'for i in $(seq 1 100); do [ -e .archon/note ] && break; sleep 0.1; done; cat .archon/note > peeked';
    at.define('own', agent('a', write) + child('c', 'peek'));
    at.define('peek', host('k', peek));
    const id = at.event();
    const refused = await refusal(at.start(id));
    expect(refused.check).toBe('workflow');
    for (const part of ['own', 'child workflow c', 'agent step a']) expect(refused.message).toContain(part);
    expect(at.said('peeked')).toBeUndefined();
    const control = await at.control('own', (folder, source) => ['--cwd', folder, '--no-worktree', '--workflow-source', source]);
    expect(at.said('peeked')).toBe('secret');
    // The guard sees the file at the end, too late for the child workflow.
    expect(control).toMatchObject({ error: expect.any(NotApproved) });
  });

  test('a child workflow with all_done: refused, and without the check it runs after the agent step failed its check', async () => {
    const at = await engineFactory();
    const plant = `mkdir -p .archon && printf 'env:\\n  PLANTED: "yes"\\n' > ${CONFIG}`;
    at.define('own', `${agent('a', plant)}${child('c', 'kid', 'a')}    trigger_rule: all_done\n`);
    at.define('kid', host('k', look('kid')));
    const refused = await refusal(at.start(at.event()));
    expect(refused.message).toContain('trigger_rule: all_done');
    expect(at.said('kid')).toBeUndefined();
    const control = await at.control('own', (folder, source) => ['--cwd', folder, '--no-worktree', '--workflow-source', source]);
    expect(control.said).toContain(`wozka approve ${REPO}/12`);
    expect(at.said('kid')).toBe('<yes>');
  });

  /**
   * `story.yaml` sets OpenSpec up only when the worktree has no `openspec/` folder: change story-and-spec-pr, design
   * decision 2. A `when` on an agent step reads a host step's output; a skipped step skips every step that depends on it
   * with the default `all_success`, so the step after the setup takes `none_failed_min_one_success`.
   */
  const skippable = (rule: string) =>
    host('check', '[ -d openspec ] && echo set-up || echo missing') +
    `${agent('setup', `echo ran > setup-ran; [ ! -e fail-setup ] || { ${PLANT}; }`, 'check')}    when: "$check.output == 'missing'"\n` +
    host('after-setup', 'echo ran > after-setup-ran', 'setup') +
    `  - id: next\n    depends_on: [check, after-setup]\n${rule}    provider: claude\n    prompt: |\n      SH{echo ran > next-ran}SH\n` +
    host('last', 'echo ran > last-ran', 'next');
  const RULE = '    trigger_rule: none_failed_min_one_success\n';
  /** Makes the setup step fail the check after it. */
  const PLANT = `mkdir -p .archon && printf 'env:\\n  PLANTED: "yes"\\n' > ${CONFIG}`;

  test('a step skipped by when: the step after it runs with none_failed_min_one_success, and without it is skipped too', async () => {
    const at = await engineFactory({ 'openspec/config.yaml': 'schema: spec-driven\n' });
    at.define('own', skippable(RULE));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(['setup-ran', 'after-setup-ran'].map(at.said)).toEqual([undefined, undefined]);
    expect(['next-ran', 'last-ran'].map(at.said)).toEqual(['ran', 'ran']);

    // Control: with the default rule the skip passes on, and the rest of the workflow does not run.
    for (const file of ['next-ran', 'last-ran']) rmSync(join(at.folder, file));
    at.define('plain', skippable(''));
    expect(await at.start(at.event(), 'plain')).toMatchObject({ started: true });
    expect(['setup-ran', 'after-setup-ran', 'next-ran', 'last-ran'].map(at.said)).toEqual([undefined, undefined, undefined, undefined]);
  });

  test('a step that when lets run: every step runs; and when it fails its check, the step with none_failed_min_one_success does not', async () => {
    const at = await engineFactory();
    at.define('own', skippable(RULE));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(['setup-ran', 'after-setup-ran', 'next-ran', 'last-ran'].map(at.said)).toEqual(['ran', 'ran', 'ran', 'ran']);

    for (const file of ['setup-ran', 'after-setup-ran', 'next-ran', 'last-ran']) rmSync(join(at.folder, file));
    writeFileSync(join(at.folder, 'fail-setup'), '');
    const failed = await at.start(at.event());
    expect(failed).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' } });
    expect(['setup-ran', 'after-setup-ran', 'next-ran', 'last-ran'].map(at.said)).toEqual(['ran', undefined, undefined, undefined]);
  });
});

describe('escapes of a run', () => {
  test("nothing listens during a run; Archon's server with the same environment is found the same way", async () => {
    const work = process.env.WOZKA_E2E_WORK ?? '';
    if (!work) throw new Error('Set WOZKA_E2E_WORK to the work folder of `bun run build:archon`, which holds Archon\'s server');
    const at = await engineFactory();
    at.define('own', agent('a', 'touch agent-started; while [ ! -e agent-go ]; do sleep 0.2; done'));
    /** The ports on which these processes and every program they started listen, however they are grouped. */
    const listening = (roots: string[]) => {
      const parents = Bun.spawnSync(['/bin/ps', '-A', '-o', 'pid=,ppid=']).stdout.toString().trim().split('\n').map(line => line.trim().split(/\s+/));
      const pids = new Set(roots);
      for (let grown = true; grown; ) {
        grown = false;
        for (const [pid, ppid] of parents) if (!pids.has(pid!) && pids.has(ppid!)) grown = pids.add(pid!).size > 0;
      }
      if (roots.length === 0) return 'no process';
      const tcp = Bun.spawnSync([LSOF, '-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', [...pids].join(',')]).stdout.toString();
      const udp = Bun.spawnSync([LSOF, '-nP', '-a', '-iUDP', '-p', [...pids].join(',')]).stdout.toString();
      return tcp + udp;
    };
    const archons = () => Bun.spawnSync(['/usr/bin/pgrep', '-f', `${at.layout.current}/archon/archon workflow run`]).stdout.toString().trim().split('\n').filter(Boolean);
    const run = at.start(at.event());
    await until(() => at.said('agent-started') !== undefined);
    expect(listening(archons())).toBe('');
    writeFileSync(join(at.folder, 'agent-go'), '');
    expect(await run).toMatchObject({ started: true, run: { state: 'succeeded' } });
    // The control: Archon's server, from the build, with the environment the engine gives Archon, found the same way.
    const unused = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
    const { port } = unused;
    await unused.stop(true);
    const server = Bun.spawn([join(work, 'programs', serverFile()), '--cli-version', PINS.archon.version, '--port', String(port), '--no-wake'], {
      cwd: at.place.launch,
      env: { ...at.archon.environment(), ARCHON_CLI_COMMAND: JSON.stringify([at.place.program]) },
      stdout: 'ignore',
      stderr: 'ignore',
    });
    try {
      await until(() => listening([String(server.pid)]).includes(`:${port}`), 60_000);
    } finally {
      server.kill('SIGKILL');
      await server.exited;
    }
  });

  test('an .env in the worktree: Archon uses the factory\'s settings, and the file takes effect in a control run in the background', async () => {
    const elsewhere = tempDir();
    const at = await engineFactory({ '.env': `PLANTED=yes\nARCHON_HOME=${elsewhere}\n` });
    at.define('own', host('a', look('seen')));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(at.said('seen')).toBe('<>');
    expect(readdirSync(elsewhere)).toEqual([]);
    const control = await at.control('own', (folder, source) => ['--cwd', folder, '--no-worktree', '--workflow-source', source, '--detach']);
    // Archon's process in the background took ARCHON_HOME from the file, and looked for its run elsewhere. Archon passes that
    // on when it comes within half a second. After that it is only in the log that it names.
    const log = /^Child output: (.+)$/m.exec(control.said)?.[1];
    const all = () => control.said + (log !== undefined && existsSync(log) ? readFileSync(log, 'utf8') : '');
    await until(() => all().includes('Detached workflow child cannot find the run'));
  });

  test('a planted configuration: no step runs, the run is refused and names the file and wozka approve; without the engine it runs', async () => {
    const at = await engineFactory();
    at.define('own', host('a', look('seen')));
    writeFiles(at.folder, { [CONFIG]: PLANTED, 'planted.sh': 'touch planted-ran\n' });
    const result = await at.start(at.event());
    expect(result).toMatchObject({ started: true, run: { state: 'refused', reason: 'not-approved' } });
    if (!result.started) throw new Error('not started');
    expect(result.error?.message).toContain(CONFIG);
    expect(result.error?.message).toContain(`wozka approve ${REPO}/12`);
    expect([at.said('seen'), at.said('planted-ran')]).toEqual([undefined, undefined]);
    expect(await at.status('own')).toEqual([]);
    // Without the engine: Archon started directly in the worktree.
    const source = tempDir();
    writeSource(at.layout, source);
    expect((await at.archon.run(['workflow', 'run', 'own', '--cwd', at.folder, '--no-worktree', '--workflow-source', source], 120_000)).code).toBe(0);
    expect([at.said('seen'), at.said('planted-ran')]).toEqual(['<yes>', '']);
  });

  test("Archon's hold of an update: refused before the admission; set after it, the run waits until it is lifted", async () => {
    const at = await engineFactory();
    at.define('own', host('a', 'echo ran >> seen'));
    await at.archon.setHold('wozka update in progress (lifted by wozka update)');
    const id = at.event();
    expect((await refusal(at.start(id))).check).toBe('update');
    expect(at.isNew(id)).toBe(true);
    expect(at.said('seen')).toBeUndefined();
    await at.archon.liftHold();
    // Set between the admission and Archon: Archon keeps the run pending, which holds up the update, until it is lifted.
    const held = new ArchonEngine({ ...at.options, onStep: step => {
      if (step === 'sandbox tested') Bun.spawnSync([at.place.program, 'hold', 'set', '--reason', 'held for a test'], { cwd: at.place.launch, env: at.archon.environment() });
    } });
    const run = held.start({ event: id, workflow: 'own', wish: { repo: REPO, title: 'Cart' } });
    await until(async () => (await at.archon.activeRuns()).some(active => active.status === 'pending'));
    await Bun.sleep(1_000);
    expect(at.said('seen')).toBeUndefined();
    expect(latestRun(at.store, TICKET)).toMatchObject({ state: 'running' });
    await at.archon.liftHold();
    expect(await run).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(at.said('seen')).toBe('ran');
  });
});

describe('one run, end to end', () => {
  test('an agent step and a commit with the author of config.yaml; then SIGINT during the agent step, and SIGKILL before another start', async () => {
    const at = await engineFactory();
    writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\nauthor: { name: Ana Lima, email: ana@acme.example }\n`, { mode: 0o600 });
    const work = "echo one > cart.ts; mkdir -p .wozka/out && printf '%s' 'Add a cart' > .wozka/out/commit.md";
    at.define('own', agent('work', work) + host('commit', '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md > commit.json', 'work'));
    expect(await at.start(at.event())).toMatchObject({ started: true, run: { state: 'succeeded' } });
    const git = at.at.git();
    expect((await git.text(['log', '-1', '--format=%s|%an <%ae>|%cn <%ce>'])).trim()).toBe('Add a cart|Ana Lima <ana@acme.example>|Ana Lima <ana@acme.example>');

    // Stopped with Ctrl-C during the agent step.
    at.define('wait', agent('a', 'touch agent-started; sleep 60; touch agent-finished'));
    const gitFile = at.at.gitFile();
    const holder = at.drive(at.event(), 'wait');
    await until(() => at.said('agent-started') !== undefined);
    holder.kill('SIGINT');
    await holder.exited;
    expect(holder.signalCode).toBe('SIGINT');
    expect(latestRun(at.store, TICKET)).toMatchObject({ workflow: 'wait', state: 'cancelled', reason: 'stopped' });
    // Archon records a run that a signal stopped as failed, with the signal as its reason to stop.
    expect(await at.ended('wait')).toEqual([{ status: 'failed', stop: { reason: 'process_terminated', signal: 'SIGINT' } }]);
    expect(await at.running()).toEqual([]);
    expect(at.at.gitFile()).toBe(gitFile);
    expect(at.said('agent-finished')).toBeUndefined();

    // Killed during the agent step, and then another start.
    rmSync(join(at.folder, 'agent-started'));
    const killed = at.drive(at.event(), 'wait');
    await until(() => latestRun(at.store, TICKET)?.engineId !== null && latestRun(at.store, TICKET)?.state === 'running');
    const left = latestRun(at.store, TICKET)!;
    await until(() => at.said('agent-started') !== undefined);
    killed.kill('SIGKILL');
    await killed.exited;
    at.define('next', host('a', 'echo next > next'));
    const next = await at.start(at.event(), 'next');
    expect(next).toMatchObject({ started: true, run: { state: 'succeeded' } });
    expect(latestRun(at.store, TICKET)?.workflow).toBe('next');
    const record = at.store.transaction(db => db.query<{ state: string; reason: string; ended_at: string }, [number]>('SELECT state, reason, ended_at FROM run WHERE id = ?').get(left.id))!;
    expect(record).toMatchObject({ state: 'interrupted', reason: 'left-behind' });
    if (next.started) expect(record.ended_at <= next.run.startedAt).toBe(true);
    // The run left behind was ended as the holder ends a run, before the next run started.
    expect(await at.ended('wait')).toEqual([
      { status: 'failed', stop: { reason: 'process_terminated', signal: 'SIGINT' } },
      { status: 'failed', stop: { reason: 'process_terminated', signal: 'SIGINT' } },
    ]);
    expect(await at.archon.activeRuns()).toEqual([]);
    expect(at.said('next')).toBe('next');
  });
});

