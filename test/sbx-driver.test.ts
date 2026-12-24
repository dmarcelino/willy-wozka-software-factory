import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkSandboxName } from '../src/check-sandbox.ts';
import { exec } from '../src/exec.ts';
import { runSbx } from '../src/sbx.ts';
import { CLAUDE_IMAGE, SbxDriver, type SbxOptions } from '../src/sandbox/sbx-driver.ts';
import { CLAUDE_PROVIDER, CLAUDE_SITES, CODEX_PROVIDERS, type Provider, type Site } from '../src/sandbox/sites.ts';
import { tempDir } from './helpers.ts';
import { machineRule, type Sbx, type SbxStandIn, standInSbx } from './stand-ins.ts';

setDefaultTimeout(60_000);

const NPM: Site = { host: 'registry.npmjs.org', port: 443, access: 'read' };
const LIST = [...CLAUDE_SITES, NPM];

let sbx: Sbx;
let driver: SbxDriver;
let name: string;
let folder: string;

/** A new stand-in with one sandbox, made as the factory makes it. */
async function newBox(options: SbxStandIn = {}, more: Partial<SbxOptions> = {}) {
  sbx = standInSbx();
  driver = new SbxDriver({ program: sbx.program, ...more });
  name = checkSandboxName();
  folder = join(tempDir(), 'folder');
  mkdirSync(folder);
  await driver.make({ name, folder });
  sbx.change(options);
}

/** Whether a program in the sandbox can connect to a site, or for reading send it a request. */
async function isOpen(target: string): Promise<boolean> {
  const { stdout } = await runSbx(sbx.program, ['policy', 'check', 'network', '--sandbox', name, '--json', target]);
  const { allowed, deny_kind } = JSON.parse(stdout) as { allowed: boolean; deny_kind?: string };
  return allowed || deny_kind === 'authorization_required';
}

async function openOf(...targets: string[]): Promise<string[]> {
  const open: string[] = [];
  for (const target of targets) if (await isOpen(target)) open.push(target);
  return open;
}

