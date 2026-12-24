import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CheckSandbox, sbxProblem } from '../src/check-sandbox.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { SENDING } from '../src/sandbox/sites.ts';
import { confirmBlock, readMachineDefaults, rulesOf, SANDBOX_DEFAULTS } from '../src/sandbox-defaults.ts';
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
      const about = async () => (await sandbox.log()).filter(({ host }) => host.startsWith('localhost'));
      expect(await about()).toEqual([]);
      await sandbox.exec(['curl', '-s', '-m', '5', '--noproxy', '', 'http://host.docker.internal:9/']);
      expect(await about()).toEqual([{ allowed: false, host: 'localhost:9', via: 'forward', count: 1 }]);
      await sandbox.exec(['curl', '-s', '-m', '5', '--noproxy', '*', 'http://host.docker.internal:9/']);
      expect(await about()).toHaveLength(2);
      expect(await about()).toContainEqual({ allowed: false, host: 'localhost:9', via: 'transparent', count: 1 });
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

    test('policy: a rule for the sandbox is listed as it was made, and can be removed', async () => {
      const own = async () => (await rulesOf(program, sandbox.name)).filter(rule => rule.scope === `sandbox:${sandbox.name}` && !rule.resources.includes('**'));
      const policy = async (...args: string[]) => expect((await runSbx(program, ['policy', ...args])).stderr).toBe('');
      await policy('allow', 'network', 'a.example.com:443,[^b-]*.example.org', '--sandbox', sandbox.name);
      await policy('allow', 'network', 'c.example.com:443', '--sandbox', sandbox.name, '--method', 'HEAD,GET');
      await policy('deny', 'network', '10.0.0.0/8,fd00::/8', '--sandbox', sandbox.name);
      await policy('deny', 'network', 'c.example.com', '--sandbox', sandbox.name, '--method', 'TRACE,POST');
      await policy('deny', 'network', 'd.example.com', '--sandbox', sandbox.name, '--method', 'POST', '--path', '/{[!a]*,b}/*');
      const rules = await own();
      const common = { active: true, editable: true, whole: true };
      const [tcp, udp] = ['net:connect:tcp', 'net:connect:udp'];
      expect(rules).toHaveLength(7);
      for (const rule of [
        { ...common, type: 'network', allows: true, resources: ['a.example.com:443'], actions: [tcp] },
        { ...common, type: 'network', allows: true, resources: ['[^b-]*.example.org'], actions: [tcp] },
        { ...common, type: 'http', allows: true, resources: ['c.example.com:443'], methods: ['GET', 'HEAD'] },
        { ...common, type: 'network', allows: false, resources: ['10.0.0.0/8'], actions: [tcp, udp] },
        { ...common, type: 'network', allows: false, resources: ['fd00::/8'], actions: [tcp, udp] },
        { ...common, type: 'http', allows: false, resources: ['c.example.com'], methods: ['POST', 'TRACE'] },
        { ...common, type: 'http', allows: false, resources: ['d.example.com'], methods: ['POST'], path: '/{[!a]*,b}/*' },
      ]) expect(rules).toContainEqual(expect.objectContaining(rule));
      for (const { id } of rules) await policy('rm', 'network', '--sandbox', sandbox.name, '--id', id, '--force');
      expect(await own()).toEqual([]);
    });

    test('policy: the methods sbx knows are those the factory allows for reading and blocks for sending, and CONNECT', async () => {
      const known = async (method: string) => (await runSbx(program, ['policy', 'deny', 'network', 'm.example.com', '--sandbox', sandbox.name, '--method', method])).code === 0;
      for (const method of ['GET', 'HEAD', 'CONNECT', ...SENDING]) expect({ method, known: await known(method) }).toEqual({ method, known: true });
      // When sbx learns one of these, it belongs in SENDING.
      for (const method of ['PROPFIND', 'MKCOL', 'QUERY', 'LOCK', 'COPY', 'PURGE']) expect({ method, known: await known(method) }).toEqual({ method, known: false });
    });

    test("policy: a path is one pattern, a part of it is '*', and the case of letters does not count", async () => {
      const other = await CheckSandbox.make(program, join(tempDir(), 'folder'));
      try {
        const policy = (...args: string[]) => runSbx(program, ['policy', ...args]);
        const deny = async (path: string) => expect((await policy('deny', 'network', 'example.com', '--sandbox', other.name, '--method', 'POST', '--path', path)).code).toBe(0);
        const block = (await rulesOf(program, other.name)).find(rule => rule.editable && rule.resources.includes('**'))!;
        await policy('rm', 'network', '--sandbox', other.name, '--id', block.id, '--force');
        await policy('allow', 'network', 'example.com:443', '--sandbox', other.name);
        for (const path of ['/', '/*/a', '/b[!c]*/*', '/{d,e}', '/f/**']) await deny(path);
        const status = async (path: string) => (await other.exec(['curl', '-s', '-m', '20', '-w', '%{http_code}', '-X', 'POST', `https://example.com${path}`])).stdout.slice(-3);
        const [closed, open] = [['/', '/x/a', '/X/A', '/bd/x', '/d', '/e', '/f/x/y'], ['/x', '/x/b', '/x/a/b', '/bc/x', '/b/x', '/de']];
        const found = await Promise.all([...closed, ...open].map(async path => ({ path, blocked: (await status(path)) === '403' })));
        expect(found).toEqual([...closed.map(path => ({ path, blocked: true })), ...open.map(path => ({ path, blocked: false }))]);
      } finally {
        await other.remove();
      }
    });

    test('policy: patterns, names and ports mean what the factory takes them to mean', async () => {
      const other = await CheckSandbox.make(program, join(tempDir(), 'folder'));
      try {
        const policy = (...args: string[]) => runSbx(program, ['policy', ...args]);
        const block = (await rulesOf(program, other.name)).find(rule => rule.editable && rule.resources.includes('**'))!;
        await policy('rm', 'network', '--sandbox', other.name, '--id', block.id, '--force');
        for (const [pattern, open, closed] of [
          ['**.example.com', ['example.com', 'a.example.com', 'a.b.example.com', 'A.Example.com', 'a.example.com.', 'a.example.com:80'], ['example.org', 'xexample.com']],
          ['*.example.com', ['a.example.com'], ['example.com', 'a.b.example.com']],
          ['**.[^ab-]*.example.com', ['c.example.com', 'x.c.example.com', '1.example.com'], ['a.example.com', 'ab.example.com', 'c.a.example.com', 'example.com']],
          ['ab?*.example.com', ['abc.example.com', 'ab-c.example.com'], ['ab.example.com', 'a.example.com']],
          ['a.example.com:443', ['a.example.com:443'], ['a.example.com:80']],
          ['10.0.0.0/8', ['10.1.2.3'], ['11.1.2.3']],
        ] as [string, string[], string[]][]) {
          await policy('allow', 'network', pattern, '--sandbox', other.name);
          for (const [targets, expected] of [[open, true], [closed, false]] as [string[], boolean][]) {
            for (const target of targets) {
              const { stdout, code } = await policy('check', 'network', '--sandbox', other.name, '--json', target);
              expect({ pattern, target, allowed: JSON.parse(stdout).allowed, code }).toEqual({ pattern, target, allowed: expected, code: expected ? 0 : 1 });
            }
          }
          const { id } = (await rulesOf(program, other.name)).find(rule => rule.resources.includes(pattern))!;
          await policy('rm', 'network', '--sandbox', other.name, '--id', id, '--force');
        }
        await policy('allow', 'network', 'r.example.com:443', '--sandbox', other.name, '--method', 'GET');
        expect(JSON.parse((await policy('check', 'network', '--sandbox', other.name, '--json', 'r.example.com:443')).stdout)).toMatchObject({ allowed: false, deny_kind: 'authorization_required' });
      } finally {
        await other.remove();
      }
    });

    test('exec: takes values from the environment of sbx, a folder to start in, and input', async () => {
      const driver = new SbxDriver({ program });
      mkdirSync(join(sandbox.folder, 'sub'));
      const { stdout } = await driver.exec(sandbox.name, ['sh', '-c', 'pwd; echo "$SAMPLE"; cat'], { env: { SAMPLE: 'made up, with $signs' }, folder: join(sandbox.folder, 'sub'), input: 'input' });
      expect(stdout).toBe(`${sandbox.folder}/sub\nmade up, with $signs\ninput`);
    });

    test('stop: ends what still runs, also the exec that started it, which a signal on the host does not', async () => {
      const driver = new SbxDriver({ program });
      const script = 'while :; do echo x >> beat; sleep 0.1; done & echo started; wait';
      const start = () => {
        let ready = () => {};
        const started = new Promise<void>(resolve => (ready = resolve));
        return { flow: driver.flow(sandbox.name, ['sh', '-c', script], { onOutput: () => ready() }), started };
      };
      const beats = async () => {
        writeFileSync(join(sandbox.folder, 'beat'), '');
        await Bun.sleep(700);
        return readFileSync(join(sandbox.folder, 'beat'), 'utf8') !== '';
      };
      const first = start();
      await first.started;
      first.flow.signal('SIGKILL');
      await first.flow.ended;
      expect(await beats()).toBe(true);
      await driver.stop(sandbox.name);
      expect(await beats()).toBe(false);

      const second = start();
      await second.started;
      await driver.stop(sandbox.name);
      expect(await second.flow.ended).toBe(143);
      expect(await beats()).toBe(false);
    });

    test('port: opens on the loopback address only, and again after a stop', async () => {
      const ports = async () => JSON.parse((await runSbx(program, ['port', 'ls', sandbox.name, '--json'])).stdout) as Record<string, unknown>[];
      const driver = new SbxDriver({ program });
      const port = await driver.publishPort(sandbox.name, 3000);
      expect(await ports()).toEqual([{ host_ip: '127.0.0.1', host_port: port, sandbox_port: 3000, protocol: 'tcp4' }]);
      await driver.stop(sandbox.name);
      await sandbox.exec(['true']);
      expect(await ports()).toMatchObject([{ host_ip: '127.0.0.1', sandbox_port: 3000 }]);
      await driver.closePorts(sandbox.name);
      expect(await ports()).toEqual([]);
    });

    test('secret: one for a sandbox is listed with its placeholder, and gone with the sandbox', async () => {
      const listed = async () =>
        (JSON.parse((await runSbx(program, ['secret', 'ls', '--json'])).stdout) as { custom_secrets: Record<string, unknown>[] }).custom_secrets.filter(({ scope }) => scope === other.name);
      const other = await CheckSandbox.make(program, join(tempDir(), 'folder'));
      try {
        const placeholder = await new SbxDriver({ program }).keepSecret(other.name, { name: 'SAMPLE_TOKEN', host: 'api.example.com', value: 'made-up-value' });
        expect(await listed()).toMatchObject([{ targets: ['api.example.com'], env: 'SAMPLE_TOKEN', placeholder }]);
        // A new value keeps the placeholder, which programs in the sandbox can still hold.
        expect(await new SbxDriver({ program }).keepSecret(other.name, { name: 'SAMPLE_TOKEN', host: 'api.example.com', value: 'another-made-up-value' })).toBe(placeholder);
        expect(await listed()).toHaveLength(1);
        expect(JSON.stringify(await listed())).not.toContain('made-up-value');
      } finally {
        await other.remove();
      }
      expect(await listed()).toEqual([]);
    });

    test('rm: the running sandbox is gone, and the folder stays', async () => {
      await sandbox.remove();
      expect(await entry()).toBeUndefined();
      expect(existsSync(join(sandbox.folder, 'from-host'))).toBe(true);
      await sandbox.remove();
    });
  });
}
