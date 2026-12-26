import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { gitEnvironment } from '../src/git.ts';
import { readJournal, writeJournal } from '../src/journal.ts';
import { exec } from '../src/exec.ts';
import { activate, activeVersion, claimHome, claudeProgram, layoutOf, prepareHome, releaseDir, resolveHome } from '../src/layout.ts';
import { takeLock } from '../src/lock.ts';
import { sessionOf } from '../src/platform.ts';
import { tempDir, writeProgram } from './helpers.ts';

describe('folder', () => {
  async function factory() {
    const layout = layoutOf(join(tempDir(), 'factory'));
    claimHome(layout);
    await prepareHome(layout);
    for (const version of ['1.0.0', '2.0.0']) {
      mkdirSync(join(layout.releases, version));
      writeFileSync(join(layout.releases, version, 'wozka'), version);
    }
    return layout;
  }

  test('is ~/.wozka, the one WOZKA_HOME names, or the one the program is installed in', async () => {
    const layout = await factory();
    expect(resolveHome({ HOME: '/users/ana' }, '/elsewhere/wozka')).toBe('/users/ana/.wozka');
    expect(resolveHome({ HOME: '/users/ana', WOZKA_HOME: '/data/factory' }, '/elsewhere/wozka')).toBe('/data/factory');
    expect(resolveHome({ HOME: '/users/ana', WOZKA_HOME: '' }, '/elsewhere/wozka')).toBe('/users/ana/.wozka');
    activate(layout, '1.0.0');
    expect(resolveHome({ HOME: '/users/ana' }, join(layout.bin, 'wozka'))).toBe(layout.home);
    expect(() => resolveHome({ HOME: '/users/ana', WOZKA_HOME: './factory' })).toThrow('absolute path');
    expect(() => resolveHome({}, '/elsewhere/wozka')).toThrow('WOZKA_HOME');
  });

  test('can hold credentials before it is installed, and is not taken when it holds something else', () => {
    const layout = layoutOf(tempDir());
    mkdirSync(join(layout.credentials, 'wozka-github'), { recursive: true });
    claimHome(layout);
    expect(existsSync(layout.releases)).toBe(true);
    const other = layoutOf(tempDir());
    mkdirSync(other.credentials);
    writeFileSync(join(other.home, 'notes.txt'), '');
    expect(() => claimHome(other)).toThrow('is not empty and is not a factory folder');
  });

  test('is readable by the user only, and preparing it again changes nothing', async () => {
    const layout = await factory();
    for (const dir of [layout.home, layout.archonHome, layout.backups]) expect(lstatSync(dir).mode & 0o777).toBe(0o700);
    await prepareHome(layout);
    expect(readlinkSync(join(layout.archonHome, 'plugins'))).toBe('../current/archon/plugins');
  });

  test('a switch never leaves `current` missing or pointing elsewhere', async () => {
    const layout = await factory();
    activate(layout, '1.0.0');
    const script = `
      import { activate, layoutOf } from ${JSON.stringify(join(import.meta.dir, '../src/layout.ts'))};
      const layout = layoutOf(${JSON.stringify(layout.home)});
      for (let i = 0; i < 3000; i++) activate(layout, i % 2 ? '1.0.0' : '2.0.0');`;
    const child = Bun.spawn([process.execPath, '--no-env-file', '-e', script], { stdout: 'inherit', stderr: 'inherit' });
    // Moments at which the system fails to follow a link that is there: macOS 15 can answer EINVAL, and Linux ENOENT, when
    // it follows the old link while that is thrown away. So a missing link is looked for by reading the link itself, and
    // on Linux that never fails while there is one.
    const passing = process.platform === 'linux' ? { link: [], file: ['ENOENT'] } : { link: ['EINVAL'], file: ['EINVAL'] };
    const again = <T>(codes: string[], read: () => T, attempts = 5): T => {
      try {
        return read();
      } catch (error) {
        if (!codes.includes((error as { code?: string }).code ?? '') || attempts === 1) throw error;
        return again(codes, read, attempts - 1);
      }
    };
    const links = new Set<string>();
    const seen = new Set<string>();
    let ended = false;
    void child.exited.then(() => (ended = true));
    while (!ended) {
      for (let i = 0; i < 200; i++) {
        links.add(again(passing.link, () => readlinkSync(layout.current)));
        seen.add(again(passing.file, () => readFileSync(join(layout.current, 'wozka'), 'utf8')));
      }
      await Bun.sleep(0);
    }
    expect(await child.exited).toBe(0);
    expect([...links].sort()).toEqual(['releases/1.0.0', 'releases/2.0.0']);
    expect([...seen].sort()).toEqual(['1.0.0', '2.0.0']);
  });

  test('a `current` that names no installed release is an error, not "nothing installed"', async () => {
    const layout = await factory();
    expect(activeVersion(layout)).toBeUndefined();
    symlinkSync('releases/9.9.9', layout.current);
    expect(() => activeVersion(layout)).toThrow('not an installed release');
    expect(() => activate(layout, '../../elsewhere')).toThrow('not a version');
  });
});

