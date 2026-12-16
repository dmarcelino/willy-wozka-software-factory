import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSmokeTest, type SmokeCheck, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';
import { fillStandIn, type StandIn } from './releases.ts';
import { type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(30_000);

function releaseWith(options: StandIn = {}, factory = '1.0.0') {
  const manifest = exampleManifest();
  const release = tempDir();
  fillStandIn(release, manifest.archon.version, manifest.archon.commit, options);
  writeProgram(join(release, 'wozka'), `#!/bin/sh\necho '${JSON.stringify({ manifest: exampleManifest(factory) })}'\n`);
  return { manifest, release, scratch: tempDir() };
}

const failed = (report: Awaited<ReturnType<typeof runSmokeTest>>) => report.checks.filter(check => !check.ok).map(check => check.name);

test('a good release passes every check', async () => {
  const report = await runSmokeTest(releaseWith());
  expect(report).toMatchObject({ ok: true });
  expect(report.checks.map(check => check.name)).toEqual(['versions', 'telemetry is off', 'Claude provider', 'host step', 'sandbox isolation']);
});

test.each([
  ['telemetry is off', { telemetry: 'enabled' }],
  ['Claude provider', { provider: '0.0.1' }],
  ['host step', { break: 'step' }],
] as [string, StandIn][])('"%s" fails, and the later checks still run', async (name, options) => {
  const report = await runSmokeTest(releaseWith(options));
  expect(report.ok).toBe(false);
  expect(failed(report)).toEqual([name]);
  expect(report.checks).toHaveLength(5);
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

describe('checks in a sandbox', () => {
  // The stand-in isolates nothing. These tests show what the check makes of an answer, not what a sandbox does.
  const isolation = SMOKE_CHECKS.filter(check => check.needsSandbox);
  async function runWith(options: SbxStandIn, checks: readonly SmokeCheck[] = isolation) {
    const { program, sandboxes } = standInSbx(options);
    const report = await runSmokeTest({ ...releaseWith(), sbx: program }, checks);
    return { report, left: await sandboxes() };
  }

  test('pass when only the file in the folder can be read', async () => {
    const { report, left } = await runWith({});
    expect(report).toMatchObject({ ok: true, checks: [{ name: 'sandbox isolation', ok: true }] });
    expect(report.checks[0]).not.toHaveProperty('skipped');
    expect(left).toEqual([]);
  });

  test.each([
    ['the file outside can be read', { leaks: true }, 'could read a file outside the folder'],
    ['the file inside cannot be read either', { break: 'exec' }, 'nothing was tested'],
    ['only the first command does not run', { break: 'first exec' }, 'nothing was tested'],
  ] as [string, SbxStandIn, string][])('fail when %s', async (_, options, message) => {
    const { report, left } = await runWith(options);
    expect(report).toMatchObject({ ok: false, checks: [{ name: 'sandbox isolation', ok: false, output: expect.stringContaining(message) }] });
    expect(left).toEqual([]);
  });

  test.each([
    ['its service is stopped', { service: 'unavailable' }, 'not reachable'],
    ['nobody is signed in', { signedIn: false }, 'not signed in'],
    ['no sandbox can be made', { break: 'create' }, 'the image could not be downloaded'],
  ] as [string, SbxStandIn, string][])('are skipped, with the reason, when %s', async (_, options, reason) => {
    const { report, left } = await runWith(options);
    expect(report).toMatchObject({ ok: true, checks: [{ name: 'sandbox isolation', ok: true, skipped: expect.stringContaining(reason) }] });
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

test('the example in docs/smoke-test.md works as written', async () => {
  const root = join(import.meta.dir, '..');
  const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'smoke-test.md'), 'utf8'))?.[1];
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, code!.replace('../src/', `${root}/src/`));
  const { example } = (await import(file)) as { example: SmokeCheck };
  expect(await runSmokeTest(releaseWith(), [example])).toMatchObject({ ok: true, checks: [{ name: 'run list', ok: true }] });
});
