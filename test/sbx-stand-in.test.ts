import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { CheckSandbox, checkSandboxName, sbxProblem } from '../src/check-sandbox.ts';
import { exec } from '../src/exec.ts';
import { findSbx, runSbx } from '../src/sbx.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { sbxContract } from './sbx-contract.ts';
import { standInSbx } from './stand-ins.ts';

setDefaultTimeout(60_000);

sbxContract(standInSbx().program);

describe('the stand-in refuses what it does not imitate', () => {
  test.each([
    [['policy', 'reset'], 'policy'],
    [['create', 'claude', '/'], 'claude'],
    [['create', 'shell', '/', '--name', 'x', '--clone'], '--clone'],
    [['exec', '--user', 'root', 'x', 'true'], '--user'],
    [['rm', '--all', '--force'], '--all'],
  ] as [string[], string][])('%p', async (args, named) => {
    const { code, stderr } = await runSbx(standInSbx().program, args);
    expect(code).toBe(1);
    expect(stderr).toContain('does not know');
    expect(stderr).toContain(named);
  });
});

describe('whether sbx is ready', () => {
  test.each([
    ['it was not found', undefined, 'sbx was not found.'],
    ['its service is stopped', standInSbx({ service: 'unavailable' }).program, 'Daemon: not reachable'],
    ['nobody is signed in', standInSbx({ signedIn: false }).program, 'Authentication: not signed in'],
    ['it answers in another form', writeProgram(join(tempDir(), 'sbx'), '#!/bin/sh\necho hello\n'), 'in a known form'],
    ['it leaves out a check', writeProgram(join(tempDir(), 'sbx'), '#!/bin/sh\necho \'{"checks": []}\'\n'), '"daemon"'],
  ])('not when %s', async (_, program, reason) => {
    expect(await sbxProblem(program)).toContain(reason);
  });
});

describe('a sandbox for checks', () => {
  test('that cannot be made leaves nothing behind', async () => {
    const { program, sandboxes } = standInSbx({ break: 'create' });
    await expect(CheckSandbox.make(program, join(tempDir(), 'folder'))).rejects.toThrow('the image could not be downloaded');
    expect(await sandboxes()).toEqual([]);
  });

  test('that takes too long to make is named, because it may still appear', async () => {
    const { program } = standInSbx({ break: 'slow create' });
    const name = checkSandboxName();
    await expect(CheckSandbox.make(program, join(tempDir(), 'folder'), name, 500)).rejects.toThrow(`remove it with: sbx rm --force ${name}`);
  });

  test('that cannot be removed is named, with the command to remove it', async () => {
    const { program } = standInSbx({ break: 'rm' });
    const sandbox = await CheckSandbox.make(program, join(tempDir(), 'folder'));
    expect(sandbox.name).toStartWith('wozka-check-');
    await expect(sandbox.remove()).rejects.toThrow(`Remove it with: sbx rm --force ${sandbox.name}`);
  });

  test('is removed without touching another one', async () => {
    const { program, sandboxes } = standInSbx();
    const folder = tempDir();
    writeFileSync(join(folder, 'file'), '');
    await runSbx(program, ['create', 'shell', folder, '--name', 'of-the-developer']);
    const sandbox = await CheckSandbox.make(program, join(tempDir(), 'folder'));
    await sandbox.remove();
    expect(await sandboxes()).toEqual(['of-the-developer']);
  });
});

test('an sbx that answers differently fails the shared tests by name, and its sandbox is still removed', async () => {
  const { program, sandboxes } = standInSbx({ version: { answer: '{"version": "in another place"}' } });
  const file = join(tempDir(), 'different.test.ts');
  const contract = join(import.meta.dir, 'sbx-contract.ts');
  writeFileSync(file, `import { sbxContract } from ${JSON.stringify(contract)};\nsbxContract(${JSON.stringify(program)});\n`);
  const result = await exec(process.execPath, ['--no-env-file', 'test', '--timeout', '60000', file], { cwd: tempDir(), env: { PATH: '/usr/bin:/bin' }, timeoutMs: 60_000 });
  expect(result.code).toBe(1);
  expect(result.stderr).toMatch(/\(fail\).*version: the client version/);
  expect(result.stderr).toContain(' 1 fail');
  expect(await sandboxes()).toEqual([]);
});

test('an sbx named by a relative entry of the PATH is not used', () => {
  const { dir, program } = standInSbx();
  expect(findSbx(`.:${dir}`)).toBe(program);
  expect(findSbx(relative(process.cwd(), dir))).toBeUndefined();
  expect(findSbx('')).toBeUndefined();
});
