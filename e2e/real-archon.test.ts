// Tests with the real Archon. They need the work folder and the package of `bun run build:archon`:
//   WOZKA_E2E_WORK=<folder> WOZKA_E2E_PACKAGE=<file.tar.gz> bun run test:e2e
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { archonFile, packArchon, providerFile, serverFile } from '../scripts/build-archon.ts';
import { buildFactory } from '../scripts/build-factory.ts';
import { buildRelease } from '../scripts/build-release.ts';
import { PINS } from '../scripts/pins.ts';
import { AGENTS } from '../src/agents.ts';
import { Archon } from '../src/archon.ts';
import { exec } from '../src/exec.ts';
import { findGitLfs, Git, initRepo } from '../src/git.ts';
import { activate, claudeProgram, codexProgram, layoutOf, prepareHome, releaseDir } from '../src/layout.ts';
import type { Manifest } from '../src/manifest.ts';
import { factoryFile } from '../src/platform.ts';
import { runSmokeTest, SMOKE_CHECKS, type SmokeReport } from '../src/smoke-test.ts';
import { copyStore, openStore } from '../src/state/store.ts';
import { findTicket, recordTicket } from '../src/state/tickets.ts';
import { cloneFolder } from '../src/worktree/names.ts';
import { ensureWorktree, removeWorktree, type WorktreeOptions } from '../src/worktree/worktrees.ts';
import { newUpstream } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { asUser } from '../test/releases.ts';

setDefaultTimeout(180_000);

const work = process.env.WOZKA_E2E_WORK ?? '';
const archonPackage = process.env.WOZKA_E2E_PACKAGE ?? '';
if (!work || !archonPackage) throw new Error('Set WOZKA_E2E_WORK and WOZKA_E2E_PACKAGE, see the top of this file');

let first: string;
let second: string;
let manifest: Manifest;
let unpacked: string;

beforeAll(async () => {
  first = join(tempDir(), 'release');
  second = join(tempDir(), 'release');
  manifest = await buildRelease({ archonPackage, out: first, version: '1.0.0' });
  await buildRelease({ archonPackage, out: second, version: '1.1.0' });
  unpacked = tempDir();
  const result = await exec('/usr/bin/tar', ['-xzf', archonPackage, '-C', unpacked], { cwd: unpacked, env: {}, timeoutMs: 60_000 });
  if (result.code !== 0) throw new Error(result.stderr);
});

const script = join(import.meta.dir, '..', 'install.sh');

/** A git repo as an agent could leave it: with files that would change how a program starts. */
async function plantedFolder() {
  const folder = join(tempDir(), 'planted');
  const elsewhere = join(folder, 'elsewhere');
  const loaded = join(folder, 'preload-ran');
  mkdirSync(join(folder, '.archon', 'workflows'), { recursive: true });
  mkdirSync(elsewhere);
  writeFileSync(join(folder, '.env'), `ARCHON_HOME=${elsewhere}\nCLAUDE_BIN_PATH=${elsewhere}/claude\nWOZKA_HOME=${elsewhere}\n`);
  writeFileSync(join(folder, 'bunfig.toml'), 'preload = ["./preload.ts"]\n');
  writeFileSync(join(folder, 'preload.ts'), `require('node:fs').writeFileSync(${JSON.stringify(loaded)}, 'x');\n`);
  writeFileSync(join(folder, '.archon', 'config.yaml'), `this is not: [a configuration Archon can read\n`);
  await initRepo(folder);
  return { folder, elsewhere, preloadRan: () => existsSync(loaded) };
}