describe('lock', () => {
  const holders: Bun.Subprocess[] = [];
  afterEach(() => {
    for (const child of holders.splice(0)) child.kill('SIGKILL');
  });

  function ask(path: string, at = 0) {
    const args = [join(import.meta.dir, 'lock-holder.ts'), path, String(at)];
    const child = Bun.spawn([process.execPath, '--no-env-file', ...args], { stdout: 'pipe', stderr: 'ignore' });
    holders.push(child);
    // Ends without a value when the lock was refused.
    const locked = child.stdout.getReader().read().then(({ value }) => new TextDecoder().decode(value).includes('locked'));
    return { child, locked };
  }

  async function holder(path: string) {
    const { child, locked } = ask(path);
    expect(await locked).toBe(true);
    return child;
  }

  test('of several that ask at the same moment, exactly one gets it', async () => {
    for (let round = 0; round < 5; round++) {
      const path = join(tempDir(), 'lock');
      const at = Date.now() + 1000;
      const answers = await Promise.all(Array.from({ length: 5 }, () => ask(path, at).locked));
      expect(answers.filter(Boolean)).toHaveLength(1);
    }
  }, 30_000);

  test('a second process is refused, and gets the lock when the first has crashed', async () => {
    const path = join(tempDir(), 'lock');
    const first = await holder(path);
    expect(() => takeLock(path)).toThrow('Another installation or update is running');
    first.kill('SIGKILL');
    await first.exited;
    takeLock(path)();
  });

  test('the lock belongs to a process, not to a process id in a file', async () => {
    const path = join(tempDir(), 'lock');
    const first = await holder(path);
    first.kill('SIGKILL');
    await first.exited;
    // Nothing in the file names the process that held it, so a reused id cannot matter.
    expect(readFileSync(path, 'latin1')).not.toContain(String(first.pid));
    const release = takeLock(path);
    expect(() => takeLock(path)).toThrow('Another installation or update is running');
    release();
    takeLock(path)();
  });
});

describe('journal', () => {
  test('is read back as written, and refused when it is damaged', () => {
    const path = join(tempDir(), 'update.json');
    expect(readJournal(path)).toBeUndefined();
    const journal = { step: 'switching', from: '1.0.0', to: '2.0.0', backup: '/somewhere' } as const;
    writeJournal(path, journal);
    expect(readJournal(path)).toEqual(journal);
    for (const text of ['', 'null', '{"step": "switching"}', '{"step": "other", "from": null, "to": "1.0.0"}', '{"step": "preparing", "from": null, "to": "../x"}']) {
      writeFileSync(path, text);
      expect(() => readJournal(path)).toThrow('cannot be read');
    }
  });
});

