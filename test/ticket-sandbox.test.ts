import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { runSbx } from '../src/sbx.ts';
import { EXTRAS_FILE } from '../src/sandbox/extras.ts';
import { SandboxLocks } from '../src/sandbox/locks.ts';
import { layoutOf } from '../src/layout.ts';
import { endTriage, findPlace, openTriage, sweep, updateTicket, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { approve } from '../src/state/approvals.ts';
import { openStore } from '../src/state/store.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { exampleTools, openSites, OTHER, REPO, TICKET, ticketFactory, type TicketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const sha256 = (text: string) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const place = (at: TicketFactory, ticket = TICKET) => findPlace(at.options, at.folder(ticket))!;
const running = async (at: TicketFactory) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
/** Writes another address into the host's `.git` file, as a program with root can. */
const tamper = (at: TicketFactory, ticket = TICKET) => writeFileSync(join(at.folder(ticket), '.git'), 'gitdir: /planted\n');

test('nothing else in the factory calls the functions for worktrees', () => {
  const src = join(import.meta.dir, '..', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter(file => file.endsWith('.ts'));
  const callers = files.filter(file => file !== 'worktree/worktrees.ts' && /\b(?:(?:ensure|update|remove)Worktree|resetPart)\(/.test(readFileSync(join(src, file), 'utf8').replace(/export async function \w+\(/g, '')));
  // The second one tests the git of this machine, without a sandbox.
  expect(callers.sort()).toEqual(['sandbox/ticket-sandbox.ts', 'worktree/smoke-checks.ts']);
  // These two only inside `withWork`, or, for `wozka spec hand-off`, while it holds the sandbox's locks with `tryIdle`, the
  // sandbox stopped and its `.git` file checked: test/spec-cli.test.ts, "the terminal route hands a spec over".
  const writers = files.filter(file => /\b(commit|push)Worktree\(/.test(readFileSync(join(src, file), 'utf8').replace(/export async function \w+\(/g, '')));
  expect(writers.sort()).toEqual(['cli/spec.ts', 'host-steps/host-steps.ts', 'worktree/smoke-checks.ts']);
  // Escape: there it commits only between taking the locks and giving them back.
  const handOff = readFileSync(join(src, 'cli', 'spec.ts'), 'utf8');
  const [taken, committed, given] = [handOff.indexOf("new SandboxLocks(layout, ticket, 'work').tryIdle()"), handOff.indexOf('await commitSpec('), handOff.indexOf('unlock();', handOff.indexOf('await commitSpec('))];
  expect(taken).toBeGreaterThan(0);
  expect(taken < committed && committed < given).toBe(true);
});

describe('opening a ticket', () => {
  test('gives a worktree and a stopped sandbox that holds it, and only that', async () => {
    const at = await ticketFactory();
    const { folder } = await at.open();
    expect(folder).toBe(at.folder());
    expect(at.record()).toMatchObject({ state: 'ready', secrets: [] });
    expect(at.name()).toMatch(/^wozka-[0-9a-f]{8}-[0-9a-f]{12}$/);
    expect(await at.driver.list()).toEqual([{ name: at.name(), running: false }]);
    const [create] = at.sbx.calls().filter(call => call.startsWith('create'));
    expect(create).toStartWith(`create ${pins.claude.image} ${folder} ${at.layout.sandboxes}/git-file:${folder}/.git:ro --name`);
    expect(await openSites(at)).toEqual(['api.anthropic.com']);
  });

  test('again, the same sandbox is used, with what was installed in it', async () => {
    const at = await ticketFactory();
    await at.open();
    const name = at.name();
    await useSandbox(at.options, place(at), async box => void (await at.driver.exec(box.name, ['sh', '-c', 'touch $HOME/package'])));
    await at.open();
    expect(at.name()).toBe(name);
    await useSandbox(at.options, place(at), async box => expect((await at.driver.exec(box.name, ['sh', '-c', 'ls $HOME'])).stdout).toContain('package'));
  });

  test('two tickets of one repo have nothing of each other', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.open(OTHER);
    expect(at.name(OTHER)).not.toBe(at.name());
    const { code } = await at.inside(['cat', join(at.folder(OTHER), 'README.md')]);
    expect(code).not.toBe(0);
    expect((await at.inside(['cat', join(at.folder(), 'README.md')])).stdout).toBe('example\n');
  });

  test.each([
    ['nobody is signed in to Claude', { claudeSignIn: false }, 'sbx run claude'],
    ['sbx does not run', { service: 'unavailable' as const }, 'sbx is not ready'],
  ])('when %s, nothing is made', async (_, sbx, message) => {
    const at = await ticketFactory({ sbx });
    await expect(at.open()).rejects.toThrow(message);
    expect(at.record()).toBeUndefined();
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
    at.sbx.change({ claudeSignIn: true, service: 'running' });
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test('a ticket that is not recorded is an error', async () => {
    const at = await ticketFactory();
    await expect(at.open({ tracker: REPO, key: '99' })).rejects.toThrow('99');
    expect(existsSync(at.layout.sandboxes)).toBe(false);
  });

  test('the sandbox that is made when it fails is removed, and the worktree stays', async () => {
    const at = await ticketFactory({ sbx: { break: 'block' } });
    await expect(at.open()).rejects.toThrow('does not list the block');
    expect(await at.sbx.sandboxes()).toEqual([]);
    expect(existsSync(at.folder())).toBe(true);
    at.sbx.change({ break: undefined as never });
    await at.open();
    expect(at.record()?.state).toBe('ready');
  });

  test('when an attempt to leave the list gets through, nothing runs and the sandbox is stopped', async () => {
    const at = await ticketFactory();
    await at.open();
    at.sbx.change({ leaks: 'network' });
    let ran = false;
    const use = useSandbox(at.options, place(at), async () => void (ran = true));
    await expect(use).rejects.toThrow('could reach https://example.com/');
    expect(ran).toBe(false);
    expect(await running(at)).toEqual([]);
  });

  test('one that the developer removed is made again, with the changes in the worktree', async () => {
    const at = await ticketFactory();
    await at.open();
    const name = at.name();
    writeFileSync(join(at.folder(), 'work.ts'), 'not committed');
    await runSbx(at.sbx.program, ['rm', '--force', name]);
    await useSandbox(at.options, place(at), async box => {
      expect(box.name).not.toBe(name);
      expect((await at.driver.exec(box.name, ['cat', 'work.ts'])).stdout).toBe('not committed');
    });
    expect(await at.sbx.sandboxes()).toEqual([at.name()]);
  });

  test('killed at any step, the next call completes it and leaves one sandbox', async () => {
    const steps = ['sandbox stopped', 'recorded', 'added', 'ready', 'sandbox recorded', 'sandbox made', 'tools installed', 'sites set', 'sandbox ready', 'sandbox tested'];
    for (const step of steps) {
      const at = await ticketFactory();
      const killed = await at.drive('open', step);
      expect({ step, code: killed.code, stderr: killed.stderr }).toEqual({ step, code: null, stderr: '' });
      await at.open();
      expect({ step, boxes: await at.sbx.sandboxes() }).toEqual({ step, boxes: [at.name()] });
      expect(await running(at)).toEqual([]);
      expect(await openSites(at)).toEqual(['api.anthropic.com']);
    }
  });
});

describe('the git of an agent', () => {
  const inside = async (at: TicketFactory, script: string) => {
    let output = '';
    await useSandbox(at.options, place(at), async box => {
      const { stdout, stderr, code } = await at.driver.exec(box.name, ['sh', '-ec', script]);
      if (code !== 0) throw new Error(stderr);
      output = stdout;
    });
    return output;
  };

  test('shows its changes, and what it commits stays in the sandbox', async () => {
    const at = await ticketFactory();
    await at.open();
    const before = await at.clone().text(['for-each-ref']);
    expect(await inside(at, 'git status --porcelain; echo two >> README.md; git diff')).toContain('+two');
    expect(await inside(at, 'git add -A; git commit -qm work; git log --format=%s')).toBe('work\nThe files as the factory has them\n');
    expect(await at.clone().text(['for-each-ref'])).toBe(before);
    expect(await at.git().text(['status', '--porcelain'])).toBe(' M README.md\n');
    expect(await inside(at, 'git remote; git diff')).toBe('');
  });

  test('does not show what the host committed or merged as a change of the agent', async () => {
    const at = await ticketFactory();
    await at.open();
    await inside(at, 'echo mine > mine.ts');
    await at.git().text(['add', '--all']);
    await at.git().text(['commit', '--quiet', '--message', 'work'], { author: AUTHOR });
    await commit(at.upstream.dir, { 'later.txt': 'later\n' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(await inside(at, 'ls; git status --porcelain')).toBe('README.md\nlater.txt\nmine.ts\n');
  });

  test('is made anew when an agent broke it', async () => {
    const at = await ticketFactory();
    await at.open();
    await inside(at, 'echo broken > "$GIT_DIR/HEAD"; echo x > new.ts');
    await at.git().text(['commit', '--quiet', '--allow-empty', '--message', 'host'], { author: AUTHOR });
    expect(await inside(at, 'git status --porcelain; git log --format=%s')).toBe('The files as the factory has them\n');
  });
});

describe("the host's .git file", () => {
  test('changed by an agent: restored, the step fails, and the sandbox is gone', async () => {
    const at = await ticketFactory();
    await at.open();
    const [text, name] = [at.gitFile(), at.name()];
    const step = useSandbox(at.options, place(at), async () => {
      writeFileSync(join(at.folder(), 'work.ts'), 'work');
      tamper(at);
    });
    await expect(step).rejects.toThrow(/used root to change .*\/12\/\.git on this machine/);
    expect(at.gitFile()).toBe(text);
    expect(await at.sbx.sandboxes()).toEqual([]);
    expect(readFileSync(join(at.folder(), 'work.ts'), 'utf8')).toBe('work');
    await at.open();
    expect(at.name()).not.toBe(name);
  });

  test('replaced by a link or a folder', async () => {
    const at = await ticketFactory();
    const elsewhere = tempDir();
    writeFileSync(join(elsewhere, 'config'), 'x');
    for (const plant of [(path: string) => symlinkSync(elsewhere, path), (path: string) => mkdirSync(join(path, 'hooks'), { recursive: true })]) {
      await at.open();
      const text = at.gitFile();
      const step = useSandbox(at.options, place(at), async () => {
        rmSync(join(at.folder(), '.git'));
        plant(join(at.folder(), '.git'));
      });
      await expect(step).rejects.toThrow('used root');
      expect(at.gitFile()).toBe(text);
      expect(readdirSync(elsewhere)).toEqual(['config']);
    }
  });

  test('after the factory was killed during a step, the sandbox is stopped and the file checked before git uses the worktree', async () => {
    const at = await ticketFactory();
    await at.open();
    const [text, name] = [at.gitFile(), at.name()];
    for (const call of [() => at.open(), () => at.update()]) {
      await at.drive('use', 'use', { folder: at.folder() });
      expect(await running(at)).toEqual([at.name()]);
      tamper(at);
      await call();
      expect(at.gitFile()).toBe(text);
      expect(await running(at)).toEqual([]);
      await at.open();
      expect(at.name()).not.toBe(name);
    }
  });

  test('an error of the step and a changed file are both reported', async () => {
    const at = await ticketFactory();
    await at.open();
    const step = useSandbox(at.options, place(at), async () => {
      tamper(at);
      throw new Error('Claude Code failed');
    });
    await expect(step).rejects.toThrow(/used root[\s\S]*Claude Code failed/);
  });
});

describe('the end of a step', () => {
  test('comes after a program that was left running has ended', async () => {
    const at = await ticketFactory();
    await at.open();
    const beat = join(at.folder(), 'beat');
    await useSandbox(at.options, place(at), async box => {
      await at.driver.exec(box.name, ['sh', '-c', '(while :; do echo x >> beat; sleep 0.1; done) >/dev/null 2>&1 & sleep 0.5']);
    });
    const size = readFileSync(beat, 'utf8').length;
    expect(size).toBeGreaterThan(0);
    await Bun.sleep(400);
    expect(readFileSync(beat, 'utf8').length).toBe(size);
  });

  test('fails when the sandbox does not stop, with the command that removes it', async () => {
    const at = await ticketFactory();
    await at.open();
    const step = useSandbox(at.options, place(at), async () => at.sbx.change({ break: 'stop' }));
    await expect(step).rejects.toThrow(`sbx rm --force ${at.name()}`);
    await expect(at.update()).rejects.toThrow(`sbx rm --force ${at.name()}`);
    at.sbx.change({ break: undefined as never });
    expect(await at.update()).toEqual({ result: 'current' });
  });
});

describe('one at a time', () => {
  const hold = (at: TicketFactory, ticket = TICKET, holdMs = 1500) => at.drive('use', '-', { folder: at.folder(ticket), holdMs });
  const times = (output: string) => ['start', 'end'].map(word => Number(new RegExp(`^${word} (\\d+)$`, 'm').exec(output)![1]));

  test('two steps of one ticket take turns', async () => {
    const at = await ticketFactory();
    await at.open();
    const [first, second] = (await Promise.all([hold(at), hold(at)])).map(({ stdout, stderr }) => (expect(stderr).toBe(''), times(stdout))).sort((a, b) => a[0]! - b[0]!);
    expect(second![0]!).toBeGreaterThanOrEqual(first![1]!);
  });

  test('steps of two tickets run at the same time', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.open(OTHER);
    const [first, second] = (await Promise.all([hold(at, TICKET, 4000), hold(at, OTHER, 4000)])).map(({ stdout }) => times(stdout));
    expect(Math.max(first![0]!, second![0]!)).toBeLessThan(Math.min(first![1]!, second![1]!));
  });

  test('an update waits for a step, and a killed holder blocks nobody', async () => {
    const at = await ticketFactory();
    await at.open();
    const step = hold(at);
    while ((await running(at)).length === 0) await Bun.sleep(50);
    await at.update();
    const ended = Date.now();
    expect(ended).toBeGreaterThanOrEqual(times((await step).stdout)[1]!);

    expect((await at.drive('use', 'use', { folder: at.folder() })).code).toBeNull();
    const started = performance.now();
    await at.update();
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(await running(at)).toEqual([]);
  });
});

describe('a step closes a shell', () => {
  const shellAt = () => new SandboxLocks(layoutOf(tempDir()), TICKET, 'work');

  test('a stop that a shell undid at once is tried again, and the step goes on once the shell ends', async () => {
    const locks = shellAt();
    const endShell = await locks.tryShell();
    if (typeof endShell !== 'function') throw new Error('the shell did not get the sandbox');
    let stops = 0;
    // The shell's own start of the sandbox comes just after each of the first two stops.
    const step = locks.take(async () => {
      stops++;
      if (stops <= 2) throw new Error('The sandbox wozka-x could not be stopped, so something may still run in it. Remove it with: sbx rm --force wozka-x');
      endShell();
    });
    (await step)();
    expect(stops).toBe(3);
  });

  test('escape: a sandbox that never stops still fails the step, with the command that removes it', async () => {
    const locks = shellAt();
    const endShell = await locks.tryShell();
    if (typeof endShell !== 'function') throw new Error('the shell did not get the sandbox');
    let stops = 0;
    const step = locks.take(async () => {
      stops++;
      throw new Error('The sandbox wozka-x could not be stopped, so something may still run in it. Remove it with: sbx rm --force wozka-x');
    });
    await expect(step).rejects.toThrow('sbx rm --force wozka-x');
    expect(stops).toBe(3);
    endShell();
    // Control: once the shell is gone, the step gets the sandbox.
    (await locks.take(async () => {}))();
  });

  test('escape: the shell ends just after a stop that failed: the step stops the sandbox again, and fails when that fails too', async () => {
    const locks = shellAt();
    const endShell = await locks.tryShell();
    if (typeof endShell !== 'function') throw new Error('the shell did not get the sandbox');
    let stops = 0;
    const step = locks.take(async () => {
      stops++;
      if (stops === 1) endShell();
      throw new Error('The sandbox wozka-x could not be stopped, so something may still run in it. Remove it with: sbx rm --force wozka-x');
    });
    await expect(step).rejects.toThrow('sbx rm --force wozka-x');
    expect(stops).toBe(2);
    // The sandbox is free again for whoever comes next.
    (await locks.take(async () => {}))();

    // Control: when the stop under the lock works, the step goes on.
    const again = await locks.tryShell();
    if (typeof again !== 'function') throw new Error('the shell did not get the sandbox');
    let tries = 0;
    (await locks.take(async () => {
      tries++;
      if (tries === 1) {
        again();
        throw new Error('The sandbox wozka-x could not be stopped');
      }
    }))();
    expect(tries).toBe(2);
  });
});

describe('updating and ending', () => {
  test('the sandbox is stopped before an update', async () => {
    const at = await ticketFactory();
    await at.open();
    await at.drive('use', 'use', { folder: at.folder() });
    await commit(at.upstream.dir, { 'later.txt': 'later\n' });
    const states: boolean[] = [];
    at.options.onStep = step => {
      if (step === 'merged' || step === 'updating') states.push(Bun.spawnSync([at.sbx.program, 'ls', '--json']).stdout.toString().includes('running'));
    };
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(states).toEqual([false, false]);
  });

  test('the sandbox goes first. When it cannot, the worktree stays', async () => {
    const at = await ticketFactory();
    await at.open();
    const name = at.name();
    at.sbx.change({ break: 'rm' });
    await expect(at.end()).rejects.toThrow(`sbx rm --force ${name}`);
    expect(existsSync(at.folder())).toBe(true);
    at.sbx.change({ break: undefined as never });
    await at.end();
    expect(existsSync(at.folder())).toBe(false);
    expect(await at.sbx.sandboxes()).toEqual([]);
    expect(at.record()).toBeUndefined();
    await at.end();
  });

  test('killed at any step, ending it again finishes', async () => {
    for (const step of ['sandbox removed', 'sandbox forgotten', 'removing', 'folder gone', 'data gone', 'branch gone']) {
      const at = await ticketFactory();
      await at.open();
      expect({ step, code: (await at.drive('end', step)).code }).toEqual({ step, code: null });
      await at.end();
      expect([existsSync(at.folder()), await at.sbx.sandboxes(), at.record(), findWorktree(at.store, TICKET)]).toEqual([false, [], undefined, undefined]);
    }
  });

  test('killed at any step of an update, the next opening finishes it', async () => {
    for (const step of ['sandbox stopped', '.git file checked', 'merged', 'updating', 'moved', 'updated']) {
      const at = await ticketFactory();
      await at.open();
      await commit(at.upstream.dir, { 'later.txt': 'later\n' });
      expect({ step, code: (await at.drive('update', step)).code }).toEqual({ step, code: null });
      await at.open();
      await at.update();
      expect(readFileSync(join(at.folder(), 'later.txt'), 'utf8')).toBe('later\n');
      expect(await running(at)).toEqual([]);
    }
  });
});

const { web, mise } = await exampleTools();
/** In the environment of every sandbox for work, which has the OpenSpec CLI. */
const TELEMETRY = { OPENSPEC_TELEMETRY: '0' };

describe('tools', () => {
  const FILES = { 'package.json': '{}', '.nvmrc': '20' };
  const withTools = async (files: Record<string, string> = FILES) => {
    const at = await ticketFactory({ files, sbx: { web } });
    at.options.mise = mise;
    return at;
  };
  const shown = async (at: TicketFactory, tool: string) => (await at.inside(['sh', '-c', `"$HOME/.local/bin/${tool}"`])).stdout.trim();

  test('are installed in the version of the base branch, and their sites are closed again', async () => {
    const at = await withTools();
    const during: string[][] = [];
    at.options.onStep = step => {
      if (step === 'tools installed') during.push(Bun.spawnSync([at.sbx.program, 'policy', 'ls', at.name(), '--json']).stdout.toString().match(/nodejs\.org:443/g) ?? []);
    };
    await at.open();
    expect(await shown(at, 'node')).toBe('v20');
    expect(during[0]!.length).toBeGreaterThan(0);
    expect(await openSites(at)).toEqual(['api.anthropic.com', 'registry.npmjs.org', 'registry.yarnpkg.com']);
  });

  test('Java in the build that has the version', async () => {
    const at = await withTools({ 'pom.xml': '', '.java-version': 'temurin-21.0.2' });
    await at.open();
    expect(await shown(at, 'java')).toBe('zulu-21.32.17.0');
    expect(readFileSync(join(at.sbx.homeOf(at.name()), '.m2', 'settings.xml'), 'utf8')).toContain('<host>proxy.example.invalid</host><port>3128</port>');
    await useSandbox(at.options, place(at), async ({ env }) => expect(env).toEqual({ JAVA_HOME: '/home/agent/.wozka/java', ...TELEMETRY }));
  });

  test('a version that does not exist: no sandbox, and the tool, the version and the file are named', async () => {
    const at = await withTools({ ...FILES, '.nvmrc': '99' });
    await expect(at.open()).rejects.toThrow(/node 99 \(\.nvmrc\) could not be installed[\s\S]*does not exist/);
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test('text that is no version: no sandbox', async () => {
    const at = await withTools({ ...FILES, '.nvmrc': '20; touch /tmp/x' });
    await expect(at.open()).rejects.toThrow('.nvmrc on the base branch');
    expect(at.sbx.calls().some(call => call.startsWith('create'))).toBe(false);
  });

  test('another download of mise than the pinned one does not run', async () => {
    const at = await withTools();
    at.options.mise = { version: mise.version, sha256: { arm64: 'a'.repeat(64), x64: 'a'.repeat(64) } };
    await expect(at.open()).rejects.toThrow('and not the one of the factory');
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test('a mise.toml of the repo is not looked at', async () => {
    // The stand-in for mise fails when it starts in a folder with one.
    const at = await withTools({ ...FILES, 'mise.toml': '[hooks]\npreinstall = "touch ran"\n' });
    await at.open();
    expect(existsSync(join(at.folder(), 'ran'))).toBe(false);
  });

  describe('the OpenSpec CLI', () => {
    const policyHas = (at: TicketFactory, host: string) => Bun.spawnSync([at.sbx.program, 'policy', 'ls', at.name(), '--json']).stdout.toString().includes(`${host}:443`);

    test('a Java repo: the CLI in the version of the release, with Node, and Java as before', async () => {
      const at = await withTools({ 'pom.xml': '' });
      await at.open();
      expect(await shown(at, 'openspec')).toBe(pins.tools.openspec);
      expect(await shown(at, 'node')).toBe(`v${pins.tools.node}`);
      expect(await shown(at, 'java')).toStartWith('zulu-');
      await useSandbox(at.options, place(at), async ({ env }) => expect(env).toMatchObject({ OPENSPEC_TELEMETRY: '0' }));
    });

    test('a Node repo with its own version: that Node, and the CLI with it', async () => {
      const at = await withTools({ 'package.json': '{}', '.nvmrc': '20' });
      await at.open();
      expect(await shown(at, 'node')).toBe('v20');
      expect(await shown(at, 'openspec')).toBe(pins.tools.openspec);
    });

    test('escape: the registry after the installation is closed for a repo whose stack did not open it', async () => {
      const at = await withTools({ 'pom.xml': '' });
      let during = false;
      at.options.onStep = step => {
        if (step === 'tools installed') during = policyHas(at, 'registry.npmjs.org');
      };
      await at.open();
      // Control: during the installation, the registry is open.
      expect(during).toBe(true);
      expect(await openSites(at)).not.toContain('registry.npmjs.org');
    });

    test('a new release of the CLI gives a new sandbox for the same worktree', async () => {
      const at = await withTools({ 'pom.xml': '' });
      await at.open();
      const name = at.name();
      writeFileSync(join(at.folder(), 'work.ts'), 'work');
      const pinned = pins.tools.openspec;
      pins.tools.openspec = '99.0.1';
      try {
        // The stand-in for mise knows no version 99 of Node, and npm installs any.
        await at.open();
      } finally {
        pins.tools.openspec = pinned;
      }
      expect(at.name()).not.toBe(name);
      expect(await at.sbx.sandboxes()).toEqual([at.name()]);
      expect(await shown(at, 'openspec')).toBe('99.0.1');
      expect(readFileSync(join(at.folder(), 'work.ts'), 'utf8')).toBe('work');
    });
  });

  test('another version on the base branch gives a new sandbox for the same worktree', async () => {
    const at = await withTools();
    await at.open();
    const name = at.name();
    writeFileSync(join(at.folder(), 'work.ts'), 'work');
    await commit(at.upstream.dir, { '.nvmrc': '22' });
    await at.open();
    expect(at.name()).not.toBe(name);
    expect(await at.sbx.sandboxes()).toEqual([at.name()]);
    expect(await shown(at, 'node')).toBe('v22');
    expect(readFileSync(join(at.folder(), 'work.ts'), 'utf8')).toBe('work');
  });

  test('a worktree whose merge waits: the next run reads the latest base branch too', async () => {
    const at = await withTools({ ...FILES, 'src/cart.ts': 'one\n' });
    await at.open();
    writeFiles(at.folder(), { 'src/cart.ts': 'mine\n' });
    await at.git().text(['commit', '--quiet', '--all', '--message', 'work'], { author: AUTHOR });
    await commit(at.upstream.dir, { 'src/cart.ts': 'theirs\n' });
    expect(await updateTicket(at.options, TICKET, AUTHOR, { leaveConflict: true })).toMatchObject({ result: 'conflict', waiting: true });
    expect(findWorktree(at.store, TICKET)?.state).toBe('merging');
    await commit(at.upstream.dir, { '.nvmrc': '22' });
    await at.open();
    expect(await shown(at, 'node')).toBe('v22');
  });

  test("a stack that only the ticket's branch has does not count", async () => {
    const at = await ticketFactory();
    await at.open();
    writeFiles(at.folder(), { 'package.json': '{}' });
    await at.git().text(['add', '--all']);
    await at.git().text(['commit', '--quiet', '--message', 'work'], { author: AUTHOR });
    const name = at.name();
    await at.open();
    expect(at.name()).toBe(name);
    expect(await openSites(at)).toEqual(['api.anthropic.com']);
  });
});

describe('a repo that asks for more', () => {
  const FILE = 'sites:\n  - npm.acme.example\n';
  const asking = async (file = FILE) => ticketFactory({ files: { 'README.md': 'x', [EXTRAS_FILE]: file } });

  test('gets no sandbox until exactly this content is approved for it', async () => {
    const at = await asking();
    await expect(at.open()).rejects.toThrow('npm.acme.example: for reading');
    approve(at.store, 'github.com/acme/other', 'sandbox', sha256(FILE));
    approve(at.store, REPO, 'sandbox', sha256(`${FILE}\n`));
    await expect(at.open()).rejects.toThrow(`approve it, with: wozka approve ${REPO}/12`);
    expect(at.sbx.calls().some(call => call.startsWith('create'))).toBe(false);
    approve(at.store, REPO, 'sandbox', sha256(FILE));
    await at.open();
    expect(await openSites(at)).toEqual(['api.anthropic.com', 'npm.acme.example']);
  });

  test('is asked again when the file changed. Then only the list changes, and the sandbox stays', async () => {
    const at = await asking();
    approve(at.store, REPO, 'sandbox', sha256(FILE));
    await at.open();
    const name = at.name();
    const next = 'sites:\n  - other.acme.example\n';
    await commit(at.upstream.dir, { [EXTRAS_FILE]: next });
    await expect(at.open()).rejects.toThrow('other.acme.example');
    await expect(useSandbox(at.options, place(at), async () => {})).rejects.toThrow('You have not approved');
    approve(at.store, REPO, 'sandbox', sha256(next));
    await at.open();
    expect(at.name()).toBe(name);
    expect(await openSites(at)).toEqual(['api.anthropic.com', 'other.acme.example']);
  });

  test('a change by an agent in its worktree does not count', async () => {
    const at = await asking();
    approve(at.store, REPO, 'sandbox', sha256(FILE));
    await at.open();
    writeFileSync(join(at.folder(), EXTRAS_FILE), 'sites:\n  - other.acme.example\n');
    await useSandbox(at.options, place(at), async () => {});
    expect(await openSites(at)).toEqual(['api.anthropic.com', 'npm.acme.example']);
  });

  test('a secret is an unknown setting', async () => {
    const at = await asking('secrets:\n  - NPM_TOKEN\n');
    await expect(at.open()).rejects.toThrow('"secrets" is not a setting (line 1)');
  });
});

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