test('only the files meant for it start sbx', () => {
  const root = join(import.meta.dir, '..', 'src');
  const starts = (readdirSync(root, { recursive: true }) as string[])
    .filter(file => file.endsWith('.ts') && /\b(runSbx|sbxPlace)\(/.test(readFileSync(join(root, file), 'utf8')))
    .map(file => relative(root, join(root, file)))
    .sort();
  expect(starts).toEqual(['check-sandbox.ts', 'expect-blocked.ts', 'sandbox-defaults.ts', 'sandbox/sbx-driver.ts', 'sbx.ts']);
});

describe('whether sandboxes can be used', () => {
  test.each([
    ['sbx is missing', undefined, 'sbx was not found'],
    ['its service does not run', { service: 'unavailable' }, 'Daemon: not reachable'],
    ['nobody is signed in to Docker', { signedIn: false }, 'Authentication: not signed in'],
    ['a rule allows every site', { rules: [machineRule(['**'])] }, 'sbx policy rm network --id 0000-example'],
    ['telemetry is on', { settings: { 'telemetry.disabled': false } }, 'sbx settings set telemetry.disabled true'],
    ['nobody is signed in to Claude', { claudeSignIn: false }, 'sbx run claude'],
  ] as [string, SbxStandIn | undefined, string][])('not when %s', async (_, options, message) => {
    const program = options === undefined ? undefined : standInSbx(options).program;
    await expect(new SbxDriver({ program }).assertReady()).rejects.toThrow(message);
  });

  test('yes on a machine where all of that is right', async () => {
    await new SbxDriver({ program: standInSbx().program }).assertReady();
  });

  test('a credential of the developer with the same name as the service is no sign-in', async () => {
    const { program } = standInSbx({ claudeSignIn: false, custom: [{ scope: 'global', env: 'anthropic', targets: ['api.example.com'] }] });
    await expect(new SbxDriver({ program }).assertReady()).rejects.toThrow('sbx run claude');
  });
});

describe('whether Codex can be used', () => {
  test.each([
    ['chatgpt', 'sbx secret set openai --oauth'],
    ['api-key', 'sbx secret set openai'],
  ] as const)('not with codex: %s and nothing stored for OpenAI, with the command for that sign-in', async (signIn, command) => {
    const own = [{ scope: 'global', env: 'openai', targets: ['api.openai.com'] }];
    for (const options of [{}, { custom: own }]) {
      const refused = new SbxDriver({ program: standInSbx(options).program }).assertReady(signIn);
      await expect(refused).rejects.toThrow(`codex: ${signIn}`);
      await refused.catch((error: Error) => expect(error.message).toEndWith(command));
    }
    for (const openai of ['key', 'plan'] as const) await new SbxDriver({ program: standInSbx({ openai }).program }).assertReady(signIn);
    // A step of Claude Code needs none.
    await new SbxDriver({ program: standInSbx().program }).assertReady();
  });
});

describe('making a sandbox', () => {
  test('with the image by digest, every default, and the folder and the file it gets', async () => {
    const stand = standInSbx();
    const dir = tempDir();
    writeFileSync(join(dir, 'git'), 'gitdir: elsewhere\n');
    mkdirSync(join(dir, 'a'));
    mkdirSync(join(dir, 'b'));
    mkdirSync(join(dir, 'c'));
    mkdirSync(join(dir, 'd'));
    const made = new SbxDriver({ program: stand.program });
    await made.make({ name: 'wozka-1', folder: join(dir, 'a'), gitFiles: [{ path: '', file: join(dir, 'git') }] });
    await made.make({ name: 'wozka-2', folder: join(dir, 'b'), readOnly: [join(dir, 'c'), join(dir, 'd')] });
    expect(CLAUDE_IMAGE).toMatch(/^docker\.io\/sbx\/claude@sha256:[0-9a-f]{64}$/);
    const options = '--skills off --static-mcp none --deny-network ** --no-input --no-progress';
    expect(stand.calls().filter(call => call.startsWith('create'))).toEqual([
      `create ${CLAUDE_IMAGE} ${dir}/a ${dir}/git:${dir}/a/.git:ro --name wozka-1 ${options}`,
      `create ${CLAUDE_IMAGE} ${dir}/b ${dir}/c:${dir}/c:ro ${dir}/d:${dir}/d:ro --name wozka-2 ${options}`,
    ]);
    expect(await made.list()).toEqual([{ name: 'wozka-1', running: true }, { name: 'wozka-2', running: true }]);
  });

  test.each([
    ['sbx cannot', 'create', 'the image could not be downloaded'],
    ['it is not closed', 'block', 'does not list the block'],
  ] as const)('that fails because %s leaves none behind', async (_, broken, message) => {
    const stand = standInSbx({ break: broken });
    await expect(new SbxDriver({ program: stand.program }).make({ name: 'wozka-1', folder: tempDir() })).rejects.toThrow(message);
    expect(await stand.sandboxes()).toEqual([]);
  });

  test('can be stopped', async () => {
    const stand = standInSbx({ break: 'slow create' });
    await expect(new SbxDriver({ program: stand.program }).make({ name: 'wozka-1', folder: tempDir() }, AbortSignal.timeout(300))).rejects.toThrow('was stopped');
  });
});

describe('running programs', () => {
  beforeEach(() => newBox());

  test('exec: gives the output and the exit code', async () => {
    expect(await driver.exec(name, ['sh', '-c', 'echo out; echo err >&2; exit 4'])).toEqual({ code: 4, stdout: 'out\n', stderr: 'err\n', timedOut: false });
  });

  test('exec: has a time limit, with and without input', async () => {
    expect(await driver.exec(name, ['sleep', '20'], { timeoutMs: 400 })).toMatchObject({ timedOut: true });
    expect(await driver.exec(name, ['sleep', '20'], { timeoutMs: 400, input: 'x' })).toMatchObject({ timedOut: true });
    expect(await driver.exec(name, ['sleep', '20'], { signal: AbortSignal.timeout(300) })).toMatchObject({ timedOut: true });
  });

  test('exec: takes a stream as input', async () => {
    const input = new Blob(['a'.repeat(300_000), 'b']).stream();
    expect((await driver.exec(name, ['sh', '-c', 'wc -c'], { input })).stdout.trim()).toBe('300001');
  });

  test('a value for the sandbox is in no argument', async () => {
    const { stdout } = await driver.exec(name, ['sh', '-c', 'echo "$SAMPLE"'], { env: { SAMPLE: 'made-up-value' } });
    expect(stdout).toBe('made-up-value\n');
    expect(sbx.calls().join('\n')).not.toContain('made-up-value');
    expect(sbx.calls().at(-1)).toStartWith(`exec --no-progress -e SAMPLE ${name} `);
  });

  test('flow: passes input and output on while it runs', async () => {
    let seen = '';
    const running = driver.flow(name, ['cat'], {
      onOutput: chunk => {
        seen += chunk;
        running.end();
      },
    });
    await running.write('hello\n');
    expect(await running.ended).toBe(0);
    expect(seen).toBe('hello\n');
  });

  test('a sandbox that is not there', async () => {
    const other = 'wozka-never-made';
    expect(await driver.exec(other, ['true'])).toMatchObject({ code: 125 });
    await driver.stop(other);
    await driver.remove(other);
    await expect(driver.setSites(other, LIST)).rejects.toThrow(other);
    await expect(driver.publishPort(other, 3000)).rejects.toThrow(other);
    await expect(driver.keepSecret(other, { name: 'A', host: 'api.example.com', value: 'x' })).rejects.toThrow('could not keep the secret A for api.example.com');
  });

  test('stop: returns only when it is stopped, and names one that does not stop with the command to remove it', async () => {
    await driver.stop(name);
    expect(await driver.list()).toEqual([{ name, running: false }]);
    await driver.exec(name, ['true']);
    sbx.change({ break: 'stop' });
    await expect(driver.stop(name)).rejects.toThrow(`Remove it with: sbx rm --force ${name}`);
  });

  test('remove: names one that cannot be removed', async () => {
    sbx.change({ break: 'rm' });
    await expect(driver.remove(name)).rejects.toThrow(`Remove it with: sbx rm --force ${name}`);
    sbx.change({ break: undefined as never });
    await driver.remove(name);
    expect(await driver.list()).toEqual([]);
  });

  test('a port that is not only on the loopback address is closed again', async () => {
    const port = await driver.publishPort(name, 3000);
    expect(port).toBeGreaterThan(1024);
    await driver.closePorts(name);
    sbx.change({ break: 'port' });
    await expect(driver.publishPort(name, 3000)).rejects.toThrow('loopback address alone');
    expect((await runSbx(sbx.program, ['port', 'ls', name, '--json'])).stdout.trim()).toBe('[]');
  });

  test('a secret: its value is in no argument and no message', async () => {
    const placeholder = await driver.keepSecret(name, { name: 'SAMPLE', host: 'api.example.com', value: 'made-up-value' });
    expect(placeholder).toMatch(/^wozka-[0-9a-f]{32}$/);
    expect(await driver.keepSecret(name, { name: 'SAMPLE', host: 'api.example.com', value: 'made-up-later' })).toBe(placeholder);
    expect(sbx.calls().join('\n')).not.toContain('made-up');
  });
});

describe('the list of sites', () => {
  test('only the listed sites are open, whatever the machine and the kit allow', async () => {
    await newBox({ rules: [machineRule(['docs.example.com', '**.npmjs.org:443', '198.51.100.0/24', 'localhost:*'])] }, { resolve: async () => ['203.0.113.1'] });
    await driver.setSites(name, LIST);
    const open = ['api.anthropic.com', 'registry.npmjs.org'];
    const closed = [
      'docs.example.com', 'www.npmjs.org', 'npmjs.org', 'registry.npmjs.org:80', 'claude.com', 'platform.claude.com', 'mcp-proxy.anthropic.com', 'deb.debian.org:80',
      'example.com', 'localhost:3000', '198.51.100.7', '127.0.0.1:3000', '10.0.0.1',
    ];
    expect(await openOf(...open, ...closed)).toEqual(open);
  });

  test('setting the same list again changes nothing, and another list leaves nothing of the one before', async () => {
    await newBox();
    await driver.setSites(name, LIST);
    const changes = () => sbx.calls().filter(call => /^policy (allow|deny|rm)/.test(call)).length;
    const before = changes();
    await driver.setSites(name, [...LIST].reverse());
    expect(changes()).toBe(before);
    await driver.setSites(name, CLAUDE_SITES);
    expect(await openOf('api.anthropic.com', 'registry.npmjs.org')).toEqual(['api.anthropic.com']);
  });

  test('a rule of this sandbox that the factory did not set is removed', async () => {
    await newBox();
    await driver.setSites(name, LIST);
    await runSbx(sbx.program, ['policy', 'allow', 'network', 'approved-by-mistake.example.com', '--sandbox', name]);
    expect(await isOpen('approved-by-mistake.example.com')).toBe(true);
    await driver.setSites(name, LIST);
    expect(await openOf('approved-by-mistake.example.com', 'registry.npmjs.org')).toEqual(['registry.npmjs.org']);
  });

  test('a site the developer allowed for all sandboxes since then is closed', async () => {
    await newBox();
    await driver.setSites(name, LIST);
    sbx.change({ rules: [machineRule(['new.example.com'])] });
    expect(await isOpen('new.example.com')).toBe(true);
    await driver.setSites(name, LIST);
    expect(await isOpen('new.example.com')).toBe(false);
  });

  test.each([
    ['a pattern that cannot be narrowed', { rules: [machineRule(['reg?stry.*.org'])] }, 'reg?stry.*.org'],
    ['a rule of an unknown form', { rules: [{ scope: 'global', resource_type: 'network', decision: 'maybe' }] }, 'in a form the factory does not know'],
  ] as [string, SbxStandIn, string][])('%s is an error, and the sandbox reaches nothing', async (_, options, message) => {
    await newBox(options);
    await expect(driver.setSites(name, LIST)).rejects.toThrow(message);
    sbx.change({ rules: [] });
    expect(await openOf('registry.npmjs.org', 'api.anthropic.com')).toEqual([]);
  });

  test('an internal site is opened at the address it has now', async () => {
    let address = '10.20.30.40';
    await newBox({}, { resolve: async () => [address] });
    const list = [...CLAUDE_SITES, { host: 'maven.acme.example', port: 443, access: 'read' as const, internal: true }];
    await driver.setSites(name, list);
    const blocked = async (target: string) => {
      const { stdout } = await runSbx(sbx.program, ['policy', 'check', 'network', '--sandbox', name, '--json', target]);
      return (JSON.parse(stdout) as { deny_kind?: string }).deny_kind === 'explicit';
    };
    expect([await blocked('10.20.30.40'), await blocked('10.20.30.41')]).toEqual([false, true]);
    address = '10.20.30.41';
    await driver.setSites(name, list);
    expect([await blocked('10.20.30.40'), await blocked('10.20.30.41')]).toEqual([true, false]);
  });

  test('killed after any change to the rules, the sandbox reaches no more than the list, and the next start completes it', async () => {
    const machine = { rules: [machineRule(['docs.example.com', '**.npmjs.org'])] };
    const run = (limit: number, sites: Site[]) =>
      exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'sites-driver.ts'), sbx.program, name, String(limit), JSON.stringify(sites)], {
        cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME! }, timeoutMs: 30_000,
      });
    const other: Site = { host: 'pypi.org', port: 443, access: 'read' };
    const candidates = ['api.anthropic.com', 'registry.npmjs.org', 'pypi.org', 'www.npmjs.org', 'docs.example.com', 'claude.com', 'mcp-proxy.anthropic.com', 'example.com'];
    // From a new sandbox, and from one that had another list.
    for (const from of [undefined, [...CLAUDE_SITES, other]]) {
      let killed = 0;
      for (let limit = 1; ; limit++) {
        await newBox(machine);
        if (from !== undefined) await driver.setSites(name, from);
        const { code } = await run(limit, LIST);
        if (code === 0) break;
        killed++;
        const open = await openOf(...candidates);
        expect({ limit, outside: open.filter(target => !LIST.some(site => site.host === target)) }).toEqual({ limit, outside: [] });
        await driver.setSites(name, LIST);
        expect(await openOf(...candidates)).toEqual(['api.anthropic.com', 'registry.npmjs.org']);
      }
      expect(killed).toBeGreaterThan(4);
    }
  }, 180_000);
});