describe('programs ignore .env and bunfig.toml in the folder they start in', () => {
  /** Where `wozka update` looks for the factory tells whether WOZKA_HOME came from the .env file. */
  async function startFactory(program: string) {
    const planted = await plantedFolder();
    const user = tempDir();
    const result = await asUser(user, program, ['update', '--from', first], {}, planted.folder);
    expect(result.code).toBe(1);
    return { envRead: result.stderr.includes(planted.elsewhere), preloadRan: planted.preloadRan() };
  }

  test('the factory', async () => {
    expect(await startFactory(join(first, factoryFile()))).toEqual({ envRead: false, preloadRan: false });
  });

  test('control: a factory built without the two switches reads both', async () => {
    const program = join(tempDir(), 'wozka');
    await buildFactory(manifest, program, ['--compile-autoload-dotenv', '--compile-autoload-bunfig']);
    expect(await startFactory(program)).toEqual({ envRead: true, preloadRan: true });
  });

  test('Archon and its providers for Claude and Codex', async () => {
    for (const program of ['archon/archon', 'archon/plugins/archon-provider-claude', 'archon/plugins/archon-provider-codex']) {
      const { folder, elsewhere, preloadRan } = await plantedFolder();
      const user = tempDir();
      await exec(join(unpacked, program), ['version'], {
        cwd: folder,
        env: { HOME: user, PATH: '/usr/bin:/bin', DO_NOT_TRACK: '1', ARCHON_TELEMETRY_DISABLED: '1' },
        timeoutMs: 5_000,
      });
      expect(preloadRan()).toBe(false);
      expect(readdirSync(elsewhere)).toEqual([]);
    }
  });
});

describe('installing and updating on a machine where Archon is already used', () => {
  test('from a planted folder, with redirecting variables and keys in the shell', async () => {
    const { folder, elsewhere, preloadRan } = await plantedFolder();
    const [user, tmp, bin] = [tempDir(), tempDir(), tempDir()];
    const home = join(user, '.wozka');
    mkdirSync(join(user, '.archon'));
    writeFileSync(join(user, '.archon', 'archon.db'), 'the user\'s own data');
    writeFileSync(join(user, '.zshrc'), '# mine\n');
    writeProgram(join(bin, 'archon'), `#!/bin/sh\necho "$*" >> '${join(bin, 'calls')}'\n`);
    const shell = {
      PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
      TMPDIR: tmp,
      DATABASE_URL: 'postgres://127.0.0.1:9/elsewhere',
      ARCHON_HOME: elsewhere,
      CLAUDE_BIN_PATH: `${elsewhere}/claude`,
      ANTHROPIC_API_KEY: 'example',
      GH_TOKEN: 'example',
    };
    expect(Bun.which('bun', { PATH: shell.PATH })).toBeNull();

    const installed = await asUser(user, '/bin/bash', [script], { ...shell, WOZKA_RELEASE_URL: first }, folder);
    expect(installed.stderr).not.toContain('Error');
    expect(installed.code).toBe(0);
    for (const licence of ['archon-LICENSE.txt', 'wozka-LICENSE.txt']) {
      expect(readFileSync(join(home, 'current', 'licenses', licence), 'utf8')).toContain('MIT License');
    }

    // A run from before the update, started the way the factory starts Archon.
    const layout = layoutOf(home);
    const archon = new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) });
    const repo = join(tempDir(), 'repo');
    mkdirSync(join(repo, '.archon', 'workflows'), { recursive: true });
    writeFileSync(join(repo, '.archon', 'workflows', 'example.yaml'), 'name: example\ndescription: One step.\nnodes:\n  - id: step\n    bash: echo hello\n');
    await initRepo(repo);
    expect((await archon.run(['workflow', 'run', 'example', '--cwd', repo, '--no-worktree'])).code).toBe(0);
    const runs = async () => ((await archon.json(['workflow', 'runs', '--all'])).runs as { id: string; status: string }[]).map(r => [r.id, r.status]);
    const before = await runs();
    expect(before).toEqual([[expect.any(String), 'completed']]);

    const store = openStore(layout);
    const ticket = recordTicket(store, { tracker: 'github.com/acme/webshop', key: '12' });
    store.close();

    const updated = await asUser(user, join(home, 'bin', 'wozka'), ['update', '--from', second], shell, folder);
    expect(updated.stderr).not.toContain('Error');
    expect(updated.code).toBe(0);
    const version = await asUser(user, join(home, 'bin', 'wozka'), ['version'], shell, folder);
    expect(version.stdout).toContain('wozka 1.1.0');
    expect(version.stdout).toContain(`Archon ${PINS.archon.version} (commit ${PINS.archon.commit})`);
    expect(await runs()).toEqual(before);
    expect(await archon.installHold()).toBeUndefined();
    expect(findTicket(openStore(layout), ticket)).toEqual(ticket);

    // An update says nothing about checks that passed, so this asks the new version for its report.
    const gitLfs = findGitLfs(process.env.PATH);
    if (process.env.CI) expect(gitLfs).toBeDefined();
    const copy = join(tempDir(), 'state.db');
    copyStore(layout.state, copy);
    const tested = await asUser(user, join(home, 'bin', 'wozka'), ['smoke-test', '--scratch', tempDir(), '--state', copy, ...(gitLfs === undefined ? [] : ['--git-lfs', gitLfs])], shell, folder);
    const { checks } = JSON.parse(tested.stdout) as SmokeReport;
    for (const name of ['state store', 'host git', ...(gitLfs === undefined ? [] : ['Git LFS'])]) {
      expect(checks).toContainEqual({ name, ok: true, durationMs: expect.any(Number) });
    }

    // Nothing outside the factory's folder was written, read for settings, or started.
    expect(readdirSync(user).sort()).toEqual(['.archon', '.wozka', '.zshrc']);
    expect(readdirSync(join(user, '.archon'))).toEqual(['archon.db']);
    expect(readFileSync(join(user, '.archon', 'archon.db'), 'utf8')).toBe("the user's own data");
    expect(readFileSync(join(user, '.zshrc'), 'utf8')).toBe('# mine\n');
    expect(readdirSync(tmp)).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(existsSync(join(bin, 'calls'))).toBe(false);
    expect(preloadRan()).toBe(false);
    expect(existsSync(join(home, 'archon-home', 'archon.db'))).toBe(true);
  });

  test('control: an Archon started in the planted folder loses the ARCHON_HOME it was given', async () => {
    const { folder } = await plantedFolder();
    writeFileSync(join(folder, '.archon', 'config.yaml'), '{}\n');
    const [user, given] = [tempDir(), tempDir()];
    await exec(join(unpacked, 'archon', 'archon'), ['workflow', 'runs', '--all', '--json'], {
      cwd: folder,
      env: { HOME: user, USER: 'example', PATH: '/usr/bin:/bin', ARCHON_HOME: given, DO_NOT_TRACK: '1', ARCHON_TELEMETRY_DISABLED: '1' },
      timeoutMs: 60_000,
    });
    expect(readdirSync(given)).not.toContain('archon.db');
    expect(readdirSync(user)).toContain('.archon');
  });
});

