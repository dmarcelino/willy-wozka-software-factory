import { expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSmokeTest, type SmokeCheck, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';
import { fillStandIn, type StandIn } from './releases.ts';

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
  expect(report.checks.map(check => check.name)).toEqual(['versions', 'telemetry is off', 'Claude provider', 'host step']);
});

test.each([
  ['telemetry is off', { telemetry: 'enabled' }],
  ['Claude provider', { provider: '0.0.1' }],
  ['host step', { break: 'step' }],
] as [string, StandIn][])('"%s" fails, and the later checks still run', async (name, options) => {
  const report = await runSmokeTest(releaseWith(options));
  expect(report.ok).toBe(false);
  expect(failed(report)).toEqual([name]);
  expect(report.checks).toHaveLength(4);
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
