// Tests with the real Archon. They need the work folder and the package of `bun run build:archon`:
//   WOZKA_E2E_WORK=<folder> WOZKA_E2E_PACKAGE=<file.tar.gz> bun run test:e2e
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { delimiter, join } from 'node:path';
import { packArchon } from '../scripts/build-archon.ts';
import { buildFactory } from '../scripts/build-factory.ts';
import { buildRelease } from '../scripts/build-release.ts';
import { PINS } from '../scripts/pins.ts';
import { Archon } from '../src/archon.ts';
import { exec } from '../src/exec.ts';
import { initRepo, layoutOf } from '../src/layout.ts';
import type { Manifest } from '../src/manifest.ts';
import { runSmokeTest, SMOKE_CHECKS, type SmokeReport } from '../src/smoke-test.ts';
import { copyStore, openStore } from '../src/state/store.ts';
import { findTicket, recordTicket } from '../src/state/tickets.ts';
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
    expect(await startFactory(join(first, 'wozka-darwin-arm64'))).toEqual({ envRead: false, preloadRan: false });
  });

  test('control: a factory built without the two switches reads both', async () => {
    const program = join(tempDir(), 'wozka');
    await buildFactory(manifest, program, ['--compile-autoload-dotenv', '--compile-autoload-bunfig']);
    expect(await startFactory(program)).toEqual({ envRead: true, preloadRan: true });
  });

  test('Archon and its Claude provider', async () => {
    for (const program of ['archon/archon', 'archon/plugins/archon-provider-claude']) {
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
    const archon = new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp });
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
    const copy = join(tempDir(), 'state.db');
    copyStore(layout.state, copy);
    const tested = await asUser(user, join(home, 'bin', 'wozka'), ['smoke-test', '--scratch', tempDir(), '--state', copy], shell, folder);
    expect((JSON.parse(tested.stdout) as SmokeReport).checks).toContainEqual({ name: 'state store', ok: true, durationMs: expect.any(Number) });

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

// The package leaves the server out, so this takes it from the build. Nothing of the factory starts it yet.
test('Archon\'s server, with the environment of the factory, answers on this machine only', async () => {
  const others = Object.values(networkInterfaces()).flat().filter(address => address?.family === 'IPv4' && !address.internal).map(address => address!.address);
  if (others.length === 0) throw new Error('This test needs a machine that is connected to a network');
  const [home, launch, tmp] = [tempDir(), tempDir(), tempDir()];
  await initRepo(launch);
  const env = new Archon({ program: '', home, launch, tmp }).environment();
  const unused = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
  const { port } = unused;
  await unused.stop(true);
  const server = Bun.spawn([join(work, 'programs', 'archon-server-darwin-arm64'), '--cli-version', PINS.archon.version, '--port', String(port), '--no-wake'], {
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

describe('a provider that does not match', () => {
  test('fails the smoke test', async () => {
    const release = tempDir();
    cpSync(join(unpacked, 'archon'), join(release, 'archon'), { recursive: true });
    const receipt = join(release, 'archon/plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
    const text = readFileSync(receipt, 'utf8');
    const changed = text.replaceAll(`"version": "${PINS.archon.version}"`, '"version": "0.19.0"');
    expect(changed).not.toBe(text);
    writeFileSync(receipt, changed);
    const checks = SMOKE_CHECKS.filter(check => check.name === 'Claude provider');
    const report = await runSmokeTest({ manifest, release, scratch: tempDir() }, checks);
    expect(report.checks).toMatchObject([{ ok: false, output: expect.stringContaining('0.19.0') }]);
  });

  test('fails the build of the package', async () => {
    const out = join(tempDir(), 'package.tar.gz');
    const archon = { ...PINS.archon, version: '0.20.0-wozka.other' };
    const packing = packArchon({ work, checkout: join(work, 'archon'), programs: join(work, 'programs'), out, archon });
    await expect(packing).rejects.toThrow('failed with exit code');
    expect(existsSync(out)).toBe(false);
  });
});