test('git in a step of Archon runs no hook of the user and no monitor of the repo, and does without the settings', async () => {
  const [user, home, launch, tmp, marks] = [tempDir(), tempDir(), tempDir(), tempDir(), tempDir()];
  const repo = join(tempDir(), 'repo');
  const trap = (name: string) => writeProgram(join(user, name), `#!/bin/sh\ntouch '${join(marks, name)}'\n`);
  const hooks = dirname(trap('pre-commit'));
  writeFileSync(join(user, '.gitconfig'), `[core]\n\thooksPath = ${hooks}\n`);
  mkdirSync(join(repo, '.archon', 'workflows'), { recursive: true });
  const author = '-c user.name=example -c user.email=example@example.invalid';
  writeFileSync(
    join(repo, '.archon', 'workflows', 'commit.yaml'),
    `name: commit\ndescription: One step that commits.\nnodes:\n  - id: step\n    bash: date > file.txt && git add file.txt && git ${author} commit --quiet --allow-empty -m example && git status\n`
  );
  await initRepo(repo);
  await new Git(join(repo, '.git')).text(['config', 'core.fsmonitor', trap('monitor')]);
  await initRepo(launch);
  const program = join(unpacked, 'archon', 'archon');
  const real = process.env.HOME;
  process.env.HOME = user;
  try {
    const archon = new Archon({ program, home, launch, tmp, claude: '/not/used' });
    const args = ['workflow', 'run', 'commit', '--cwd', repo, '--no-worktree'];
    const run = await archon.run(args);
    expect({ code: run.code, marks: readdirSync(marks) }).toEqual({ code: 0, marks: [] });

    const env = Object.fromEntries(Object.entries(archon.environment()).filter(([name]) => !name.startsWith('GIT_')));
    expect((await exec(program, args, { cwd: launch, env, timeoutMs: 60_000 })).code).toBe(0);
    expect(readdirSync(marks).sort()).toEqual(['monitor', 'pre-commit']);
  } finally {
    process.env.HOME = real;
  }
});