describe('the list of each agent', () => {
  const BALANCED = readFileSync(join(import.meta.dir, 'fixtures', 'balanced.txt'), 'utf8').split('\n').filter(line => line !== '' && !line.startsWith('#'));
  const balanced: SbxStandIn = { rules: [machineRule(BALANCED)] };
  const ADDRESSES = ['api.anthropic.com', 'api.openai.com', 'chatgpt.com'];
  const providers: [string, Provider, string][] = [['Claude', CLAUDE_PROVIDER, ADDRESSES[0]!], ['Codex with a key', CODEX_PROVIDERS['api-key'], ADDRESSES[1]!], ['Codex with a plan', CODEX_PROVIDERS.chatgpt, ADDRESSES[2]!]];
  const set = async ({ sites, ...provider }: Provider, more: readonly Site[] = [NPM]) => await driver.setSites(name, [...sites, ...more], undefined, { ...provider, sites });
  const post = async (path: string, method = 'POST') => (await driver.exec(name, ['curl', '-s', '-m', '5', '-w', '%{http_code}', '-X', method, `https://chatgpt.com${path}`])).stdout;

  test.each(providers)('escape: during a step of %s, the providers of the others are closed, also with "Balanced"', async (_, provider, own) => {
    await newBox(balanced);
    // One after the other in the same sandbox, whatever came before.
    for (const [, before] of providers) {
      await set(before);
      await set(provider);
      expect(await openOf(...ADDRESSES)).toEqual([own]);
      await driver.assertClosed(name, [...provider.sites, NPM], undefined, provider);
    }
  });

  test('escape: with a plan only the one path of ChatGPT goes out, also with "Balanced"', async () => {
    await newBox(balanced);
    const paths = ['/', '/backend-api/me', '/backend-api/conversations', '/backend-api/codex', '/backend-api/codex/responses/x', '/backend-api/codex/responsesx', '/backend-api/codex/usage', '/x/backend-api/codex/responses'];
    // Control: by the machine's rules alone, all of it does. Those of the sandbox are taken away one by one.
    const { stdout } = await runSbx(sbx.program, ['policy', 'ls', name, '--json']);
    for (const { id, editable, scope } of (JSON.parse(stdout) as { rules: { id: string; editable: boolean; scope: string }[] }).rules) {
      if (editable && scope !== 'global') await runSbx(sbx.program, ['policy', 'rm', 'network', '--sandbox', name, '--id', id, '--force']);
    }
    for (const path of paths) expect({ path, code: await post(path) }).toEqual({ path, code: '200' });

    await set(CODEX_PROVIDERS.chatgpt);
    for (const path of paths) expect({ path, code: await post(path) }).toEqual({ path, code: '403' });
    expect([await post('/backend-api/codex/responses'), await post('/backend-api/codex/responses', 'GET')]).toEqual(['200', '403']);
  });

  test('a rule for paths that the factory did not set is removed, and the same list again changes nothing', async () => {
    await newBox();
    await set(CODEX_PROVIDERS.chatgpt);
    const changes = () => sbx.calls().filter(call => /^policy (allow|deny|rm)/.test(call)).length;
    const made = changes();
    await set(CODEX_PROVIDERS.chatgpt);
    expect(changes()).toBe(made);
    await runSbx(sbx.program, ['policy', 'allow', 'network', '--sandbox', name, 'other.example.com', '--method', 'POST', '--path', '/x']);
    await set(CODEX_PROVIDERS.chatgpt);
    expect(await isOpen('other.example.com')).toBe(false);
  });

  test('the test at every start fails when another part of ChatGPT is open', async () => {
    await newBox(balanced);
    await set(CODEX_PROVIDERS.chatgpt, []);
    const { stdout } = await runSbx(sbx.program, ['policy', 'ls', name, '--json']);
    for (const { id } of (JSON.parse(stdout) as { rules: { id: string; decision: string; methods?: string[]; http_targets?: { path: string }[] }[] }).rules.filter(rule => rule.decision === 'deny' && rule.methods?.includes('GET') && rule.http_targets?.[0]?.path === '/**')) {
      await runSbx(sbx.program, ['policy', 'rm', 'network', '--sandbox', name, '--id', id, '--force']);
    }
    await expect(driver.assertClosed(name, CODEX_PROVIDERS.chatgpt.sites, undefined, CODEX_PROVIDERS.chatgpt)).rejects.toThrow('https://chatgpt.com/backend-api/me');
  });

  test('killed at any change from one agent to the other, the sandbox reaches neither more than the new list nor both', async () => {
    const run = (limit: number, { sites }: Provider, signIn: string) =>
      exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'sites-driver.ts'), sbx.program, name, String(limit), JSON.stringify(sites), ...(signIn === '' ? [] : [signIn])], {
        cwd: '/', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME! }, timeoutMs: 30_000,
      });
    const changes: [Provider, Provider, string][] = [[CLAUDE_PROVIDER, CODEX_PROVIDERS.chatgpt, 'chatgpt'], [CODEX_PROVIDERS['api-key'], CLAUDE_PROVIDER, '']];
    for (const [from, to, signIn] of changes) {
      let killed = 0;
      for (let limit = 1; ; limit++) {
        await newBox({ ...balanced, openai: 'key' });
        await set(from, []);
        const { code } = await run(limit, to, signIn);
        if (code === 0) break;
        killed++;
        const allowed = to.sites.map(({ host }) => host);
        expect({ limit, outside: (await openOf(...ADDRESSES)).filter(host => !allowed.includes(host)) }).toEqual({ limit, outside: [] });
        if (await isOpen('chatgpt.com')) expect(await post('/backend-api/me')).toBe('403');
      }
      expect(killed).toBeGreaterThan(2);
    }
  }, 180_000);
});

