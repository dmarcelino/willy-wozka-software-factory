// `Archon.start`: a run in the foreground, as the engine starts it. With a stand-in program; the rest of `Archon` is
// in test/factory-folder.test.ts.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Archon, type ArchonPlace } from '../src/archon.ts';
import { exec } from '../src/exec.ts';
import { activate, claudeProgram, codexProgram, layoutOf, prepareHome, releaseDir } from '../src/layout.ts';
import { runSbx } from '../src/sbx.ts';
import { tempDir, writeProgram } from './helpers.ts';

function standIn(script: string): ArchonPlace & { marks: string } {
  const dir = tempDir();
  const place = {
    program: join(dir, 'archon'), home: join(dir, 'home'), launch: join(dir, 'launch'), tmp: join(dir, 'tmp'), claude: join(dir, 'bin', 'claude'),
    sbx: '/made/up/sbx', gitLfs: '/made/up/git-lfs', author: { name: 'Ana Lima', email: 'ana@acme.example' }, marks: join(dir, 'marks'),
  };
  for (const path of [place.home, place.launch, place.tmp, place.marks]) mkdirSync(path);
  writeProgram(place.program, `#!/bin/bash\nmarks="${place.marks}"\n${script}`);
  return place;
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(50);
  if (!done()) throw new Error('It did not come to that');
};

describe('a run in the foreground', () => {
  test('in the launch folder, with the author, git-lfs and sbx in its environment, and the end of its output', async () => {
    const place = standIn('echo "folder=$(/bin/pwd -P)"; echo "arguments=$*"; env | sort; echo "to stderr" >&2; exit 3');
    const running = new Archon(place).start(['workflow', 'run', 'build']);
    expect(running.pid).toBeGreaterThan(0);
    const { code, output } = await running.ended;
    expect(code).toBe(3);
    expect(output).toContain(`folder=${place.launch}\n`);
    expect(output).toContain('arguments=workflow run build\n');
    for (const line of ['WOZKA_AUTHOR_NAME=Ana Lima', 'WOZKA_AUTHOR_EMAIL=ana@acme.example', 'WOZKA_GIT_LFS=/made/up/git-lfs', 'WOZKA_SBX=/made/up/sbx', `ARCHON_HOME=${place.home}`]) {
      expect(output).toContain(`${line}\n`);
    }
    expect(output).toContain('to stderr');
  });

  test('SIGINT reaches the program and everything in its process group', async () => {
    // A child in the foreground: a job in the background of a script would ignore SIGINT.
    const place = standIn(`
      export marks
      trap 'echo program > "$marks/program"; exit 130' INT
      /bin/bash -c 'trap "echo child > \\"\\$marks/child\\"; exit 130" INT; touch "$marks/ready"; while :; do sleep 0.1; done'`);
    const running = new Archon(place).start(['workflow', 'run', 'build']);
    await until(() => existsSync(join(place.marks, 'ready')));
    running.signal('SIGINT');
    const { code } = await running.ended;
    expect(code).toBe(130);
    expect(readFileSync(join(place.marks, 'program'), 'utf8')).toBe('program\n');
    expect(readFileSync(join(place.marks, 'child'), 'utf8')).toBe('child\n');
  });

  test('keeps the end of a long output', async () => {
    const place = standIn('for i in $(seq 1 20000); do echo "line $i of the run"; done');
    const { output } = await new Archon(place).start(['workflow', 'run', 'build']).ended;
    expect(output.length).toBeLessThanOrEqual(64_000);
    expect(output).toContain('line 20000 of the run\n');
    expect(output).not.toContain('line 1 of the run\n');
  });

  test('does not start when its folder holds a file, or its settings set something of the factory\'s', () => {
    const planted = standIn('touch "$marks/started"');
    writeFileSync(join(planted.launch, '.env'), '');
    expect(() => new Archon(planted).start(['workflow', 'run', 'build'])).toThrow('must stay empty');
    const settings = standIn('touch "$marks/started"');
    writeFileSync(join(settings.home, '.env'), 'WOZKA_AUTHOR_NAME=someone\n');
    expect(() => new Archon(settings).start(['workflow', 'run', 'build'])).toThrow('WOZKA_AUTHOR_NAME');
    expect(existsSync(join(planted.marks, 'started')) || existsSync(join(settings.marks, 'started'))).toBe(false);
  });
});