describe('runs in the worktree of a ticket', () => {
  const REPO = 'github.com/acme/webshop';
  const WORKFLOW = `name: append
description: Adds a line to a file, and takes a moment.
nodes:
  - id: step
    bash: pwd -P >> runs.txt && touch began && sleep 2 && echo done >> runs.txt && touch ended
`;

  /** A factory with its own data for Archon, and three tickets of one repo. */
  async function factory() {
    const layout = layoutOf(tempDir());
    for (const dir of [layout.archonHome, layout.launch, layout.tmp]) mkdirSync(dir, { recursive: true });
    await initRepo(layout.launch);
    const upstream = await newUpstream({ '.archon/workflows/append.yaml': WORKFLOW });
    const store = openStore(layout);
    const options: WorktreeOptions = { layout, store, remote: () => ({ url: upstream.url, lfsUrl: `${upstream.url}/lfs`, protocol: 'file' }) };
    const archon = new Archon({ program: join(unpacked, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) });
    return {
      clone: new Git(cloneFolder(layout, REPO)),
      worktree: async (key: string) => {
        const ticket = recordTicket(store, { tracker: REPO, key });
        const { folder } = await ensureWorktree(options, ticket, { repo: REPO, title: 'Example' });
        return { folder, remove: () => removeWorktree(options, ticket) };
      },
      run: (folder: string) => archon.run(['workflow', 'run', 'append', '--cwd', folder, '--no-worktree'], 60_000),
      statuses: async () => ((await archon.json(['workflow', 'runs', '--all'])).runs as { status: string }[]).map(run => run.status),
    };
  }
  /** What one run leaves in `runs.txt`. */
  const lines = (folder: string, runs = 1) => `${realpathSync(folder)}\ndone\n`.repeat(runs);
  const left = (folder: string) => readFileSync(join(folder, 'runs.txt'), 'utf8');

  test('a second run sees what the first left, also when the worktree was asked for again', async () => {
    const { worktree, run, statuses } = await factory();
    const { folder } = await worktree('1');
    expect((await run(folder)).code).toBe(0);
    expect((await worktree('1')).folder).toBe(folder);
    expect((await run(folder)).code).toBe(0);
    expect(left(folder)).toBe(lines(folder, 2));
    expect(await statuses()).toEqual(['completed', 'completed']);
  });

  test('two tickets run at the same time, each in its own', async () => {
    const { worktree, run, statuses } = await factory();
    const [first, second] = [await worktree('1'), await worktree('2')];
    const results = await Promise.all([run(first.folder), run(second.folder)]);
    expect(results.map(({ code }) => code)).toEqual([0, 0]);
    expect(left(first.folder)).toBe(lines(first.folder));
    expect(left(second.folder)).toBe(lines(second.folder));
    expect(await statuses()).toEqual(['completed', 'completed']);
    // Each began before the other had ended, however slow the computer is.
    const at = (folder: string, name: string) => statSync(join(folder, name)).mtimeMs;
    expect(at(first.folder, 'began')).toBeLessThan(at(second.folder, 'ended'));
    expect(at(second.folder, 'began')).toBeLessThan(at(first.folder, 'ended'));
  });

  test('a later ticket runs after the worktree of the first was removed', async () => {
    const { worktree, run } = await factory();
    const first = await worktree('1');
    expect((await run(first.folder)).code).toBe(0);
    await first.remove();
    const second = await worktree('2');
    expect((await run(second.folder)).code).toBe(0);
    expect(left(second.folder)).toBe(lines(second.folder));
    expect(existsSync(first.folder)).toBe(false);
  });

  test('control: with a remote address in the clone, that later run fails', async () => {
    const { clone, worktree, run } = await factory();
    const first = await worktree('1');
    await clone.text(['config', 'remote.origin.url', `https://${REPO}.git`]);
    expect((await run(first.folder)).code).toBe(0);
    await first.remove();
    const second = await worktree('2');
    const result = await run(second.folder);
    expect(result.code).not.toBe(0);
    expect(existsSync(join(second.folder, 'runs.txt'))).toBe(false);
    expect(result.stderr).toContain(`restore a checkout of that project at ${realpathSync(dirname(first.folder))}/1`);
  });
});