describe('credentials that the developer stored in sbx', () => {
  const site = (host: string): Site => ({ host, port: 443, access: 'read' });
  const set = async (options: SbxStandIn, ...hosts: string[]) => {
    await newBox(options, { known: ['registry.npmjs.org'] });
    await driver.setSites(name, [...LIST, ...hosts.map(site)]);
  };

  test('a GitHub token, and a list with a site of GitHub: refused, with both names', async () => {
    const refused = set({ stored: ['github'] }, 'api.github.com');
    await expect(refused).rejects.toThrow('stored for github');
    await expect(set({ stored: ['github'] }, 'api.github.com')).rejects.toThrow('api.github.com');
    expect(await openOf('api.github.com', 'api.anthropic.com')).toEqual([]);
  });

  test('a GitHub token, and no site of GitHub: allowed, and GitHub is closed', async () => {
    await set({ stored: ['github'], rules: [machineRule(['**.github.com:443', 'github.com:443'])] }, 'docs.example.com');
    expect(await openOf('api.github.com', 'github.com', 'docs.example.com')).toEqual(['docs.example.com']);
  });

  test('a site of GitHub without a token is allowed', async () => {
    await set({}, 'api.github.com');
    expect(await isOpen('api.github.com')).toBe(true);
  });

  test('escape: a key for OpenAI counts only where it is meant: for Codex with a key, and not for a step of Claude Code', async () => {
    const start = async (provider: Provider, options: SbxStandIn, ...hosts: string[]) => {
      await newBox(options, { known: ['registry.npmjs.org'] });
      await driver.setSites(name, [...provider.sites, NPM, ...hosts.map(site)], undefined, provider);
    };
    await expect(start(CLAUDE_PROVIDER, { openai: 'key' }, 'api.openai.com')).rejects.toThrow(/openai[\s\S]*api\.openai\.com/);
    await start(CLAUDE_PROVIDER, { openai: 'key' });
    expect(await isOpen('api.openai.com')).toBe(false);
    // Without anything stored, a repo can ask for it with a key of its own.
    await start(CLAUDE_PROVIDER, {}, 'api.openai.com');
    await start(CODEX_PROVIDERS['api-key'], { openai: 'key' }, 'docs.example.com');
    expect(await openOf('api.openai.com', 'chatgpt.com')).toEqual(['api.openai.com']);
    // With a plan, the address that a key pays for is closed, and no repo can open it.
    await start(CODEX_PROVIDERS.chatgpt, { openai: 'both' });
    expect(await openOf('api.openai.com')).toEqual([]);
    await expect(start(CODEX_PROVIDERS.chatgpt, { openai: 'both' }, 'api.openai.com')).rejects.toThrow('api.openai.com');
  });

  test('a service that is not in the table is a problem only when the list has a site of the repo', async () => {
    await set({ stored: ['devin'] });
    await expect(set({ stored: ['devin'] }, 'docs.example.com')).rejects.toThrow('cannot tell for which sites');
  });

  test("a secret of the developer's own for a listed site is refused, also by a pattern", async () => {
    const custom = [{ scope: 'global', env: 'ACME_KEY', targets: ['*.acme.example'] }];
    await expect(set({ custom }, 'npm.acme.example')).rejects.toThrow('ACME_KEY');
    await set({ custom }, 'docs.example.com');
  });

  test('a secret for another sandbox, or of this one, is no problem', async () => {
    await newBox();
    await driver.keepSecret(name, { name: 'SAMPLE', host: 'npm.acme.example', value: 'made-up-value' });
    await driver.setSites(name, [...CLAUDE_SITES, site('npm.acme.example')]);
    const other = checkSandboxName();
    await driver.make({ name: other, folder: tempDir() });
    await driver.setSites(other, [...CLAUDE_SITES, site('npm.acme.example')]);
  });
});

