// `wozka update` with the checks that need a sandbox, with a stand-in for sbx. The rest of an update is in
// test/update.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckSandbox } from '../src/check-sandbox.ts';
import { TicketPlace } from '../src/sandbox/smoke-checks.ts';
import { runSbx } from '../src/sbx.ts';
import { tempDir } from './helpers.ts';
import { drive, release, stateOf, updateTo, userWithV1, versionOf, withReleases, wozka } from './install-at.ts';
import { asUser, systemPath } from './releases.ts';
import { machineRule, type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(60_000);
withReleases();

describe('wozka update with checks in a sandbox', () => {
  const updateWith = (user: string, sbx: { dir: string }) =>
    asUser(user, join(user, '.wozka', 'bin', 'wozka'), ['update', '--from', release('v2')], { PATH: `${systemPath()}:${sbx.dir}` });

  test('they run with the sbx on the PATH of the user, and no warning is shown', async () => {
    const { user } = userWithV1();
    const sbx = standInSbx();
    const result = await updateWith(user, sbx);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(await sbx.sandboxes()).toEqual([]);
  });

  test('a file that can be read from the sandbox stops the update', async () => {
    const { user, home } = userWithV1();
    const before = stateOf(home);
    const result = await updateWith(user, standInSbx({ leaks: 'files' }));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Check "sandbox isolation" failed');
    expect(stateOf(home)).toEqual(before);
  });

  test.each([
    ['the telemetry of the service is on', { settings: { 'telemetry.disabled': false } }, ['will not start on this machine', 'sbx settings set telemetry.disabled true'], true],
    ['every site is allowed', { rules: [machineRule(['**'])] }, ['will not start on this machine', 'sbx policy rm network --id 0000-example'], true],
    ['names with a wildcard are allowed', { rules: [machineRule(['*.example.com'])] }, ['*.example.com', 'Nothing has to be changed'], false],
  ] as [string, SbxStandIn, string[], boolean][])('when %s, the update goes on with one warning about it', async (_, options, shown, stops) => {
    const { user } = userWithV1();
    const result = await updateWith(user, standInSbx(options));
    expect(result.code).toBe(0);
    for (const text of shown) expect(result.stderr).toContain(text);
    const warnings = result.stderr.match(/^Warning: .*/gm) ?? [];
    const skipped = warnings.filter(line => line.includes('did not run'));
    // No sandbox for a ticket can be made there, so the two checks with one name themselves.
    expect(skipped.map(line => /the check "(.*?)"/.exec(line)?.[1])).toEqual(stops ? ['agent step', 'ticket sandbox'] : []);
    expect(warnings).toHaveLength(skipped.length + 1);
    expect(await versionOf(user)).toBe('2.0.0');
  });

  test('when sbx is not ready, nothing is said about its settings', async () => {
    const { user } = userWithV1();
    const sbx = standInSbx({ service: 'unavailable', settings: { 'telemetry.disabled': false } });
    const result = await updateWith(user, sbx);
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain('will not start');
    expect(sbx.calls().filter(call => /^(policy|settings)/.test(call))).toEqual([]);
  });

  test.each([
    ['its service is stopped', { service: 'unavailable' }, 'sbx is not ready. Daemon: not reachable.'],
    ['no sandbox can be made', { break: 'create' }, 'the image could not be downloaded'],
  ] as [string, SbxStandIn, string][])('when %s, the update goes on and names what did not run', async (_, options, reason) => {
    const { user } = userWithV1();
    const result = await updateWith(user, standInSbx(options));
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Warning: the check "sandbox isolation" did not run. ');
    expect(result.stderr).toContain(reason);
    expect(await versionOf(user)).toBe('2.0.0');
  });

  test('without sbx too', async () => {
    const { user } = userWithV1();
    const result = await updateTo(user, 'v2');
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Warning: the check "sandbox isolation" did not run. sbx was not found.');
  });

  describe('when the update is killed while its sandbox exists', () => {
    /** Kills an update during its smoke test, and makes the sandbox that the test would have had by then. */
    async function killedWith(sbx: { dir: string; program: string }, kind: 'plain' | 'ticket' = 'plain') {
      const { user, home } = userWithV1();
      await drive('update', home, release('v2'), 'testing', `${systemPath()}:${sbx.dir}`);
      const { sandbox } = JSON.parse(readFileSync(join(home, 'update.json'), 'utf8')) as { sandbox: string };
      if (kind === 'plain') await CheckSandbox.make(sbx.program, join(tempDir(), 'folder'), sandbox);
      else await TicketPlace.make({ sbx: sbx.program, scratch: tempDir(), release: tempDir(), name: sandbox, signal: new AbortController().signal });
      await runSbx(sbx.program, ['create', 'shell', tempDir(), '--name', 'of-the-developer']);
      return { user, sandbox };
    }

    test.each(['plain', 'ticket'] as const)('the next update removes it, and no other: %s', async kind => {
      const sbx = standInSbx();
      const { user, sandbox } = await killedWith(sbx, kind);
      expect(await sbx.sandboxes()).toEqual(['of-the-developer', sandbox]);
      expect(await updateWith(user, sbx)).toMatchObject({ code: 0, stderr: '' });
      expect(await sbx.sandboxes()).toEqual(['of-the-developer']);
    });

    test('the next update names it when sbx is not ready, and goes on', async () => {
      const { user, sandbox } = await killedWith(standInSbx());
      const next = await updateWith(user, standInSbx({ service: 'unavailable' }));
      expect(next.code).toBe(0);
      expect(next.stderr).toContain(`Remove it with: sbx rm --force ${sandbox}`);
      expect(await versionOf(user)).toBe('2.0.0');
    });
  });

  test('a smoke test started by an older factory, which names no sbx, can pass', async () => {
    const { user } = userWithV1();
    const result = await wozka(user, 'smoke-test', '--scratch', tempDir());
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).checks.at(-1)).toMatchObject({ name: 'ticket sandbox', skipped: 'sbx was not found.' });
  });
});