/**
 * A program that answers Archon as Codex does, as far as one step asks (`stream.ts` in Archon's provider for Codex).
 * It writes to `marks` which one was started and with what, and each request it gets.
 */
function answeringCodex(path: string, name: string, marks: string): string {
  const source = join(tempDir(), 'codex.ts');
  writeFileSync(source, `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const mark = (line: string) => appendFileSync(${JSON.stringify(marks)}, line + '\\n');
    const say = (message: object) => console.log(JSON.stringify(message));
    const [threadId, turnId] = ['thread-1', 'turn-1'];
    const tokens = { totalTokens: 3, inputTokens: 2, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 1, reasoningOutputTokens: 0 };
    const turn = (status: string) => ({ id: turnId, items: [], status, error: null });
    const results: Record<string, unknown> = {
      initialize: { userAgent: 'example', codexHome: '/made/up', platformFamily: 'unix', platformOs: 'macos' },
      'account/login/start': { type: 'apiKey' },
      'account/read': { account: null, requiresOpenaiAuth: false },
      'config/read': { config: {}, origins: {}, layers: null },
      'thread/start': { thread: { id: threadId }, model: 'example' },
      'mcpServerStatus/list': { data: [], nextCursor: null },
      'turn/start': { turn: turn('inProgress') },
    };
    mark(${JSON.stringify(name)} + ' ' + process.argv.slice(2).join(' '));
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (id === undefined) continue;
      mark(method);
      say(method in results ? { id, result: results[method] } : { id, error: { code: -32601, message: method } });
      if (method !== 'turn/start') continue;
      say({ method: 'turn/started', params: { threadId, turn: turn('inProgress') } });
      say({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', id: 'item-1', text: 'Hello.' } } });
      say({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: tokens, last: tokens, modelContextWindow: null } } });
      say({ method: 'turn/completed', params: { threadId, turn: turn('completed') } });
    }
  `);
  return writeProgram(path, `#!/bin/sh\nexec '${process.execPath}' --no-env-file '${source}' "$@"\n`);
}