describe('the test at every start', () => {
  const start = async (options: SbxStandIn, sites: readonly Site[] = LIST) => {
    await newBox();
    await driver.setSites(name, sites);
    sbx.change(options);
    await driver.assertClosed(name, sites);
  };

  test('passes when everything is blocked, twice in a row', async () => {
    await start({});
    await driver.assertClosed(name, LIST);
  });

  test.each([
    ['a site that is not on the list', { leaks: 'network' }, 'could reach https://example.com/'],
    ['such a site past the proxy', { leaks: 'direct' }, 'could reach https://example.com/'],
    ['the connectors', { leaks: 'connectors' }, 'mcp-proxy.anthropic.com'],
    ['a server on this machine', { leaks: 'host' }, 'could reach a server on this machine'],
    ['a site of a rule that was added since', { rules: [machineRule(['example.com'])] }, 'example.com'],
  ] as [string, SbxStandIn, string][])('fails when it can reach %s', async (_, options, message) => {
    await expect(start(options)).rejects.toThrow(message);
  });

  test.each([
    ['the attempts are not in the log', { break: 'log' }],
    ['no attempt can be made', { break: 'curl' }],
    ['the sandbox does not answer', { break: 'exec' }],
  ] as [string, SbxStandIn][])('fails when %s', async (_, options) => {
    await expect(start(options)).rejects.toThrow('so this was not tested');
  });

  test('entries of an earlier start do not count', async () => {
    await start({});
    sbx.change({ break: 'log' });
    await expect(driver.assertClosed(name, LIST)).rejects.toThrow('so this was not tested');
  });

  test('fails when a default of the machine stopped holding', async () => {
    await expect(start({ settings: { 'telemetry.disabled': false } })).rejects.toThrow('telemetry');
  });

  test("fails when Claude's address is open past the proxy", async () => {
    await newBox();
    await driver.setSites(name, CLAUDE_SITES);
    const { stdout } = await runSbx(sbx.program, ['policy', 'ls', name, '--json']);
    const trace = (JSON.parse(stdout) as { rules: { id: string; methods?: string[] }[] }).rules.find(rule => rule.methods?.includes('TRACE'))!;
    await runSbx(sbx.program, ['policy', 'rm', 'network', '--sandbox', name, '--id', trace.id, '--force']);
    await expect(driver.assertClosed(name, CLAUDE_SITES)).rejects.toThrow('could reach https://api.anthropic.com/');
  });

  test('tries another site when the usual one is on the list', async () => {
    await start({ web: {} }, [...LIST, { host: 'example.com', port: 443, access: 'read' }]);
    expect(sbx.calls().some(call => call.includes('https://example.org/'))).toBe(true);
  });
});
