// Installs a release on this machine, in a scratch folder, and expects every check to run: docs/releasing.md.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { exec } from '../src/exec.ts';
import { sessionOf } from '../src/platform.ts';
import { SMOKE_CHECKS, type SmokeReport } from '../src/smoke-test.ts';
import { tempDir } from '../test/helpers.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(10 * 60_000);

const release = process.env.WOZKA_SANDBOX_RELEASE ?? '';
if (!isAbsolute(release) || !existsSync(join(release, 'install.sh'))) {
  throw new Error('The sandbox suite cannot run. Set WOZKA_SANDBOX_RELEASE to the full path of a folder with the files of a release');
}
const sbx = await readySbx();

test('the release installs, and every check runs, also the ones in a sandbox', async () => {
  const before = await sandboxNames(sbx);
  const home = join(tempDir(), 'factory');
  // The real HOME, because sbx keeps its service and its sign-in there, on Linux with the folders of the session. The
  // factory goes into WOZKA_HOME.
  const env = { ...sessionOf(process.env), HOME: process.env.HOME!, PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${dirname(sbx)}`, WOZKA_HOME: home, WOZKA_RELEASE_URL: release };
  const installed = await exec('/bin/bash', [join(release, 'install.sh')], { cwd: tempDir(), env, timeoutMs: 9 * 60_000 });
  expect(installed.stderr).not.toContain('did not run');
  expect(installed.stderr).not.toContain('Error');
  expect(installed.code).toBe(0);

  // Again, for the report: an installation says nothing about checks that passed.
  const args = ['smoke-test', '--scratch', tempDir(), '--sbx', sbx];
  const { stdout } = await exec(join(home, 'bin', 'wozka'), args, { cwd: tempDir(), env, timeoutMs: 9 * 60_000 });
  const report = JSON.parse(stdout) as SmokeReport;
  expect(report.checks.filter(check => !check.ok || check.skipped !== undefined)).toEqual([]);
  expect(report.checks.map(({ name }) => name)).toEqual(expect.arrayContaining(SMOKE_CHECKS.filter(check => check.needsSandbox).map(check => check.name)));
  expect(await sandboxNames(sbx)).toEqual(before);
});
