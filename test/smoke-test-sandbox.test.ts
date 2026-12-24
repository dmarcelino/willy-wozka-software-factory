// The checks of the smoke test in a sandbox. A file beside test/smoke-test.test.ts, so that neither takes too long.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { join } from 'node:path';
import { runSmokeTest, type SmokeCheck, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';
import { fillStandIn, type StandIn } from './releases.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(30_000);

function releaseWith(options: StandIn = {}, factory = '1.0.0') {
  const manifest = exampleManifest();
  const release = tempDir();
  fillStandIn(release, manifest.archon.version, manifest.archon.commit, options);
  const main = join(import.meta.dir, '..', 'src', 'main.ts');
  writeProgram(join(release, 'wozka'), `#!/bin/sh\n[ "$1" = agent-step ] && exec '${process.execPath}' --no-env-file '${main}' "$@"\necho '${JSON.stringify({ manifest: exampleManifest(factory) })}'\n`);
  return { manifest, release, scratch: tempDir() };
}

const IN_A_SANDBOX = ['sandbox isolation', 'sandbox network', 'sandbox host access', 'sandbox connectors', 'sandbox SSH agent'];
const failed = (report: Awaited<ReturnType<typeof runSmokeTest>>) => report.checks.filter(check => !check.ok).map(check => check.name);

describe('checks in a sandbox', () => {
  // The stand-in isolates nothing. These tests show what the check makes of an answer, not what a sandbox does.
  const all = SMOKE_CHECKS.filter(check => check.needsSandbox === true);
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