describe('launcher', () => {
  function standIn() {
    const dir = tempDir();
    const place = { program: join(dir, 'archon'), home: join(dir, 'home'), launch: join(dir, 'launch'), tmp: join(dir, 'tmp'), claude: join(dir, 'bin', 'claude'), sbx: '/made/up/sbx' };
    for (const path of [place.home, place.launch, place.tmp]) mkdirSync(path);
    writeProgram(place.program, '#!/bin/sh\necho "program=$0"; echo "folder=$(/bin/pwd -P)"; echo "arguments=$*"; /usr/bin/env\n');
    return place;
  }

  test('starts Archon by its full path, in its own folder, with exactly these variables', async () => {
    const place = standIn();
    const planted = { DATABASE_URL: 'postgres://elsewhere', ARCHON_HOME: '/elsewhere', CLAUDE_BIN_PATH: '/elsewhere/claude', GH_TOKEN: 'example', ANTHROPIC_API_KEY: 'example', HOST: '0.0.0.0' };
    const before = { ...process.env };
    Object.assign(process.env, planted);
    try {
      const { stdout } = await new Archon(place).run(['version']);
      const lines = stdout.trim().split('\n');
      expect(lines.slice(0, 3)).toEqual([`program=${place.program}`, `folder=${place.launch}`, 'arguments=version']);
      const env = Object.fromEntries(lines.slice(3).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      // The shell that runs the stand-in adds these itself.
      for (const name of ['PWD', 'SHLVL', '_', 'OLDPWD']) delete env[name];
      expect(Object.keys(env).sort()).toEqual([
        'ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS', 'ARCHON_HOME', 'ARCHON_TELEMETRY_DISABLED', 'CLAUDE_BIN_PATH', 'CODEX_BIN_PATH', 'DO_NOT_TRACK', ...Object.keys(gitEnvironment()).sort(),
        'HOME', 'HOST', 'LANG', 'LOGNAME', 'PATH', 'TMPDIR', 'USER', 'WOZKA_AUTHOR_EMAIL', 'WOZKA_AUTHOR_NAME', 'WOZKA_BIN', 'WOZKA_CODEX', 'WOZKA_GIT_LFS', 'WOZKA_SBX',
        // On Linux those of the session that runs the tests: test/platform.test.ts says which.
        ...Object.keys(sessionOf(process.env)).sort(),
      ]);
      expect(env).toMatchObject({
        CLAUDE_BIN_PATH: place.claude, WOZKA_SBX: '/made/up/sbx', WOZKA_BIN: dirname(place.claude), WOZKA_AUTHOR_NAME: '', WOZKA_AUTHOR_EMAIL: '', ARCHON_HOME: place.home, TMPDIR: place.tmp, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', DO_NOT_TRACK: '1', ARCHON_TELEMETRY_DISABLED: '1',
        HOST: '127.0.0.1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false',
      });
    } finally {
      for (const name of Object.keys(planted)) delete process.env[name];
      Object.assign(process.env, before);
    }
  });

  test("escape: the shell of a step does not read the developer's ~/.bashrc; control: one that takes itself for the first shell does", async () => {
    const home = tempDir();
    writeFileSync(join(home, '.bashrc'), 'export FROM_BASHRC=yes\n');
    // As Archon starts it: with a pipe for its input, which is a socket. Bash then thinks of a remote sign-in.
    const said = async (env: Record<string, string>) => {
      const child = spawn('/bin/bash', ['-c', 'echo "<$FROM_BASHRC>"'], { env: { ...env, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
      // Not before it has answered: on macOS, bash does not take a socket for one when the other side is closed.
      const said = (await once(child.stdout, 'data')).join('').trim();
      child.stdin.end();
      return said;
    };
    const env = new Archon(standIn()).environment();
    expect(await said(env)).toBe('<>');
    const { SHLVL: _, ...first } = env;
    expect(await said(first)).toBe('<yes>');
  });

  test('gives it the author of the commits, when there is one', () => {
    const env = new Archon({ ...standIn(), bin: '/made/up/bin', gitLfs: '/made/up/git-lfs', author: { name: 'Ana', email: 'ana@acme.example' } }).environment();
    expect(env).toMatchObject({ WOZKA_BIN: '/made/up/bin', WOZKA_GIT_LFS: '/made/up/git-lfs', WOZKA_AUTHOR_NAME: 'Ana', WOZKA_AUTHOR_EMAIL: 'ana@acme.example' });
  });

  test.each(['.env', '.archon', 'bunfig.toml'])('does not start Archon when its folder holds %s', async name => {
    const place = standIn();
    writeFileSync(join(place.launch, name), '');
    expect(new Archon(place).run(['version'])).rejects.toThrow('must stay empty');
  });

  test.each([
    ['HOST', 'HOST=0.0.0.0-secret'],
    ['CLAUDE_BIN_PATH', 'CLAUDE_BIN_PATH=/secret/claude'],
    ['WOZKA_SBX', 'WOZKA_SBX=/secret/sbx'],
    ['WOZKA_BIN', 'WOZKA_BIN=/secret'],
    ['WOZKA_AUTHOR_NAME', 'WOZKA_AUTHOR_NAME=secret'],
    ['WOZKA_GIT_LFS, WOZKA_AUTHOR_EMAIL', 'WOZKA_GIT_LFS=/secret\nWOZKA_AUTHOR_EMAIL=secret'],
    ['HOST', 'LOG_LEVEL=debug\r\n  export   HOST = "0.0.0.0-secret"'],
    ['HOST', 'HOST: 0.0.0.0-secret'],
    ['HOST', 'HOST\n=0.0.0.0-secret'],
    ['HOST', 'export\nHOST=0.0.0.0-secret'],
    ['HOST', '\uFEFFHOST=0.0.0.0-secret'],
    ['HOST', 'NOTE="several\nlines"\nHOST=0.0.0.0-secret'],
    ['ARCHON_TELEMETRY_DISABLED, PATH', 'ARCHON_TELEMETRY_DISABLED=secret\nPATH=/secret\nPATH=/secret'],
    ['GIT_CONFIG_COUNT, GIT_CONFIG_GLOBAL', 'GIT_CONFIG_COUNT=0-secret\nGIT_CONFIG_GLOBAL=/secret'],
  ])('does not start Archon when its settings file sets %s: %j', async (names, text) => {
    const place = standIn();
    writeFileSync(join(place.home, '.env'), text);
    const error = await new Archon(place).run(['version']).then(() => undefined, (error: Error) => error);
    expect(error?.message).toContain(`${join(place.home, '.env')} sets ${names}, which`);
    expect(error?.message).not.toContain('secret');
  });

  test('starts Archon when its settings file sets nothing of the factory', async () => {
    const place = standIn();
    writeFileSync(join(place.home, '.env'), '# HOST=0.0.0.0\nLOG_LEVEL=debug\nMY_HOST=0.0.0.0\nHOSTNAME=x\nURL=http://x/?HOST=1\n');
    expect((await new Archon(place).run(['version'])).code).toBe(0);
  });

  test('does not start Archon when its settings file cannot be read', async () => {
    const place = standIn();
    mkdirSync(join(place.home, '.env'));
    await expect(new Archon(place).run(['version'])).rejects.toThrow('cannot be read');
  });

  test('Claude Code is the program of the active release, also after an update', async () => {
    const layout = layoutOf(tempDir());
    for (const version of ['1.0.0', '1.1.0']) {
      mkdirSync(releaseDir(layout, version), { recursive: true });
      writeProgram(join(releaseDir(layout, version), 'wozka'), `#!/bin/sh\necho ${version} "$@"\n`);
    }
    activate(layout, '1.0.0');
    await prepareHome(layout);
    const said = async () => (await exec(claudeProgram(layout), ['--resume', 'a b'], { cwd: '/', env: {}, timeoutMs: 10_000 })).stdout;
    const rest = `agent-step --home ${join(layout.home, 'bin')}/.. -- --resume a b\n`;
    expect(await said()).toBe(`1.0.0 ${rest}`);
    activate(layout, '1.1.0');
    expect(await said()).toBe(`1.1.0 ${rest}`);
  });

  test('an answer that is not JSON, says it failed, or takes too long is an error', async () => {
    const place = standIn();
    const answer = (script: string) => writeProgram(place.program, `#!/bin/sh\n${script}\n`);
    answer('echo hello');
    expect(new Archon(place).json(['hold', 'list'])).rejects.toThrow('cannot be read: hello');
    answer(`echo '{"ok": false, "error": "no such thing"}'`);
    await expect(new Archon(place).json(['hold', 'list'])).rejects.toThrow('archon hold list failed: no such thing');
    answer(`echo '{}'; exit 3`);
    await expect(new Archon(place).json(['hold', 'list'])).rejects.toThrow('failed');
    answer('sleep 30');
    await expect(new Archon(place).json(['hold', 'list'], 200)).rejects.toThrow('did not answer in time');
    expect(existsSync(place.home)).toBe(true);
  });
});
