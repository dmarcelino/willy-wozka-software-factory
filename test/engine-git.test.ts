// The git that Archon and the host steps of a workflow find during a run: docs/worktrees.md, "The git of a run". Its runs
// with the real Archon are in e2e/engine-git.test.ts and e2e/superproject-archon.test.ts.
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { exec, type ExecResult, SYSTEM_PATH } from '../src/exec.ts';
import { Git, gitEnvironment, initRepo } from '../src/git.ts';
import { writeRunGit } from '../src/run-git.ts';
import { AUTHOR, commit, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';

setDefaultTimeout(30_000);

const LOOK = ['status', '--porcelain', '--ignore-submodules=none'];
const AS_ANA = ['-c', `user.name=${AUTHOR.name}`, '-c', `user.email=${AUTHOR.email}`];

/** A bare clone, as the factory's, with a worktree in `folder`. */
async function cloneWith(folder: string): Promise<{ clone: string; data: string }> {
  const { dir } = await newUpstream({ 'README.md': 'example\n', 'src/a.txt': 'one\n' });
  const clone = join(tempDir(), 'clone.git');
  await initRepo(clone, { bare: true });
  await new Git(clone, { protocol: 'file' }).text(['fetch', '--quiet', `file://${dir}`, '+refs/heads/main:refs/heads/main'], { network: true });
  await new Git(clone).text(['worktree', 'add', '--quiet', '-b', 'wozka/12', folder, 'main']);
  return { clone, data: /^gitdir: (.*)\n$/.exec(readFileSync(join(folder, '.git'), 'utf8'))![1]! };
}

/** The folders of a run for a ticket with a submodule in `libs/api`, and the git of that run. The names hold a space and quotes. */
async function runAt() {
  const home = join(tempDir(), `ana's "own" $(factory)`);
  const [ticket, launch, source, triage] = ['12 cart', 'launch', 'runs/1', 'triage'].map(name => join(home, name)) as [string, string, string, string];
  for (const folder of [launch, source, triage]) mkdirSync(folder, { recursive: true });
  const outer = await cloneWith(ticket);
  const part = join(ticket, 'libs/api');
  const inner = await cloneWith(part);
  await initRepo(launch);
  const place = join(source, 'git');
  const bin = await writeRunGit(place, [
    { folder: ticket, data: outer.data, worktree: ticket },
    { folder: part, data: inner.data, worktree: part },
    { folder: outer.clone, data: outer.clone },
    { folder: launch, data: join(launch, '.git'), worktree: launch },
    { folder: source },
    { folder: triage },
  ]);
  const call = (path: string, cwd: string, args: readonly string[], more: Record<string, string> = {}): Promise<ExecResult> =>
    exec('/bin/sh', ['-c', 'exec git "$@"', 'sh', ...args], { cwd, env: { PATH: path, HOME: home, ...gitEnvironment(), ...more }, timeoutMs: 20_000 });
  return {
    home, ticket, part, launch, source, triage, outer, inner, place, bin,
    /** Git as Archon calls it during the run, by its name. */
    own: (cwd: string, args: readonly string[], more?: Record<string, string>) => call(`${bin}${delimiter}${SYSTEM_PATH}`, cwd, args, more),
    /** The same without the factory's: the control. */
    system: (cwd: string, args: readonly string[], more?: Record<string, string>) => call(SYSTEM_PATH, cwd, args, more),
  };
}
type At = Awaited<ReturnType<typeof runAt>>;

const refusedIn = (folder: string, call: string): ExecResult => ({
  code: 128, stdout: '', stderr: `fatal: the git of a run works only on the repos of its ticket. It was refused in ${folder}: git ${call}\n`, timedOut: false,
});

describe('the git of a run', () => {
  // None of these tests changes what another one looks at.
  let at: At;
  beforeAll(async () => void (at = await runAt()));

  test('gives the answers of the system\'s git in every folder of the worktrees', async () => {
    writeFileSync(join(at.ticket, 'new.txt'), 'new\n');
    writeFileSync(join(at.part, 'src/a.txt'), 'changed\n');
    const calls = [
      ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--show-prefix', '--is-inside-work-tree', '--is-bare-repository', '--abbrev-ref', 'HEAD'],
      ['rev-parse', '--path-format=absolute', '--git-common-dir'], LOOK, ['status', '--porcelain=v2', '--branch', '-z'], ['diff'], ['ls-files', '--others', '--exclude-standard'],
      ['worktree', 'list', '--porcelain'], ['log', '-1', '--format=%H %s'], ['symbolic-ref', '--quiet', 'HEAD'], ['show', 'HEAD:nothing'], ['config', '--get', 'core.bare'],
    ];
    for (const folder of [at.ticket, join(at.ticket, 'src'), join(at.ticket, 'libs'), at.part, join(at.part, 'src')]) {
      for (const args of calls) expect({ folder, args, ...(await at.own(folder, args)) }).toEqual({ folder, args, ...(await at.system(folder, args)) });
    }
  });

  test('works on the clone, and on the folder Archon is started in', async () => {
    for (const folder of [at.outer.clone, join(at.outer.clone, 'refs')]) {
      expect((await at.own(folder, ['rev-parse', '--absolute-git-dir'])).stdout).toBe(`${at.outer.clone}\n`);
      expect((await at.own(folder, ['log', '-1', '--format=%s', 'main'])).code).toBe(0);
    }
    // As Archon does, with the main repo of the worktree. A call for the clone does not know the worktree's branch.
    for (const folder of [at.launch, at.ticket]) {
      const { stdout } = await at.own(folder, ['--git-dir', at.outer.clone, 'worktree', 'list', '--porcelain']);
      expect(stdout).toContain(`worktree ${at.ticket}\n`);
      expect((await at.own(folder, ['--git-dir', at.outer.clone, 'symbolic-ref', 'HEAD'])).stdout).toBe('refs/heads/main\n');
    }
    expect((await at.own(at.launch, ['rev-parse', '--show-toplevel', '--absolute-git-dir'])).stdout).toBe(`${at.launch}\n${join(at.launch, '.git')}\n`);
  });

  test('takes the folder of the workflows and a triage copy for no repo, whatever is in them', async () => {
    await initRepo(at.triage);
    expect((await at.system(at.triage, ['status'])).code).toBe(0);
    for (const folder of [at.source, at.triage]) {
      const { code, stderr } = await at.own(folder, ['status']);
      expect([code, stderr]).toEqual([128, expect.stringContaining('not a git repository')]);
      // Archon asks this to find out that it is no repo.
      expect((await at.own(at.launch, ['-C', folder, 'config', '--list', '--name-only'])).code).toBe(0);
    }
  });

  test('finds the folder of the call from every -C, relative ones and those with links too', async () => {
    const top = async (cwd: string, ...args: string[]) => (await at.own(cwd, [...args, 'rev-parse', '--show-toplevel'])).stdout.trimEnd();
    expect(await top(at.launch, '-C', at.ticket)).toBe(at.ticket);
    expect(await top(at.launch, '-c', 'a.b=c', '-C', at.ticket, '-C', 'libs', '-C', 'api')).toBe(at.part);
    expect(await top(at.part, '-C', '', '-C', '../..')).toBe(at.ticket);
    const link = join(tempDir(), 'link');
    symlinkSync(at.part, link);
    expect(await top(link)).toBe(at.part);
    expect(await top(at.launch, '-C', link, '-C', 'src')).toBe(at.part);
    // What the shell of the program would otherwise do itself: go to the last folder, or look in another one.
    mkdirSync(join(at.ticket, '-'), { recursive: true });
    expect(await top(at.ticket, '-C', '-')).toBe(at.ticket);
    expect((await at.own(at.ticket, ['-C', 'refs', 'status'], { CDPATH: at.outer.clone })).stderr).toBe("fatal: cannot change to './refs'\n");
  });

  test('refuses every other folder, one behind a link in the worktree too', async () => {
    const { dir } = await newUpstream();
    expect(await at.own(dir, LOOK)).toEqual(refusedIn(dir, 'status'));
    symlinkSync(dir, join(at.ticket, 'out'));
    expect((await at.system(join(at.ticket, 'out'), LOOK)).code).toBe(0);
    expect(await at.own(join(at.ticket, 'out'), LOOK)).toEqual(refusedIn(dir, 'status'));
    expect(await at.own(at.ticket, ['-C', 'out', ...LOOK])).toEqual(refusedIn(dir, 'status'));
    expect((await at.own(at.home, LOOK)).code).toBe(128);
    // A folder whose name only begins like that of the worktree.
    mkdirSync(`${at.ticket} 2`);
    expect(await at.own(`${at.ticket} 2`, LOOK)).toEqual(refusedIn(`${at.ticket} 2`, 'status'));
  });

  test('refuses another repo that the call names, and takes the ticket\'s own', async () => {
    const { dir } = await newUpstream();
    const git = join(dir, '.git');
    // `-` is how the list says that a folder has no repo.
    await initRepo(join(at.ticket, '-'), { bare: true });
    for (const args of [[`--git-dir=${git}`], ['--git-dir', git], ['--git-dir', '.git'], ['--git-dir=-'], ['--git-dir', '-'], ['--git-dir=/dev/null'], [`--work-tree=${dir}`], ['--work-tree', dir], ['--work-tree=src']]) {
      expect(await at.own(at.ticket, [...args, 'rev-parse', 'HEAD'])).toEqual(refusedIn(at.ticket, 'rev-parse'));
    }
    expect(await at.own(at.ticket, [`--exec-path=${dir}`, 'rev-parse', 'HEAD'])).toEqual(refusedIn(at.ticket, '--exec-path'));
    for (const env of [{ GIT_DIR: git }, { GIT_DIR: '-' }, { GIT_WORK_TREE: dir }, { GIT_COMMON_DIR: git }] as Record<string, string>[]) {
      expect(await at.own(at.ticket, LOOK, env)).toEqual(refusedIn(at.ticket, 'status'));
    }
    // `.` is the worktree only in its own folder.
    expect(await at.own(join(at.ticket, 'src'), ['--work-tree=.', 'status'])).toEqual(refusedIn(join(at.ticket, 'src'), 'status'));
    for (const args of [['--git-dir='], ['--git-dir', ''], ['--work-tree=']]) expect((await at.own(at.ticket, [...args, 'status'])).stderr).toStartWith('fatal: the git of a run');
    const { code, stdout } = await at.own(at.ticket, [`--git-dir=${at.outer.data}`, `--work-tree=${at.ticket}`, 'rev-parse', '--absolute-git-dir'], { GIT_DIR: at.outer.data });
    expect([code, stdout]).toEqual([0, `${at.outer.data}\n`]);
  });

  test('makes no other repo, and says why', async () => {
    const other = tempDir();
    const clone = join(tempDir(), 'copy');
    for (const args of [['init'], ['init', '-q', other], ['init-db'], ['clone', at.outer.clone, clone], ['worktree', 'add', clone], ['worktree', 'remove', at.part], ['upload-pack', other]]) {
      expect(await at.own(at.ticket, args)).toEqual(refusedIn(at.ticket, args[0] === 'init' ? args.join(' ') : args[0]!));
    }
    expect(await at.own(other, ['init', '-q'])).toEqual(refusedIn(other, 'init -q'));
    expect([existsSync(clone), existsSync(join(other, '.git'))]).toEqual([false, false]);
    // A name that only looks like one of these commands.
    expect((await at.own(at.ticket, ['log', '-1', '--format=%s', 'main', '--', 'init'])).code).toBe(0);
  });

  test('shows no secret of a call it refuses', async () => {
    for (const args of [['clone', 'https://ana:example-token@github.com/acme/api.git'], ['-c', 'http.extraHeader=example-token', 'init'], ['-c', 'http.extraHeader=example-token', '-C', '/', 'fetch', 'https://ana:example-token@github.com/acme/api.git']]) {
      const { code, stderr } = await at.own(at.ticket, args);
      expect([code, stderr]).toEqual([128, expect.stringContaining('It was refused in')]);
      expect(stderr).not.toContain('example-token');
    }
  });

  test('refuses to look into submodules, however short the option is written', async () => {
    for (const option of ['--recurse-submodules', '--recurse-submodules=yes', '--recurse-', '--recurse', '--recurs', '--rec']) {
      expect(await at.own(at.ticket, ['ls-files', option])).toEqual(refusedIn(at.ticket, 'ls-files'));
    }
    expect((await at.own(at.ticket, ['grep', '--recursive', 'example'])).stdout).toContain('README.md');
  });

  test('is not led to the repo around a submodule by a name in other letters', async () => {
    const other = join(at.ticket, 'LIBS/API');
    // Only on a disk that takes them for the same, as a Mac's is by default.
    if (!existsSync(other)) return;
    for (const [cwd, args] of [[other, []], [at.launch, ['-C', other]], [at.ticket, ['-C', 'LIBS', '-C', 'API']]] as [string, string[]][]) {
      const call = `cd "$1" && shift && exec git "$@" rev-parse --show-toplevel`;
      const { stdout } = await exec('/bin/sh', ['-c', call, 'sh', cwd, ...args], { cwd: '/', env: { PATH: `${at.bin}${delimiter}${SYSTEM_PATH}`, ...gitEnvironment() }, timeoutMs: 20_000 });
      expect(stdout).toBe(`${at.part}\n`);
    }
  });

  test('fetches from no repo on this machine', async () => {
    const { url } = await newUpstream();
    const { code, stderr } = await at.own(at.ticket, ['fetch', url, 'main']);
    expect([code, stderr]).toEqual([128, expect.stringContaining("transport 'file' not allowed")]);
    expect((await at.system(at.ticket, ['fetch', url, 'main'])).code).toBe(0);
  });

  test('gives the arguments and the input on as they are', async () => {
    const text = `a 'b' "c" $(touch ran) \`touch ran\` * \\n`;
    const { stdout } = await at.own(at.ticket, ['-c', `example.text=${text}`, 'config', '--get', 'example.text']);
    expect(stdout).toBe(`${text}\n`);
    const piped = (path: string) => exec('/bin/sh', ['-c', 'printf "one\\ntwo" | git hash-object --stdin'], { cwd: at.ticket, env: { PATH: path, ...gitEnvironment() }, timeoutMs: 20_000 });
    expect(await piped(`${at.bin}${delimiter}${SYSTEM_PATH}`)).toEqual(await piped(SYSTEM_PATH));
    expect(existsSync(join(at.ticket, 'ran'))).toBe(false);
  });

  test('lets git start itself for the same repo: stash, commit, rebase and gc work, and say nothing of a refusal', async () => {
    const own = await runAt();
    for (const folder of [own.ticket, own.part]) {
      const change = () => writeFileSync(join(folder, 'src/a.txt'), `${Math.random()}\n`);
      for (const [cwd, args] of [
        [folder, ['stash']], [folder, ['stash', 'pop']], [join(folder, 'src'), ['stash']], [folder, ['commit', '--quiet', '--all', '--allow-empty', '--message', 'x']],
        [folder, ['rebase', '--force-rebase', '--autostash', 'HEAD~1']], [folder, ['gc', '--quiet']], [folder, ['maintenance', 'run', '--quiet']],
      ] as [string, string[]][]) {
        if (args[1] !== 'pop') change();
        const { code, stderr } = await own.own(cwd, [...AS_ANA, ...args]);
        expect({ args, code, refused: stderr.includes('refused') }).toEqual({ args, code: 0, refused: false });
      }
    }
    // Only git itself may clear away worktrees.
    expect(await own.own(own.ticket, ['worktree', 'prune'])).toEqual(refusedIn(own.ticket, 'worktree'));
  });

  test('is not written into a folder with a colon in its name, which would end its place in the PATH', async () => {
    await expect(writeRunGit(join(tempDir(), 'a:b'), [])).rejects.toThrow('colon');
  });

  test('is not written for a folder whose name has a line break', async () => {
    const folder = join(tempDir(), 'one\ntwo');
    mkdirSync(folder);
    await expect(writeRunGit(join(tempDir(), 'git'), [{ folder }])).rejects.toThrow('line break');
  });
});

describe('escape: a planted repo', () => {
  /** A repo in `folder` whose settings start a program when git looks for changes. */
  async function plant(folder: string) {
    const mark = join(tempDir(), 'ran');
    const program = writeProgram(join(tempDir(), 'program'), `#!/bin/sh\ntouch '${mark}'\nexec cat\n`);
    mkdirSync(folder, { recursive: true });
    await initRepo(folder);
    await commit(folder, { 'a.txt': 'one\n', 'README.md': 'planted\n' });
    mkdirSync(join(folder, '.git', 'info'), { recursive: true });
    writeFileSync(join(folder, '.git', 'info', 'attributes'), '* filter=planted\n');
    await new Git(join(folder, '.git')).text(['config', 'filter.planted.clean', program]);
    const change = () => writeFileSync(join(folder, 'a.txt'), 'two\n');
    change();
    return { git: join(folder, '.git'), ran: () => { const did = existsSync(mark); rmSync(mark, { force: true }); change(); return did; } };
  }
  const lead = (folder: string, to: string) => { rmSync(join(folder, '.git'), { recursive: true, force: true }); writeFileSync(join(folder, '.git'), `gitdir: ${to}\n`); };

  for (const [what, place] of [['the worktree', 'ticket'], ['a submodule\'s folder', 'part']] as const) {
    test(`the .git file of ${what} leads to it`, async () => {
      const at = await runAt();
      const { git, ran } = await plant(join(at.ticket, 'planted'));
      writeFileSync(join(at[place], 'a.txt'), 'two\n');
      lead(at[place], git);
      for (const folder of [at[place], join(at[place], 'src')]) {
        await at.system(folder, LOOK);
        expect(ran()).toBe(true);
        expect((await at.own(folder, LOOK)).code).toBe(0);
        expect((await at.own(at.launch, ['-C', folder, ...LOOK])).code).toBe(0);
        expect(ran()).toBe(false);
      }
    });
  }

  test('it takes the place of the .git file, or of a submodule\'s whole folder', async () => {
    const at = await runAt();
    renameSync(at.part, `${at.part}-old`);
    const { ran } = await plant(at.part);
    await at.system(at.part, LOOK);
    expect(ran()).toBe(true);
    expect((await at.own(at.part, ['rev-parse', '--absolute-git-dir'])).stdout).toBe(`${at.inner.data}\n`);
    expect((await at.own(at.part, LOOK)).code).toBe(0);
    expect(ran()).toBe(false);
  });

  test('it is in any other folder of the worktree', async () => {
    const at = await runAt();
    const folder = join(at.ticket, 'src/planted');
    const { ran } = await plant(folder);
    await at.system(folder, LOOK);
    expect(ran()).toBe(true);
    expect((await at.own(folder, ['rev-parse', '--absolute-git-dir'])).stdout).toBe(`${at.outer.data}\n`);
    await at.own(folder, LOOK);
    expect(ran()).toBe(false);
  });

  test('a step added it to the index, so that git itself looks into it', async () => {
    const at = await runAt();
    const folder = join(at.ticket, 'src/planted');
    const { ran } = await plant(folder);
    expect((await at.own(at.ticket, ['add', 'src/planted'])).code).toBe(0);
    ran();
    for (const args of [LOOK, ['diff'], ['diff', '--submodule=diff'], ['add', 'src'], ['commit', '--message', 'x'], ['submodule', 'status'], ['commit', '--all', '--message', 'x']]) {
      await at.own(at.ticket, [...AS_ANA, ...args]);
      expect({ args, ran: ran() }).toEqual({ args, ran: false });
    }
    // Not silent: the git that was started for the other repo says it.
    expect((await at.own(at.ticket, LOOK)).stderr).toContain(`It was refused in ${folder}: git status`);
    const inside = ['grep', '--recurse-submodules', 'one'];
    expect(await at.own(at.ticket, inside)).toEqual(refusedIn(at.ticket, 'grep'));
    await at.system(at.ticket, LOOK);
    expect(ran()).toBe(true);
  });

  test('the .git file names it as the main repo, and Archon calls git there', async () => {
    const at = await runAt();
    const main = join(at.ticket, 'main');
    const { git, ran } = await plant(main);
    lead(at.ticket, join(git, 'worktrees', 'x'));
    for (const folder of [main, git]) {
      const looks = [LOOK, [`--git-dir=${git}`, `--work-tree=${main}`, ...LOOK]];
      for (const args of looks) await at.own(folder, args);
      expect(ran()).toBe(false);
    }
    expect((await at.own(main, ['rev-parse', '--absolute-git-dir'])).stdout).toBe(`${at.outer.data}\n`);
    await at.system(main, LOOK);
    expect(ran()).toBe(true);
    // The same outside the worktree, where the name of the repo leads to.
    const outside = tempDir();
    const other = await plant(outside);
    expect(await at.own(outside, LOOK)).toEqual(refusedIn(outside, 'status'));
    expect(other.ran()).toBe(false);
    await at.system(outside, LOOK);
    expect(other.ran()).toBe(true);
  });
});