// That Archon follows this and starts no other Codex is in e2e/real-archon.test.ts, with the real Archon.
describe('the Codex that Archon gets', () => {
  test('is the one beside Claude Code, or the one the place names', () => {
    const place = standIn('');
    expect(new Archon(place).environment()).toMatchObject({ CLAUDE_BIN_PATH: place.claude, CODEX_BIN_PATH: join(dirname(place.claude), 'codex') });
    expect(new Archon({ ...place, codex: '/made/up/codex' }).environment().CODEX_BIN_PATH).toBe('/made/up/codex');
  });

  test("comes without the developer's own settings and keys for it", async () => {
    const place = standIn('env');
    const shell = {
      CODEX_BIN_PATH: '/elsewhere/codex', CODEX_HOME: '/elsewhere', OPENAI_API_KEY: 'example', OPENAI_BASE_URL: 'https://elsewhere.example', CODEX_API_KEY: 'example',
      CODEX_ACCESS_TOKEN: 'example', WOZKA_CODEX: 'yes', ARCHON_CODEX_CHATGPT_ACCESS_TOKEN: 'example', ARCHON_CODEX_CHATGPT_ACCOUNT_ID: 'example',
    };
    const before = Object.keys(shell).map(name => [name, process.env[name]] as const);
    Object.assign(process.env, shell);
    try {
      const { stdout } = await new Archon(place).run(['version']);
      // The second one is the factory's own, and says that the run has no step for Codex.
      expect(stdout.split('\n').filter(line => /codex|openai|chatgpt/i.test(line)).sort()).toEqual([`CODEX_BIN_PATH=${join(dirname(place.claude), 'codex')}`, 'WOZKA_CODEX=']);
    } finally {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("Archon does not start when a settings file in its data names another, and the message names the file and the variable", async () => {
    const place = standIn('touch "$marks/started"');
    const settings = join(place.home, '.env');
    writeFileSync(settings, 'CODEX_BIN_PATH=/secret/codex\n');
    const error = await new Archon(place).run(['version']).then(() => undefined, (error: Error) => error);
    expect(error?.message).toContain(`${settings} sets CODEX_BIN_PATH, which`);
    expect(error?.message).not.toContain('secret');
    expect(() => new Archon(place).start(['workflow', 'run', 'build'])).toThrow('CODEX_BIN_PATH');
    expect(existsSync(join(place.marks, 'started'))).toBe(false);
  });

  test('is the program of the active release, also after an update, and Claude Code is started as before', async () => {
    const layout = layoutOf(tempDir());
    for (const version of ['1.0.0', '1.1.0']) {
      mkdirSync(releaseDir(layout, version), { recursive: true });
      writeProgram(join(releaseDir(layout, version), 'wozka'), `#!/bin/sh\necho ${version}; printf '<%s>' "$@"\n`);
    }
    activate(layout, '1.0.0');
    await prepareHome(layout);
    const said = async (program: string) => (await exec(program, ['app-server', 'a b'], { cwd: '/', env: {}, timeoutMs: 10_000 })).stdout;
    const home = `<--home><${layout.bin}/..><--><app-server><a b>`;
    expect(await said(codexProgram(layout))).toBe(`1.0.0\n<agent-step><--agent><codex>${home}`);
    activate(layout, '1.1.0');
    expect(await said(codexProgram(layout))).toBe(`1.1.0\n<agent-step><--agent><codex>${home}`);
    expect(await said(claudeProgram(layout))).toBe(`1.1.0\n<agent-step>${home}`);
  }, 30_000);
});

describe("the user's session", () => {
  const SESSION = { XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', XDG_CONFIG_HOME: '/home/ana/settings', XDG_STATE_HOME: '/home/ana/state' };

  /** Runs this as if it were on that platform, with these variables in the shell. */
  async function on<T>(platform: string, shell: Record<string, string>, work: () => Promise<T>): Promise<T> {
    const [env, own] = [{ ...process.env }, Object.getOwnPropertyDescriptor(process, 'platform')!];
    for (const name of Object.keys(SESSION)) delete process.env[name];
    Object.assign(process.env, shell);
    Object.defineProperty(process, 'platform', { ...own, value: platform });
    try {
      return await work();
    } finally {
      Object.defineProperty(process, 'platform', own);
      for (const name of [...Object.keys(SESSION), ...Object.keys(shell)]) {
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
    }
  }
  const lines = (text: string) => Object.fromEntries(text.split('\n').filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const seen = async (platform: string, shell: Record<string, string>) => await on(platform, shell, async () => lines((await new Archon(standIn('env')).run(['version'])).stdout));

  test('escape: other variables of the session; control: that of its bus is there', async () => {
    const got = await seen('linux', { ...SESSION, GITHUB_TOKEN: 'github_pat_madeup', ARCHON_HOME: '/elsewhere', XDG_DATA_HOME: '/home/ana/data' });
    expect(got).toMatchObject(SESSION);
    expect(got.ARCHON_HOME).not.toBe('/elsewhere');
    for (const name of ['GITHUB_TOKEN', 'XDG_DATA_HOME']) expect(got[name]).toBeUndefined();
  });

  test('one that is not set, or no absolute path or address, is not passed on', async () => {
    const got = await seen('linux', { XDG_CONFIG_HOME: 'settings', XDG_STATE_HOME: '', DBUS_SESSION_BUS_ADDRESS: 'tcp:host=127.0.0.1' });
    for (const name of Object.keys(SESSION)) expect(got[name]).toBeUndefined();
  });

  test('on macOS Archon receives none', async () => {
    const got = await seen('darwin', SESSION);
    for (const name of Object.keys(SESSION)) expect(got[name]).toBeUndefined();
  });

  test("a settings file in Archon's data cannot set one, also when the session does not", async () => {
    const place = standIn('');
    writeFileSync(join(place.home, '.env'), 'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/other\n');
    await on('linux', {}, async () => expect(() => new Archon(place).checkSettings()).toThrow('sets DBUS_SESSION_BUS_ADDRESS'));
  });

  test('sbx gets the same four from `wozka watch` and from a step of a run', async () => {
    const place = standIn('');
    const file = join(place.marks, 'environment');
    const sbx = writeProgram(join(place.marks, 'sbx'), `#!/bin/sh\nenv > '${file}'\n`);
    const ofSbx = () => Object.fromEntries(Object.entries(lines(readFileSync(file, 'utf8'))).filter(([name]) => name in SESSION));
    await on('linux', SESSION, async () => {
      await runSbx(sbx, ['ls']);
      expect(ofSbx()).toEqual(SESSION);
    });
    // A step has the environment of Archon, and nothing else.
    const step = await on('linux', SESSION, async () => new Archon(place).environment());
    await on('linux', Object.fromEntries(Object.entries(step).filter(([name]) => name in SESSION)), async () => {
      await runSbx(sbx, ['ls', '--json']);
      expect(ofSbx()).toEqual(SESSION);
    });
  });
});