describe('which Codex Archon starts', () => {
  const KEYS = { OPENAI_API_KEY: 'example', CODEX_API_KEY: 'example', ARCHON_CODEX_CHATGPT_ACCESS_TOKEN: 'example', ARCHON_CODEX_CHATGPT_ACCOUNT_ID: 'example' };
  const args = (repo: string) => ['workflow', 'run', 'review', '--cwd', repo, '--no-worktree'];

  /** Where Archon looks for one. Not tried: `/opt/homebrew/bin` and `/usr/local/bin`, which belong to the machine of the test. */
  const PLACES = ['in the home folder of the developer', "in Archon's data", "in the settings in Archon's data"] as const;

  /** A factory with two releases, on the machine of a developer who has Codex in that place and keys in their shell. */
  async function machine(place: (typeof PLACES)[number]) {
    const [layout, user, marks] = [layoutOf(tempDir()), tempDir(), join(tempDir(), 'marks')];
    for (const version of ['1.0.0', '1.1.0']) {
      mkdirSync(releaseDir(layout, version), { recursive: true });
      symlinkSync(join(unpacked, 'archon'), join(releaseDir(layout, version), 'archon'));
      answeringCodex(join(releaseDir(layout, version), 'wozka'), version, marks);
    }
    activate(layout, '1.0.0');
    await prepareHome(layout);
    const installed = { [PLACES[0]]: join(user, '.npm-global', 'bin'), [PLACES[1]]: join(layout.archonHome, 'vendor', 'codex'), [PLACES[2]]: join(user, 'bin') }[place]!;
    mkdirSync(installed, { recursive: true });
    answeringCodex(join(installed, 'codex'), 'installed', marks);
    if (place === PLACES[2]) writeFileSync(join(layout.archonHome, 'config.yaml'), `assistants:\n  codex:\n    codexBinaryPath: ${join(installed, 'codex')}\n`);
    const repo = join(tempDir(), 'repo');
    mkdirSync(join(repo, '.archon', 'workflows'), { recursive: true });
    writeFileSync(join(repo, '.archon', 'workflows', 'review.yaml'), 'name: review\ndescription: One step of Codex.\nnodes:\n  - id: step\n    provider: codex\n    model: example\n    prompt: Say hello.\n');
    await initRepo(repo);
    const program = join(layout.current, 'archon', 'archon');
    const archon = new Archon({ program, home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) });
    /** Does `work` in the shell of that developer, and returns what was started and asked. */
    const during = async (work: () => Promise<unknown>) => {
      const before = Object.fromEntries(['HOME', ...Object.keys(KEYS)].map(name => [name, process.env[name]]));
      rmSync(marks, { force: true });
      Object.assign(process.env, KEYS, { HOME: user });
      try {
        await work();
      } finally {
        for (const [name, value] of Object.entries(before)) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }
      return existsSync(marks) ? readFileSync(marks, 'utf8').trim().split('\n') : [];
    };
    return { layout, repo, program, archon, during };
  }
  /** The programs that were started, by what they wrote. */
  const started = (lines: string[]) => [...new Set(lines.filter(line => line.includes(' ')))];
  const own = (home: string, version: string) => `${version} agent-step --agent codex --home ${join(home, 'bin')}/.. -- app-server`;

  test.each(PLACES)("the factory's, also after an update, without a key of the developer, and not the one %s", async place => {
    const { layout, repo, archon, during } = await machine(place);
    for (const version of ['1.0.0', '1.1.0']) {
      activate(layout, version);
      let output = '';
      const lines = await during(async () => {
        const { code, stdout, stderr } = await archon.run(args(repo));
        output = `${code}\n${stdout}${stderr}`;
      });
      expect({ output, started: started(lines) }).toEqual({ output: expect.stringMatching(/^0\n/), started: [own(layout.home, version)] });
      expect(lines).toContain('turn/start');
      expect(lines).not.toContain('account/login/start');
    }
  });

  test.each(PLACES)("control: without the factory's setting it starts the one %s, and it hands over a key it is given", async place => {
    const { layout, repo, program, archon, during } = await machine(place);
    const run = async (env: Record<string, string>) => {
      const { code, stdout, stderr } = await exec(program, args(repo), { cwd: layout.launch, env, timeoutMs: 60_000 });
      if (code !== 0) throw new Error(stdout + stderr);
    };
    const without = await during(() => {
      const { CODEX_BIN_PATH, ...env } = archon.environment();
      expect(CODEX_BIN_PATH).toBe(codexProgram(layout));
      return run(env);
    });
    expect(started(without)).toEqual(['installed app-server']);
    expect(without).toContain('turn/start');
    expect(await during(() => run({ ...archon.environment(), CODEX_API_KEY: KEYS.CODEX_API_KEY }))).toContain('account/login/start');
  });

  test("a settings file in Archon's data that names another: nothing is started, and the message names both", async () => {
    const { layout, repo, archon, during } = await machine(PLACES[0]);
    const settings = join(layout.archonHome, '.env');
    writeFileSync(settings, 'CODEX_BIN_PATH=/made/up/codex\n');
    const lines = await during(async () => await expect(archon.run(args(repo))).rejects.toThrow(`${settings} sets CODEX_BIN_PATH, which`));
    expect(lines).toEqual([]);
  });
});

