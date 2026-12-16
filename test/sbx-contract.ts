import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckSandbox, sbxProblem } from '../src/check-sandbox.ts';
import { confirmBlock, readMachineDefaults, SANDBOX_DEFAULTS } from '../src/sandbox-defaults.ts';
import { runSbx } from '../src/sbx.ts';
import { tempDir } from './helpers.ts';

/**
 * What the factory and the stand-in take for granted about sbx. test/ runs it against the stand-in and
 * sandbox/ against the real sbx, so a difference between the two fails one of them.
 */
export function sbxContract(program: string): void {
  describe('sbx, as the factory uses it', () => {
    const missing = 'wozka-check-never-made';
    let sandbox: CheckSandbox;
    const entry = async () => {
      const { stdout } = await runSbx(program, ['ls', '--json']);
      return (JSON.parse(stdout) as Record<string, unknown>[]).find(({ name }) => name === sandbox.name);
    };

    beforeAll(async () => {
      sandbox = await CheckSandbox.make(program, join(tempDir(), 'folder'));
    });
    afterAll(async () => await sandbox?.remove());

    test('version: the client version is in the answer', async () => {
      const { code, stdout } = await runSbx(program, ['version', '--json']);
      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ client: { version: expect.stringMatching(/^v\d+\.\d+\.\d+/) }, server: { state: 'running' } });
    });

    test('diagnose: says that it is ready', async () => {
      expect(await sbxProblem(program)).toBeUndefined();
    });

    test('create: a name can be used once', async () => {
      const options = ['--name', sandbox.name, ...SANDBOX_DEFAULTS, '--no-input', '--no-progress'];
      const { code, stderr } = await runSbx(program, ['create', 'shell', sandbox.folder, ...options], 120_000);
      expect(code).toBe(1);
      expect(stderr).toContain('already exists');
    });

    test('ls: shows the name, the status and the folder', async () => {
      expect(await entry()).toMatchObject({ name: sandbox.name, agent: 'shell', status: 'running', workspaces: [sandbox.folder] });
    });

    test('exec: runs in the folder, which is the one on the host', async () => {
      writeFileSync(join(sandbox.folder, 'from-host'), 'host');
      const { code, stdout } = await sandbox.exec(['sh', '-c', 'pwd; cat from-host; printf sandbox > from-sandbox']);
      expect({ code, stdout }).toEqual({ code: 0, stdout: `${sandbox.folder}\nhost` });
      expect(readFileSync(join(sandbox.folder, 'from-sandbox'), 'utf8')).toBe('sandbox');
    });

    test('exec: passes on the exit status, and keeps 125 for an unknown sandbox', async () => {
      expect((await sandbox.exec(['sh', '-c', 'exit 7'])).code).toBe(7);
      expect((await sandbox.exec(['no-such-command'])).code).toBe(127);
      expect((await runSbx(program, ['exec', missing, 'true'])).code).toBe(125);
    });

    test('policy ls: shows the block the sandbox was made with, and no block for an unknown sandbox', async () => {
      await confirmBlock(program, sandbox.name);
      await expect(confirmBlock(program, missing)).rejects.toThrow(missing);
    });

    test('policy ls and settings ls: the rules and settings of the machine have a known form', async () => {
      const { problems } = await readMachineDefaults(program);
      expect(problems.filter(({ reason }) => reason.includes('known form'))).toEqual([]);
    });

    test('policy log: shows what was tried and blocked, at once', async () => {
      expect(await sandbox.networkLog()).toEqual({ allowed: [], blocked: [] });
      await sandbox.exec(['curl', '-s', '-m', '5', '--noproxy', '', 'http://host.docker.internal:9/']);
      expect(await sandbox.networkLog()).toEqual({ allowed: [], blocked: ['localhost:9'] });
    });

    test('stop: keeps the files, and exec starts it again', async () => {
      await sandbox.exec(['sh', '-c', 'printf kept > kept']);
      expect((await runSbx(program, ['stop', sandbox.name])).code).toBe(0);
      expect(await entry()).toMatchObject({ status: 'stopped' });
      expect((await sandbox.exec(['cat', 'kept'])).stdout).toBe('kept');
      expect(await entry()).toMatchObject({ status: 'running' });
    });

    test('an unknown sandbox, command or option is refused by name', async () => {
      for (const [args, named] of [
        [['stop', missing], missing],
        [['rm', '--force', missing], missing],
        [['frobnicate'], 'frobnicate'],
        [['ls', '--frobnicate'], '--frobnicate'],
      ] as [string[], string][]) {
        const { code, stderr } = await runSbx(program, args);
        expect({ args, code }).toEqual({ args, code: 1 });
        expect(stderr).toContain(named);
      }
    });

    test('rm: the running sandbox is gone, and the folder stays', async () => {
      await sandbox.remove();
      expect(await entry()).toBeUndefined();
      expect(existsSync(join(sandbox.folder, 'from-host'))).toBe(true);
      await sandbox.remove();
    });
  });
}
