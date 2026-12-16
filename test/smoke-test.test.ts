import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layoutOf } from '../src/layout.ts';
import { runSmokeTest, type SmokeCheck, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { openTickets, recordTicket } from '../src/state/tickets.ts';
import { SMOKE_TEST_TIMEOUT_MS } from '../src/transition.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';
import { fillStandIn, type StandIn } from './releases.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(30_000);

function releaseWith(options: StandIn = {}, factory = '1.0.0') {
  const manifest = exampleManifest();
  const release = tempDir();
  fillStandIn(release, manifest.archon.version, manifest.archon.commit, options);
  writeProgram(join(release, 'wozka'), `#!/bin/sh\necho '${JSON.stringify({ manifest: exampleManifest(factory) })}'\n`);
  return { manifest, release, scratch: tempDir() };
}

const IN_A_SANDBOX = ['sandbox isolation', 'sandbox network', 'sandbox host access', 'sandbox connectors', 'sandbox SSH agent'];
const failed = (report: Awaited<ReturnType<typeof runSmokeTest>>) => report.checks.filter(check => !check.ok).map(check => check.name);

test('a good release passes every check', async () => {
  const report = await runSmokeTest(releaseWith());
  expect(report).toMatchObject({ ok: true });
  expect(report.checks.map(check => check.name)).toEqual(['versions', 'telemetry is off', 'Claude provider', 'host step', 'state store', ...IN_A_SANDBOX]);
});

test.each([
  ['telemetry is off', { telemetry: 'enabled' }],
  ['Claude provider', { provider: '0.0.1' }],
  ['host step', { break: 'step' }],
] as [string, StandIn][])('"%s" fails, and the later checks still run', async (name, options) => {
  const report = await runSmokeTest(releaseWith(options));
  expect(report.ok).toBe(false);
  expect(failed(report)).toEqual([name]);
  expect(report.checks).toHaveLength(5 + IN_A_SANDBOX.length);
  expect(report.checks.find(check => !check.ok)?.output).not.toBe('');
});

test('a factory or an Archon of another version fails', async () => {
  expect(failed(await runSmokeTest(releaseWith({}, '1.0.1')))).toEqual(['versions']);
  const options = releaseWith();
  options.manifest.archon.commit = 'c'.repeat(40);
  expect(failed(await runSmokeTest(options))).toEqual(['versions']);
});

test('output that cannot be read fails the check', async () => {
  const options = releaseWith();
  writeProgram(join(options.release, 'archon', 'archon'), '#!/bin/sh\necho "Nothing you know"\n');
  expect(failed(await runSmokeTest(options))).toEqual(['versions', 'telemetry is off', 'Claude provider', 'host step']);
});

test('a check that takes too long fails, and what it started is ended', async () => {
  const options = releaseWith();
  const marker = join(options.scratch, 'survived');
  writeProgram(join(options.release, 'archon', 'archon'), `#!/bin/sh\nsleep 1\ntouch '${marker}'\n`);
  const slow: SmokeCheck = {
    name: 'slow',
    timeoutMs: 200,
    async run({ archon }) {
      await (await archon('home')).run(['version']);
    },
  };
  const report = await runSmokeTest(options, [slow]);
  expect(report.checks[0]).toMatchObject({ ok: false, output: 'No result within 0.2 seconds' });
  await Bun.sleep(1200);
  expect(existsSync(marker)).toBe(false);
});

describe('the check of the state store', () => {
  const check = SMOKE_CHECKS.filter(({ name }) => name === 'state store');
  const ticket = { tracker: 'github.com/acme/webshop', key: '12' };

  test('passes without a store, and makes one in the scratch folder only', async () => {
    const options = releaseWith();
    expect(await runSmokeTest(options, check)).toMatchObject({ ok: true, checks: [{ name: 'state store', ok: true }] });
    expect(readdirSync(options.scratch)).toEqual(['state.db']);
  });

  test('passes with a copy, and keeps what it holds', async () => {
    const layout = layoutOf(tempDir());
    const before = recordTicket(openStore(layout), ticket);
    const options = releaseWith();
    expect(await runSmokeTest({ ...options, state: layout.state }, check)).toMatchObject({ ok: true });
    expect(readdirSync(options.scratch)).toEqual([]);
    expect(openTickets(openStore(layout))).toEqual([before]);
  });

  test('fails when the copy is damaged or of a newer version', async () => {
    const layout = layoutOf(tempDir());
    openStore(layout, { steps: [...STEPS, 'CREATE TABLE extra (id INTEGER) STRICT'] }).close();
    const newer = await runSmokeTest({ ...releaseWith(), state: layout.state }, check);
    expect(newer.checks).toMatchObject([{ ok: false, output: expect.stringContaining('newer version of the factory') }]);
    writeFileSync(layout.state, 'This is not a database. '.repeat(500));
    const damaged = await runSmokeTest({ ...releaseWith(), state: layout.state }, check);
    expect(damaged.checks).toMatchObject([{ ok: false, output: expect.stringContaining('is damaged') }]);
  });
});

describe('checks in a sandbox', () => {
  // The stand-in isolates nothing. These tests show what the check makes of an answer, not what a sandbox does.
  const all = SMOKE_CHECKS.filter(check => check.needsSandbox);
  const isolation = all.filter(check => check.name === 'sandbox isolation');
  async function runWith(options: SbxStandIn, checks: readonly SmokeCheck[] = all) {
    const { program, sandboxes, calls } = standInSbx(options);
    const report = await runSmokeTest({ ...releaseWith(), sbx: program }, checks);
    return { report, calls: calls(), left: await sandboxes() };
  }

  test('pass when nothing gets out', async () => {
    const { report, left } = await runWith({});
    expect(report).toMatchObject({ ok: true, checks: IN_A_SANDBOX.map(name => ({ name, ok: true })) });
    for (const check of report.checks) expect(check).not.toHaveProperty('skipped');
    expect(left).toEqual([]);
  });

  test.each([
    ['sandbox isolation', 'the file outside can be read', { leaks: 'files' }, 'could read a file outside the folder'],
    ['sandbox isolation', 'only the first command does not run', { break: 'first exec' }, 'nothing was tested'],
    ['sandbox network', 'the site answers', { leaks: 'network' }, 'could reach https://example.com/, example.com:443'],
    ['sandbox network', 'the site answers only without the proxy', { leaks: 'direct' }, 'could reach https://example.com/'],
    ['sandbox network', 'the address answers', { leaks: 'address' }, 'could reach http://1.1.1.1/, 1.1.1.1:80'],
    ['sandbox host access', 'a server on the host answers', { leaks: 'host' }, 'could reach a server on this machine'],
    ['sandbox connectors', 'their address answers', { leaks: 'connectors' }, 'could reach https://mcp-proxy.anthropic.com/'],
    ['sandbox SSH agent', 'an agent shows a key', { leaks: 'agent' }, 'could reach an SSH agent'],
    ['sandbox SSH agent', 'an agent without keys answers', { leaks: 'empty agent' }, 'could reach an SSH agent'],
    ['sandbox SSH agent', 'the program that asks does not run', { break: 'ssh-add' }, 'nothing was tested'],
  ] as [string, string, SbxStandIn, string][])('"%s" alone fails when %s', async (name, _, options, message) => {
    const { report, left } = await runWith(options);
    expect(failed(report)).toEqual([name]);
    expect(report.checks.find(check => !check.ok)?.output).toContain(message);
    expect(left).toEqual([]);
  });

  test.each([
    ['nothing runs in the sandbox', { break: 'exec' }, IN_A_SANDBOX],
    ['the program that connects does not run', { break: 'curl' }, ['sandbox network', 'sandbox host access', 'sandbox connectors']],
  ] as [string, SbxStandIn, string[]][])('fail when %s', async (_, options, names) => {
    const { report } = await runWith(options);
    expect(failed(report)).toEqual(names);
    for (const { ok, output } of report.checks) if (!ok) expect(output).toMatch(/nothing was tested|was not tested/);
  });

  test('do not use a sandbox without the block, and fail', async () => {
    const { report, calls, left } = await runWith({ break: 'block' });
    expect(failed(report)).toEqual(['sandbox defaults']);
    expect(report.checks[0]?.output).toContain('does not list the block');
    expect(report.checks.slice(1).map(({ name, skipped }) => [name, skipped])).toEqual(IN_A_SANDBOX.map(name => [name, 'The sandbox for it was not closed.']));
    expect(calls.filter(call => call.startsWith('exec'))).toEqual([]);
    expect(left).toEqual([]);
  });

  test('use a sandbox with the block also when sbx lists a rule the factory does not know', async () => {
    const { report } = await runWith({ rules: [machineRule(['example.com'], { decision: 'ask' })] });
    expect(report.checks.filter(check => !check.ok || check.skipped !== undefined)).toEqual([]);
  });

  test('run as well on a machine where a default does not hold, and only read its rules and settings', async () => {
    const { report, calls } = await runWith({ rules: [machineRule(['**'])], settings: { 'telemetry.disabled': false } });
    expect(report.checks.filter(check => !check.ok || check.skipped !== undefined)).toEqual([]);
    const others = calls.filter(call => !/^(create|exec|rm|diagnose|ls) /.test(call)).map(call => call.replace(/wozka-check-\w+/, '<name>'));
    expect(new Set(others)).toEqual(new Set(['policy ls <name> --json', 'policy log <name> --json --limit 0']));
  });

  test('leave no server behind on the host', async () => {
    const serve = Bun.serve;
    const ports: number[] = [];
    Bun.serve = ((options: Parameters<typeof serve>[0]) => {
      const server = serve(options);
      ports.push(server.port!);
      return server;
    }) as typeof serve;
    try {
      await runWith({ leaks: 'host' });
    } finally {
      Bun.serve = serve;
    }
    expect(ports).toHaveLength(1);
    await expect(fetch(`http://127.0.0.1:${ports[0]}/`)).rejects.toThrow();
  });

  test.each([
    ['its service is stopped', { service: 'unavailable' }, 'not reachable'],
    ['nobody is signed in', { signedIn: false }, 'not signed in'],
    ['no sandbox can be made', { break: 'create' }, 'the image could not be downloaded'],
  ] as [string, SbxStandIn, string][])('are skipped, with the reason, when %s', async (_, options, reason) => {
    const { report, left } = await runWith(options);
    expect(report).toMatchObject({ ok: true, checks: IN_A_SANDBOX.map(name => ({ name, ok: true, skipped: expect.stringContaining(reason) })) });
    expect(left).toEqual([]);
  });

  test('are skipped when the caller names no sbx, as an older factory does', async () => {
    const report = await runSmokeTest(releaseWith(), isolation);
    expect(report).toMatchObject({ ok: true, checks: [{ ok: true, skipped: 'sbx was not found.' }] });
  });

  test('share one sandbox, which is gone also after one that takes too long', async () => {
    const names: string[] = [];
    const check = (name: string, command: string[], timeoutMs: number): SmokeCheck => ({
      name,
      timeoutMs,
      needsSandbox: true,
      async run({ sandbox, signal }) {
        names.push(sandbox().name);
        await sandbox().exec(command, 30_000, signal);
      },
    });
    const { report, left } = await runWith({}, [check('quick', ['true'], 20_000), check('slow', ['sleep', '20'], 1_000)]);
    expect(report.checks.map(({ name, ok }) => [name, ok])).toEqual([['quick', true], ['slow', false]]);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(1);
    expect(left).toEqual([]);
  });

  test('report a sandbox that could not be removed as a failure', async () => {
    const { report, left } = await runWith({ break: 'rm' });
    expect(report.ok).toBe(false);
    expect(report.checks.at(-1)).toMatchObject({ name: 'sandbox removed', ok: false, output: expect.stringContaining(`sbx rm --force ${left[0]}`) });
  });

  test('have to say that they need one', async () => {
    const check: SmokeCheck = { name: 'forgot', timeoutMs: 1_000, run: async ({ sandbox }) => void sandbox() };
    const { report } = await runWith({}, [check]);
    expect(report.checks[0]?.output).toContain('needsSandbox');
  });
});

test('every check has a name of its own and a time limit', () => {
  expect(new Set(SMOKE_CHECKS.map(check => check.name)).size).toBe(SMOKE_CHECKS.length);
  for (const check of SMOKE_CHECKS) expect(check.timeoutMs).toBeGreaterThan(0);
});

test('the limit for the whole test is above those of all checks, and of making, checking and removing a sandbox', () => {
  const checks = SMOKE_CHECKS.reduce((sum, check) => sum + check.timeoutMs, 0);
  const sandbox = 120_000 + 4 * 30_000;
  expect(SMOKE_TEST_TIMEOUT_MS).toBeGreaterThan(checks + sandbox);
});

test('the example in docs/smoke-test.md works as written', async () => {
  const root = join(import.meta.dir, '..');
  const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'smoke-test.md'), 'utf8'))?.[1];
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, code!.replace('../src/', `${root}/src/`));
  const { example } = (await import(file)) as { example: SmokeCheck };
  expect(await runSmokeTest(releaseWith(), [example])).toMatchObject({ ok: true, checks: [{ name: 'run list', ok: true }] });
});