// The package leaves the server out, so this takes it from the build. Nothing of the factory starts it yet.
test('Archon\'s server, with the environment of the factory, answers on this machine only', async () => {
  const others = Object.values(networkInterfaces()).flat().filter(address => address?.family === 'IPv4' && !address.internal).map(address => address!.address);
  if (others.length === 0) throw new Error('This test needs a machine that is connected to a network');
  const [home, launch, tmp] = [tempDir(), tempDir(), tempDir()];
  await initRepo(launch);
  const env = new Archon({ program: '', home, launch, tmp, claude: '/not/used' }).environment();
  const unused = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const { port } = unused;
  await unused.stop(true);
  const server = Bun.spawn([join(work, 'programs', serverFile()), '--cli-version', PINS.archon.version, '--port', String(port), '--no-wake'], {
    cwd: launch,
    env: { ...env, ARCHON_CLI_COMMAND: JSON.stringify([join(unpacked, 'archon', 'archon')]) },
    stdout: Bun.file(join(tmp, 'output')),
    stderr: Bun.file(join(tmp, 'errors')),
  });
  const answers = (host: string) => fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(2_000) }).then(({ status }) => status, (error: { code?: string }) => error.code);
  try {
    const deadline = Date.now() + 60_000;
    while ((await answers('127.0.0.1')) !== 200) {
      if (server.exitCode !== null || Date.now() > deadline) {
        throw new Error(`The server did not start.\n${readFileSync(join(tmp, 'output'), 'utf8')}${readFileSync(join(tmp, 'errors'), 'utf8')}`);
      }
      await Bun.sleep(100);
    }
    for (const address of others) expect({ address, answer: await answers(address) }).toEqual({ address, answer: 'ECONNREFUSED' });
  } finally {
    server.kill('SIGKILL');
    await server.exited;
  }
});

test('the packaged Archon lists its providers for Claude and Codex, with its own version', async () => {
  const [home, launch, tmp] = [tempDir(), tempDir(), tempDir()];
  await initRepo(launch);
  symlinkSync(join(unpacked, 'archon', 'plugins'), join(home, 'plugins'));
  const { code, stdout } = await new Archon({ program: join(unpacked, 'archon', 'archon'), home, launch, tmp, claude: '/not/used' }).run(['plugin', 'list']);
  expect(code).toBe(0);
  expect(stdout.trim().split('\n').map(line => line.split(/\s+/).slice(0, 4)).sort()).toEqual(
    ['claude', 'codex'].map(name => [`coleam00/Archon/plugins/provider-${name}`, 'provider', `v${PINS.archon.version}`, PINS.archon.commit.slice(0, 12)])
  );
});

describe('a provider that does not match', () => {
  test.each(AGENTS)('fails the smoke test, for %s', async agent => {
    const release = tempDir();
    cpSync(join(unpacked, 'archon'), join(release, 'archon'), { recursive: true });
    const receipt = join(release, `archon/plugins/installed/coleam00/Archon/plugins/provider-${agent}/receipt.json`);
    const text = readFileSync(receipt, 'utf8');
    const changed = text.replaceAll(`"version": "${PINS.archon.version}"`, '"version": "0.19.0"');
    expect(changed).not.toBe(text);
    writeFileSync(receipt, changed);
    const checks = SMOKE_CHECKS.filter(check => check.name.endsWith(' provider'));
    expect(checks).toHaveLength(2);
    const report = await runSmokeTest({ manifest, release, scratch: tempDir() }, checks);
    // The other one still passes, so the check is about its own provider.
    const own = { claude: 'Claude provider', codex: 'Codex provider' }[agent];
    expect(report.checks.map(({ name, ok }) => [name, ok])).toEqual(checks.map(({ name }) => [name, name !== own]));
    expect(report.checks.find(check => !check.ok)?.output).toContain('0.19.0');
  });

  test('fails the build of the package', async () => {
    const out = join(tempDir(), 'package.tar.gz');
    const archon = { ...PINS.archon, version: '0.20.0-wozka.other' };
    const packing = packArchon({ work, checkout: join(work, 'archon'), programs: join(work, 'programs'), out, archon });
    await expect(packing).rejects.toThrow('failed with exit code');
    expect(existsSync(out)).toBe(false);
  });

  // The package of this suite was built from the same programs, with the right one in this place.
  test('fails the build of the package when only the one for Codex is another program', async () => {
    const [out, programs] = [join(tempDir(), 'package.tar.gz'), tempDir()];
    for (const [name, from] of [[archonFile(), archonFile()], [providerFile('claude'), providerFile('claude')], [providerFile('codex'), providerFile('claude')]] as const) {
      symlinkSync(join(work, 'programs', from), join(programs, name));
    }
    await expect(packArchon({ work, checkout: join(work, 'archon'), programs, out })).rejects.toThrow('failed with exit code');
    expect(existsSync(out)).toBe(false);
  });
});
