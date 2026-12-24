// The secrets of a repo, the sandbox of a triage and the sweeper. A file beside test/ticket-sandbox.test.ts, so that neither takes too long.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { runSbx } from '../src/sbx.ts';
import { EXTRAS_FILE } from '../src/sandbox/extras.ts';
import { endTriage, findPlace, openTriage, sweep, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { openStore } from '../src/state/store.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { commit } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { openSites, OTHER, REPO, TICKET, ticketFactory, type TicketFactory } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const place = (at: TicketFactory, ticket = TICKET) => findPlace(at.options, at.folder(ticket))!;
const running = async (at: TicketFactory) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
/** Writes another address into the host's `.git` file, as a program with root can. */
const tamper = (at: TicketFactory, ticket = TICKET) => writeFileSync(join(at.folder(ticket), '.git'), 'gitdir: /planted\n');

/** In the environment of every sandbox for work, which has the OpenSpec CLI. */
const TELEMETRY = { OPENSPEC_TELEMETRY: '0' };

describe('secrets', () => {
  const WITH = [{ name: 'DB_PASSWORD', keychain: 'db' }, { name: 'NPM_TOKEN', keychain: 'npm', site: 'npm.acme.example' }];
  const withSecrets = async (values: Record<string, string> = { db: 'made-up-db', npm: 'made-up-npm' }) => {
    const at = await ticketFactory();
    const asked: string[] = [];
    at.options.keychain = async name => {
      asked.push(name);
      const value = values[name];
      if (value === undefined) throw new Error(`The keychain has no secret ${name}`);
      return value;
    };
    return { at, asked, values };
  };

  test('none is read or given unless the caller names it', async () => {
    const { at, asked } = await withSecrets();
    await at.open();
    await useSandbox(at.options, place(at), async ({ env }) => expect(env).toEqual(TELEMETRY));
    expect(asked).toEqual([]);
  });

  test('both kinds: the value of one is in the environment, and of the other a placeholder', async () => {
    const { at } = await withSecrets();
    await at.open(TICKET, { secrets: WITH });
    expect(at.record()?.secrets).toEqual(WITH);
    await useSandbox(at.options, place(at), async ({ name, env }) => {
      expect(env).toEqual({ DB_PASSWORD: 'made-up-db', NPM_TOKEN: expect.stringMatching(/^wozka-[0-9a-f]{32}$/), ...TELEMETRY });
      expect((await at.driver.exec(name, ['sh', '-c', 'echo "$DB_PASSWORD"'], { env })).stdout).toBe('made-up-db\n');
    });
    expect(await openSites(at)).toEqual(['api.anthropic.com', 'npm.acme.example']);
    // Not in an argument, in the settings of the sandbox, or in a file of the factory.
    expect(at.sbx.calls().join('\n')).not.toContain('made-up');
    expect((await runSbx(at.sbx.program, ['ls', '--json'])).stdout).not.toContain('made-up');
    const files = (readdirSync(at.layout.home, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
    for (const { parentPath, name } of files) expect(readFileSync(join(parentPath, name)).includes('made-up')).toBe(false);
  });

  test('a new value is used at the next start', async () => {
    const { at, values } = await withSecrets();
    await at.open(TICKET, { secrets: WITH });
    const name = at.name();
    values.db = 'made-up-later';
    await useSandbox(at.options, place(at), async ({ env }) => expect(env.DB_PASSWORD).toBe('made-up-later'));
    expect(at.name()).toBe(name);
  });

  test('one that is missing: nothing starts', async () => {
    const { at } = await withSecrets({});
    await expect(at.open(TICKET, { secrets: WITH })).rejects.toThrow('no secret db');
    expect(at.sbx.calls().some(call => call.startsWith('create'))).toBe(false);
  });

  test('one for a site that is too short: nothing starts, and the message does not show it', async () => {
    const { at } = await withSecrets({ db: 'short', npm: 'shorter' });
    const failure = await at.open(TICKET, { secrets: WITH }).then(() => '', (error: Error) => error.message);
    expect(failure).toContain('The secret npm is too short');
    expect(failure).not.toContain('shorter');
    expect(at.sbx.calls().some(call => call.startsWith('create'))).toBe(false);
  });

  test('one that sbx kept is gone when the ticket no longer has it, and when it ends', async () => {
    const { at } = await withSecrets();
    const kept = async () => (JSON.parse((await runSbx(at.sbx.program, ['secret', 'ls', '--json'])).stdout) as { custom_secrets: unknown[] }).custom_secrets.length;
    await at.open(TICKET, { secrets: WITH });
    expect(await kept()).toBe(1);
    await at.open();
    expect(await kept()).toBe(0);
    await useSandbox(at.options, place(at), async ({ env }) => expect(env).toEqual(TELEMETRY));
    await at.open(TICKET, { secrets: WITH });
    await at.end();
    expect(await kept()).toBe(0);
  });

  test.each(['PATH', 'LD_PRELOAD', 'NODE_OPTIONS', 'CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'WOZKA_HOME', 'GIT_SSH_COMMAND', 'https_proxy', 'DOCKER_HOST', 'HOME', 'GOPROXY', 'A B', 'A=B', ''])(
    'none can be called %j', async name => {
      const { at, asked } = await withSecrets();
      await expect(at.open(TICKET, { secrets: [{ name, keychain: 'db' }] })).rejects.toThrow();
      expect(asked).toEqual([]);
      expect(at.record()).toBeUndefined();
    }
  );

  test('none can be for a pattern, this machine or Claude, and no two have one name', async () => {
    const { at } = await withSecrets();
    for (const site of ['*.acme.example', 'localhost', 'host.docker.internal', 'api.anthropic.com', 'NPM.acme.example']) {
      await expect(at.open(TICKET, { secrets: [{ name: 'A', keychain: 'db', site }] })).rejects.toThrow();
    }
    await expect(at.open(TICKET, { secrets: [{ name: 'npm_token', keychain: 'npm', site: 'npm.acme.example' }] })).rejects.toThrow('upper case');
    await expect(at.open(TICKET, { secrets: [{ name: 'A', keychain: 'db' }, { name: 'A', keychain: 'npm' }] })).rejects.toThrow('Two secrets');
  });
});

describe('triage', () => {
  const triage = (at: TicketFactory) => openTriage(at.options, TICKET, { repo: REPO });
  const left = (at: TicketFactory) => (existsSync(join(at.layout.sandboxes, 'triage')) ? readdirSync(join(at.layout.sandboxes, 'triage')) : []);

  test('gets a copy of the base branch, read-only, and only Claude', async () => {
    const at = await ticketFactory({ files: { 'package.json': '{}', 'src/a.ts': 'a', [EXTRAS_FILE]: 'sites: [npm.acme.example]' } });
    const { folder, commit: at1 } = await triage(at);
    expect(readFileSync(join(folder, 'src/a.ts'), 'utf8')).toBe('a');
    expect(existsSync(join(folder, '.git'))).toBe(false);
    const { name } = at.record(TICKET, 'triage')!;
    const input = join(folder, '..', 'input');
    expect(at.sbx.calls().find(call => call.startsWith('create'))).toStartWith(`create ${pins.claude.image} ${join(folder, '..', 'answer')} ${folder}:${folder}:ro ${input}:${input}:ro --name ${name} `);
    expect(await openSites({ sbx: at.sbx, name: () => name })).toEqual(['api.anthropic.com']);
    expect(findPlace(at.options, folder)).toMatchObject({ ticket: TICKET, kind: 'triage', folder });
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
    // Again, for the same commit and for a later one.
    expect(await triage(at)).toEqual({ folder, commit: at1, input, answer: join(folder, '..', 'answer') });
    await commit(at.upstream.dir, { 'src/a.ts': 'b' });
    const later = await triage(at);
    expect(readFileSync(join(later.folder, 'src/a.ts'), 'utf8')).toBe('b');
    expect(left(at)).toEqual([at.record(TICKET, 'triage')!.name]);
    await endTriage(at.options, TICKET);
    expect([left(at), await at.sbx.sandboxes(), at.record(TICKET, 'triage')]).toEqual([[], [], undefined]);
    await endTriage(at.options, TICKET);
  });

  test('has no OpenSpec CLI, and no site was opened for one', async () => {
    const at = await ticketFactory({ files: { 'pom.xml': '' } });
    await triage(at);
    // Nothing was installed, and no list of sites but Claude's was set.
    expect(at.sbx.calls().some(line => line.includes('Started by src/sandbox/toolchain.ts'))).toBe(false);
    expect(at.sbx.calls().filter(call => call.startsWith('policy allow')).join('\n')).not.toContain('registry.npmjs.org');
    expect(at.sbx.calls().filter(call => call.startsWith('policy allow')).join('\n')).not.toContain('nodejs.org');
  });

  test('the input is written with the sandbox stopped, and the answer of an earlier triage is gone', async () => {
    const at = await ticketFactory();
    const first = await openTriage(at.options, TICKET, { repo: REPO }, ({ input }) => writeFileSync(join(input, 'triage.json'), '{"a":1}'));
    expect(readFileSync(join(first.input, 'triage.json'), 'utf8')).toBe('{"a":1}');
    writeFileSync(join(first.answer, 'answer.json'), '{}');
    mkdirSync(join(first.answer, 'more'));
    // The same sandbox, for the same commit: what the last triage wrote is not read as the next one's answer.
    const { name } = at.record(TICKET, 'triage')!;
    const second = await openTriage(at.options, TICKET, { repo: REPO }, async ({ input }) => {
      // The last that sbx was asked of the sandbox was to stop it.
      expect(at.sbx.calls().filter(call => new RegExp(`^(exec|run|stop)\\b.*\\b${name}\\b`).test(call)).at(-1)).toStartWith('stop');
      expect(readdirSync(input)).toEqual([]);
      writeFileSync(join(input, 'triage.json'), '{"a":2}');
    });
    expect(second.answer).toBe(first.answer);
    expect(readdirSync(second.answer)).toEqual([]);
    expect(readFileSync(join(second.input, 'triage.json'), 'utf8')).toBe('{"a":2}');
  });

  test('a triage sandbox of the version before, without an input folder, is made again', async () => {
    const at = await ticketFactory();
    const { input } = await triage(at);
    const before = at.record(TICKET, 'triage')!.name;
    rmSync(input, { recursive: true });
    const again = await triage(at);
    expect(existsSync(again.input)).toBe(true);
    expect(at.sbx.calls().filter(call => call.startsWith('create'))).toHaveLength(2);
    expect(at.record(TICKET, 'triage')!.name).not.toBe(before);
  });

  test('gets no secrets', async () => {
    const at = await ticketFactory();
    await expect(openTriage(at.options, TICKET, { repo: REPO, secrets: [] } as never)).rejects.toThrow('A triage gets no secrets');
  });

  test('one whose sandbox was removed is made again around the same copy', async () => {
    const at = await ticketFactory();
    const { folder } = await triage(at);
    await runSbx(at.sbx.program, ['rm', '--force', at.record(TICKET, 'triage')!.name]);
    await useSandbox(at.options, findPlace(at.options, folder)!, async box => expect((await at.driver.exec(box.name, ['cat', 'README.md'], { folder: box.folder })).stdout).toBe('example\n'));
  });

  test('killed at any step, the sweeper or the next call leaves nothing behind', async () => {
    for (const step of ['sandbox recorded', 'copy made', 'sandbox made', 'sandbox ready', 'sandbox tested', 'sandbox removed']) {
      const at = await ticketFactory();
      const wanted = { repo: REPO };
      if (step === 'sandbox removed') await triage(at);
      expect({ step, code: (await at.drive(step === 'sandbox removed' ? 'endTriage' : 'triage', step, { wanted })).code }).toEqual({ step, code: null });
      moveTicket(at.store, TICKET, 'triage', 'ended');
      expect((await sweep(at.options)).failed).toEqual([]);
      expect({ step, left: left(at), boxes: await at.sbx.sandboxes() }).toEqual({ step, left: [], boxes: [] });
    }
  });
});

describe('the sweeper', () => {
  const other = async (at: TicketFactory, name: string) => {
    await at.driver.make({ name, folder: tempDir() });
    await at.driver.exec(name, ['true']);
  };

  test('removes what belongs to no open ticket, stops what nobody uses, and leaves the rest', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.open(OTHER);
    const [ended, idle] = [at.name(OTHER), at.name()];
    moveTicket(at.store, OTHER, 'triage', 'ended');
    const lost = `${idle.slice(0, -12)}${'0'.repeat(12)}`;
    const others = ['wozka-check-aaaaaaaaaaaa', 'wozka-00000000-aaaaaaaaaaaa', 'mine', `${idle.slice(0, -12)}mine`];
    for (const name of [lost, ...others]) await other(at, name);
    await at.driver.exec(idle, ['true']);
    tamper(at);
    const text = `gitdir: ${Clone.reader(at.layout, REPO).worktreeData(at.folder())}\n`;

    const swept = await sweep(at.options);
    expect(swept.failed).toEqual([]);
    expect(swept.done.join('\n')).toContain(lost);
    expect(swept.done.join('\n')).toContain(ended);
    // The agent had changed the file, so this sandbox is gone too.
    expect(swept.done.join('\n')).toContain('restored the .git file');
    expect(at.gitFile()).toBe(text);
    expect((await at.sbx.sandboxes()).sort()).toEqual([...others].sort());
    expect((await running(at)).sort()).toEqual([...others].sort());
    expect(existsSync(at.folder(OTHER))).toBe(true);
  });

  test('stops the sandbox of a run that was killed, and keeps it', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.drive('use', 'use', { folder: at.folder() });
    expect(await running(at)).toEqual([at.name()]);
    expect((await sweep(at.options)).done).toEqual([`Stopped the sandbox ${at.name()} of ticket 12 of ${REPO}`]);
    expect(await at.driver.list()).toEqual([{ name: at.name(), running: false }]);
    expect(await sweep(at.options)).toEqual({ done: [], failed: [] });
  });

  test('leaves a sandbox alone while a step uses it', async () => {
    const at = await ticketFactory();
    await at.open();
    const step = at.drive('use', '-', { folder: at.folder(), holdMs: 3000 });
    while ((await running(at)).length === 0) await Bun.sleep(50);
    expect(await sweep(at.options)).toEqual({ done: [], failed: [] });
    expect(await running(at)).toEqual([at.name()]);
    expect((await step).stderr).toBe('');
  });

  test('one that was half made is removed, and one that is gone is only noted', async () => {
    const at = await ticketFactory();
    await at.drive('open', 'sandbox made');
    expect(await at.sbx.sandboxes()).toHaveLength(1);
    expect((await sweep(at.options)).done.join()).toContain('which was not complete');
    expect(await at.sbx.sandboxes()).toEqual([]);

    at.options.keychain = async () => 'made-up';
    const secrets = [{ name: 'DB', keychain: 'db' }];
    await at.open(TICKET, { secrets });
    await runSbx(at.sbx.program, ['rm', '--force', at.name()]);
    expect(await sweep(at.options)).toEqual({ done: [], failed: [] });
    expect(at.record()).toMatchObject({ state: 'making', secrets });
    await useSandbox(at.options, place(at), async ({ env }) => expect(env).toEqual({ DB: 'made-up', ...TELEMETRY }));
  });

  test('when the state store was lost, removes every sandbox of this factory', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.open(OTHER);
    rmSync(at.layout.state);
    const store = openStore(at.layout);
    expect((await sweep({ ...at.options, store })).done).toHaveLength(2);
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test('one that cannot be removed is reported with the command, and the others are removed', async () => {
    const at = await ticketFactory();
    await at.open();
    const prefix = at.name().slice(0, -12);
    const names = ['1', '2', '3'].map(digit => `${prefix}${digit.repeat(12)}`);
    for (const name of names) await other(at, name);
    at.sbx.change({ break: 'rm of one' });
    at.sbx.busy(names[1]!);
    const { done, failed } = await sweep(at.options);
    expect(done).toHaveLength(2);
    expect(failed).toEqual([expect.stringContaining(`sbx rm --force ${names[1]}`)]);
    expect((await at.sbx.sandboxes()).sort()).toEqual([names[1]!, at.name()].sort());
  });
});
