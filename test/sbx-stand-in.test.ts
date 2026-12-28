import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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

test('an entry of the network log is whole as soon as it is there: other programs read the log at the same time', async () => {
  const { program, homeOf } = standInSbx();
  expect((await runSbx(program, ['create', 'shell', tempDir(), '--name', 'x'])).code).toBe(0);
  const log = join(homeOf('x'), '..', 'log');
  let running = true;
  const requests = runSbx(program, ['exec', 'x', 'sh', '-c', 'for i in $(seq 100); do curl -s -m 5 https://example.com/ & [ $((i % 10)) != 0 ] || wait; done; wait']).finally(() => (running = false));
  const seen = new Set<string>();
  const broken: string[] = [];
  while (running) {
    for (const entry of existsSync(log) ? readdirSync(log) : []) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      const text = readFileSync(join(log, entry), 'utf8');
      if (!text.endsWith('}')) broken.push(text);
    }
    await new Promise(setImmediate);
  }
  expect(await requests).toMatchObject({ timedOut: false });
  expect(broken).toEqual([]);
  // The requests were logged at all.
  expect(readdirSync(log).length).toBeGreaterThanOrEqual(100);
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

describe('calls on one sandbox at the same moment', () => {
  /** A stand-in with one running sandbox, made as the factory makes one. */
  async function oneBox() {
    const sbx = standInSbx();
    const folder = join(tempDir(), 'folder');
    mkdirSync(folder);
    expect((await runSbx(sbx.program, ['create', 'shell', folder, '--name', 'busy'])).code).toBe(0);
    const ls = async () => JSON.parse((await runSbx(sbx.program, ['ls', '--json'])).stdout) as { name: string; status: string }[];
    const rules = async () => (JSON.parse((await runSbx(sbx.program, ['policy', 'ls', '--json'])).stdout) as { rules: { resources: string[] }[] }).rules.flatMap(rule => rule.resources);
    return { ...sbx, ls, rules };
  }

  test('rules added while the sandbox is stopped and started are all kept, and the last call decides its status', async () => {
    const at = await oneBox();
    const hosts = Array.from({ length: 12 }, (_, i) => `h${i}.example.com:443`);
    await Promise.all([
      ...hosts.map(host => runSbx(at.program, ['policy', 'allow', 'network', host, '--sandbox', 'busy'])),
      ...Array.from({ length: 6 }, (_, i) => runSbx(at.program, i % 2 === 0 ? ['stop', 'busy'] : ['exec', 'busy', 'true'])),
    ]);
    expect(await at.rules()).toEqual(expect.arrayContaining(hosts));
    expect((await runSbx(at.program, ['stop', 'busy'])).code).toBe(0);
    expect(await at.ls()).toEqual([expect.objectContaining({ name: 'busy', status: 'stopped' })]);
  });

  test('a program started while the sandbox is removed does not outlive it', async () => {
    const at = await oneBox();
    const marker = `${4000 + Math.floor(Math.random() * 1000)}.${process.pid}`;
    const runs = Array.from({ length: 4 }, () => runSbx(at.program, ['exec', 'busy', 'sleep', marker]));
    await Bun.sleep(100);
    expect((await runSbx(at.program, ['rm', '--force', 'busy'])).code).toBe(0);
    await Promise.all(runs);
    await Bun.sleep(200);
    const left = Bun.spawnSync(['/usr/bin/pgrep', '-f', `sleep ${marker}`]).stdout.toString().trim();
    expect(left).toBe('');
    expect(await at.ls()).toEqual([]);
  });

  test('a lock left by a call that was killed is free at once', async () => {
    const at = await oneBox();
    const lock = join(at.dir, 'state', 'boxes', 'busy', 'lock');
    const lib = join(import.meta.dir, '..', 'src', 'lock.ts');
    const holder = Bun.spawn([process.execPath, '-e', `const { tryLock } = await import(${JSON.stringify(lib)}); if (!tryLock(${JSON.stringify(lock)})) process.exit(3); console.log('held'); await Bun.sleep(60000);`], { stdout: 'pipe' });
    const reader = holder.stdout.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('held');
    holder.kill('SIGKILL');
    await holder.exited;
    const started = performance.now();
    expect((await runSbx(at.program, ['stop', 'busy'])).code).toBe(0);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(await at.ls()).toEqual([expect.objectContaining({ status: 'stopped' })]);
  });
});
