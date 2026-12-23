import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join, relative } from 'node:path';
import { exec, findProgram } from '../src/exec.ts';
import { carelessGit, findGitLfs, Git, initRepo, type Lfs } from '../src/git.ts';
import { AUTHOR, commit, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { describeLfs, type LfsServer, lfsServer } from './lfs-server.ts';

setDefaultTimeout(30_000);

/** A program that leaves a mark when it is run. */
function trap(dir = tempDir()) {
  const mark = join(dir, 'mark');
  return { program: writeProgram(join(dir, 'trap.sh'), `#!/bin/sh\ntouch '${mark}'\nexit 1\n`), ran: () => existsSync(mark) };
}

/** Runs code in a process with the environment of a user whose settings and shell are full of traps. */
function runAs(env: Record<string, string>, code: string) {
  const script = `import { Git, initRepo } from '${join(import.meta.dir, '..', 'src', 'git.ts')}';\n${code}`;
  return exec(process.execPath, ['--no-env-file', '-e', script], { cwd: '/', env: { PATH: '/usr/bin:/bin', ...env }, timeoutMs: 20_000 });
}

describe('settings', () => {
  test('hooks, a credential helper and another address in the settings of the user have no effect', async () => {
    const upstream = await newUpstream();
    const home = tempDir();
    const { program, ran } = trap();
    const hooks = join(home, 'hooks');
    mkdirSync(hooks);
    for (const hook of ['reference-transaction', 'pre-commit']) writeProgram(join(hooks, hook), `#!/bin/sh\n'${program}'\n`);
    writeFileSync(
      join(home, '.gitconfig'),
      `[core]\n\thooksPath = ${hooks}\n[credential]\n\thelper = !${program}\n[url "ext::${program} "]\n\tinsteadOf = file://\n[protocol "ext"]\n\tallow = always\n`
    );
    const clone = join(tempDir(), 'clone.git');
    const fetch = `
      await initRepo(${JSON.stringify(clone)}, { bare: true });
      await new Git(${JSON.stringify(clone)}, { protocol: 'file' }).text(['fetch', ${JSON.stringify(upstream.url)}, '+refs/heads/main:refs/remotes/origin/main']);`;
    expect(await runAs({ HOME: home }, fetch)).toMatchObject({ code: 0, stderr: '' });
    expect(ran()).toBe(false);

    // The same with the settings of the user.
    const careless = await exec('/usr/bin/git', ['fetch', upstream.url], { cwd: clone, env: { HOME: home, PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 });
    expect(careless.code).not.toBe(0);
    expect(ran()).toBe(true);
  });

  test('GIT_DIR and GIT_SSH_COMMAND in the shell have no effect', async () => {
    const upstream = await newUpstream();
    const { program, ran } = trap();
    const code = `console.log((await new Git(${JSON.stringify(join(upstream.dir, '.git'))}).text(['rev-parse', '--absolute-git-dir'])).trim());
      await new Git(${JSON.stringify(join(upstream.dir, '.git'))}).text(['ls-remote', 'ssh://acme.example/x']).catch(error => console.log(error.message));`;
    const { stdout } = await runAs({ HOME: tempDir(), GIT_DIR: tempDir(), GIT_SSH_COMMAND: program }, code);
    expect(stdout).toStartWith(`${join(upstream.dir, '.git')}\n`);
    expect(stdout).toContain("transport 'ssh' not allowed");
    expect(ran()).toBe(false);
  });

  test('only HTTPS is allowed, and nothing is run for another kind of address', async () => {
    const upstream = await newUpstream();
    const { program, ran } = trap();
    const git = new Git(join(upstream.dir, '.git'));
    await expect(git.text(['ls-remote', `ext::${program}`])).rejects.toThrow("transport 'ext' not allowed");
    await expect(git.text(['ls-remote', upstream.url])).rejects.toThrow("transport 'file' not allowed");
    await expect(git.text(['ls-remote', 'http://127.0.0.1:9/x'])).rejects.toThrow("transport 'http' not allowed");
    expect(ran()).toBe(false);
  });

  test('a repo that needs a sign-in fails without waiting for one', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="example"' } }),
    });
    try {
      const git = new Git(join((await newUpstream()).dir, '.git'), { protocol: 'http' });
      const started = performance.now();
      await expect(git.text(['ls-remote', `http://127.0.0.1:${server.port}/acme/webshop.git`], { network: true })).rejects.toThrow('terminal prompts disabled');
      expect(performance.now() - started).toBeLessThan(10_000);
    } finally {
      await server.stop(true);
    }
  });

  test('a failure shows what git said, and an accepted exit code is none', async () => {
    const git = new Git(join((await newUpstream()).dir, '.git'));
    await expect(git.text(['rev-parse', '--verify', 'refs/heads/nothing'])).rejects.toThrow('git rev-parse failed in');
    expect((await git.run(['rev-parse', '--quiet', '--verify', 'refs/heads/nothing'], { accept: [0, 1] })).code).toBe(1);
  });

  test('the author of a commit is the one the caller names', async () => {
    const upstream = await newUpstream();
    await commit(upstream.dir, { 'more.txt': 'more' });
    const git = new Git(join(upstream.dir, '.git'));
    expect(await git.text(['log', '-1', '--format=%an <%ae> %cn <%ce>'])).toBe(`${AUTHOR.name} <${AUTHOR.email}> ${AUTHOR.name} <${AUTHOR.email}>\n`);
  });

  test('carelessGit, the control of other tests, does follow the settings of a repo', async () => {
    const dir = join(tempDir(), 'repo');
    await initRepo(dir);
    const { program, ran } = trap();
    await new Git(join(dir, '.git')).text(['config', 'core.fsmonitor', program]);
    writeFileSync(join(dir, 'a'), 'a');
    await carelessGit(dir, ['add', '.']);
    await carelessGit(dir, ['status']);
    expect(ran()).toBe(true);
  });
});

describe('stopping a program', () => {
  const start = (script: string, options: { timeoutMs: number; graceMs?: number; signal?: AbortSignal }) =>
    exec('/bin/bash', ['-c', script], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, ...options });

  test('one that ends when asked can clean up', async () => {
    const file = join(tempDir(), 'cleaned');
    const started = performance.now();
    const result = await start(`trap 'touch ${file}; exit 0' TERM; while :; do sleep 0.05; done`, { timeoutMs: 300, graceMs: 5_000 });
    expect(result.timedOut).toBe(true);
    expect(existsSync(file)).toBe(true);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  test('one that does not is killed after the time it was given', async () => {
    const started = performance.now();
    const result = await start(`trap '' TERM; while :; do sleep 0.05; done`, { timeoutMs: 200, graceMs: 1_000 });
    expect(result).toMatchObject({ timedOut: true, code: null });
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_200);
  });

  test('without that time it is killed at once, also by a signal', async () => {
    const file = join(tempDir(), 'cleaned');
    const script = `trap 'touch ${file}; exit 0' TERM; while :; do sleep 0.05; done`;
    expect(await start(script, { timeoutMs: 300 })).toMatchObject({ timedOut: true, code: null });
    expect(await start(script, { timeoutMs: 10_000, signal: AbortSignal.timeout(300) })).toMatchObject({ timedOut: true, code: null });
    expect(existsSync(file)).toBe(false);
  });
});

describe('programs of the user', () => {
  test('a relative entry on the PATH does not count', () => {
    const dir = tempDir();
    const program = writeProgram(join(dir, 'git-lfs'), '#!/bin/sh\n');
    expect(findGitLfs([relative(process.cwd(), dir), '.', ''].join(delimiter))).toBeUndefined();
    expect(findGitLfs(['bin', dir].join(delimiter))).toBe(program);
    expect(findProgram('git-lfs')).toBeUndefined();
  });
});

describeLfs('Git LFS', () => {
  const ATTRIBUTES = '*.bin filter=lfs diff=lfs merge=lfs -text\n';
  const servers: LfsServer[] = [];
  const server = () => {
    const made = lfsServer();
    servers.push(made);
    return made;
  };
  afterEach(async () => {
    for (const made of servers.splice(0)) await made.stop();
  });

  /** A bare clone and a worktree of a repo with an LFS file, and what the repo says in .lfsconfig. */
  async function checkedOut(lfs: Lfs, config: string) {
    const upstream = await newUpstream({ '.gitattributes': ATTRIBUTES, 'logo.bin': 'the real logo' }, lfs);
    const commitId = await commit(upstream.dir, { '.lfsconfig': config }, { lfs });
    const clone = join(tempDir(), 'clone.git');
    const worktree = join(tempDir(), 'worktree');
    await initRepo(clone, { bare: true });
    const git = new Git(clone, { lfs, protocol: 'file' });
    await git.text(['fetch', '--quiet', upstream.url, '+refs/heads/main:refs/remotes/origin/main']);
    const add = async () => {
      await git.lfs(['fetch', lfs.url, commitId], { network: true });
      await git.text(['worktree', 'add', '--quiet', '-b', 'example', worktree, commitId]);
      return git.at(join(clone, 'worktrees', 'worktree'), worktree);
    };
    return { clone, worktree, add, commitId };
  }

  test('files come from the address of the factory, whatever .lfsconfig says', async () => {
    const [good, planted] = [server(), server()];
    const { clone, worktree, add, commitId } = await checkedOut(good.lfs, `[lfs]\n\turl = ${planted.lfs.url}\n\tfetchexclude = *.bin\n`);
    good.requests.length = 0;
    const git = await add();
    expect(readFileSync(join(worktree, 'logo.bin'), 'utf8')).toBe('the real logo');
    expect(await git.text(['status', '--porcelain'])).toBe('');
    expect(good.requests.map(request => request.split(' ')[0])).toEqual(['POST', 'GET']);
    expect(planted.requests).toEqual([]);
    expect(existsSync(join(clone, 'hooks'))).toBe(false);

    // The same with the filter alone, as git-lfs sets itself up for a user.
    const env = {
      PATH: '/usr/bin:/bin', HOME: tempDir(), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'filter.lfs.smudge', GIT_CONFIG_VALUE_0: `'${good.lfs.program}' smudge -- %f`,
    };
    rmSync(join(clone, 'lfs'), { recursive: true });
    writeFileSync(join(worktree, '.lfsconfig'), `[lfs]\n\turl = ${planted.lfs.url}\n`);
    rmSync(join(worktree, 'logo.bin'));
    await exec('/usr/bin/git', ['checkout', commitId, '--', 'logo.bin'], { cwd: worktree, env, timeoutMs: 20_000 });
    expect(planted.requests.length).toBeGreaterThan(0);
  });

  test('a program named behind a rewritten .git file or in .lfsconfig is not run', async () => {
    const { program, ran } = trap();
    const good = server();
    const { worktree, add } = await checkedOut(good.lfs, `[lfs]\n\tstandalonetransferagent = x\n[lfs "customtransfer.x"]\n\tpath = ${program}\n`);
    const git = await add();
    const planted = join(tempDir(), 'planted');
    await initRepo(planted);
    const config = { 'filter.lfs.process': program, 'filter.lfs.clean': program, 'lfs.standalonetransferagent': 'x', 'lfs.customtransfer.x.path': program };
    for (const [key, value] of Object.entries(config)) await new Git(join(planted, '.git')).text(['config', key, value]);
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(planted, '.git')}\n`);
    writeFileSync(join(worktree, 'logo.bin'), 'a new logo');

    await git.text(['add', '--all']);
    await git.text(['commit', '--quiet', '-m', 'example'], { author: AUTHOR });
    await git.text(['reset', '--quiet', '--hard', 'HEAD']);
    await git.lfs(['push', good.lfs.url, 'example'], { network: true });
    expect(await git.text(['cat-file', '-p', 'HEAD:logo.bin'])).toStartWith('version https://git-lfs.github.com/spec/v1\n');
    expect(readFileSync(join(worktree, 'logo.bin'), 'utf8')).toBe('a new logo');
    expect(ran()).toBe(false);

    await carelessGit(worktree, ['add', 'logo.bin']);
    expect(ran()).toBe(true);
  });

  test('a program whose path holds a space and a quote works', async () => {
    const good = server();
    const folder = join(tempDir(), "it's a folder");
    mkdirSync(folder);
    symlinkSync(good.lfs.program, join(folder, 'git-lfs'));
    const { worktree, add } = await checkedOut({ ...good.lfs, program: findGitLfs(folder)! }, '');
    await add();
    expect(readFileSync(join(worktree, 'logo.bin'), 'utf8')).toBe('the real logo');
  });
});

/** The lines that start git or git-lfs: they name the program in a string. An option called git-lfs is no start. */
function startsGit(source: string): string[] {
  const named = /(['"`])(?:[^'"`\s]*\/)?git(?:-lfs)?(?:\1| )/;
  return source.split('\n').filter(line => named.test(line.replace(/\['git-lfs'\]|^\s*'git-lfs':/g, '').replace(/new Error\(.*$/, '')));
}

test('only src/git.ts starts git or git-lfs, and src/run-git.ts writes the git of a run', () => {
  for (const line of ["exec('/usr/bin/git', [])", 'spawn("git", args)', "Bun.which('git-lfs')", '`git status`', "exec('/bin/sh', ['-c', 'git status'])"]) {
    expect(startsGit(line)).toEqual([line]);
  }
  const src = join(import.meta.dir, '..', 'src');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter(file => file.endsWith('.ts'));
  const found = files.filter(file => startsGit(readFileSync(join(src, file), 'utf8')).length > 0);
  expect(found.sort()).toEqual(['git.ts', 'run-git.ts']);
});

// Design decision 8 of existing-pull-requests: the factory's own trial merge decides whether a pull request conflicts with its base.
describe('a trial merge', () => {
  test('tells a conflict and its files without touching the worktree, the index or a branch', async () => {
    const upstream = await newUpstream({ 'README.md': 'example\n', 'cart.ts': 'one\n' });
    const git = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir });
    const branch = await commit(upstream.dir, { 'cart.ts': 'two\n' }, { branch: 'feature' });
    await git.text(['checkout', '--quiet', 'main']);
    const main = await commit(upstream.dir, { 'cart.ts': 'three\n', 'other.ts': 'new\n' });
    await git.text(['checkout', '--quiet', 'feature']);
    writeFileSync(join(upstream.dir, 'local.txt'), 'not committed\n');
    const status = async () => await git.text(['status', '--porcelain', '--untracked-files=all']);
    const [before, index] = [await status(), readFileSync(join(upstream.dir, '.git', 'index'))];

    // As the factory's clone is: git data without a worktree.
    const data = new Git(join(upstream.dir, '.git'));
    const conflict = await data.run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', branch, main], { accept: [0, 1] });
    expect(conflict.code).toBe(1);
    expect(conflict.stdout.split('\0').filter(Boolean).slice(1)).toEqual(['cart.ts']);
    // Without a conflict: 0, and only the tree.
    const clean = await data.run(['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', main, `${main}~1`], { accept: [0, 1] });
    expect(clean.code).toBe(0);
    expect(clean.stdout.split('\0').filter(Boolean)).toHaveLength(1);

    expect(await status()).toBe(before);
    expect(readFileSync(join(upstream.dir, '.git', 'index'))).toEqual(index);
    expect(readFileSync(join(upstream.dir, 'cart.ts'), 'utf8')).toBe('two\n');
    expect((await git.text(['rev-parse', 'feature', 'main'])).trim().split('\n')).toEqual([branch, main]);
    expect(existsSync(join(upstream.dir, '.git', 'MERGE_HEAD'))).toBe(false);
  });
});

// Task 1.2 of developer-spec: what the worktree of a developer's spec and `wozka spec hand-off` take from git.
describe("a developer's spec", () => {
  test('git worktree add -b starts a new branch at a fetched commit that no local branch holds', async () => {
    const upstream = await newUpstream();
    const spec = await commit(upstream.dir, { 'openspec/changes/export-orders/proposal.md': 'Export orders\n' }, { branch: 'ana/export-orders' });
    await new Git(join(upstream.dir, '.git'), { worktree: upstream.dir }).text(['checkout', '--quiet', 'main']);
    // As the factory's clone is: git data without a worktree, with the commit under a ref that is no branch.
    const data = join(tempDir(), 'clone.git');
    await initRepo(data, { bare: true });
    const clone = new Git(data, { protocol: 'file' });
    await clone.text(['fetch', '--quiet', '--no-tags', upstream.url, `${spec}:refs/wozka/commits/${spec}`], { network: true });
    expect(await clone.text(['for-each-ref', '--format=%(refname)', 'refs/heads/'])).toBe('');

    const folder = join(tempDir(), '57');
    await clone.text(['worktree', 'add', '--quiet', '--lock', '-b', 'wozka/57-export-orders', folder, spec]);
    const worktree = new Git(join(data, 'worktrees', '57'), { worktree: folder });
    expect(await worktree.text(['symbolic-ref', 'HEAD'])).toBe('refs/heads/wozka/57-export-orders\n');
    expect((await worktree.text(['rev-parse', 'HEAD'])).trim()).toBe(spec);
    expect(readFileSync(join(folder, 'openspec/changes/export-orders/proposal.md'), 'utf8')).toBe('Export orders\n');
    expect(await worktree.text(['status', '--porcelain'])).toBe('');
    // The new branch is the only one, the spec's own branch is not made, and the worktree is locked.
    expect(await clone.text(['for-each-ref', '--format=%(refname)', 'refs/heads/'])).toBe('refs/heads/wozka/57-export-orders\n');
    expect(await clone.text(['worktree', 'list', '--porcelain'])).toContain(`worktree ${folder}\nHEAD ${spec}\nbranch refs/heads/wozka/57-export-orders\nlocked`);
    // A branch of that name is never taken over: -b refuses it.
    await expect(clone.text(['worktree', 'add', '--quiet', '--lock', '-b', 'wozka/57-export-orders', join(tempDir(), 'again'), spec])).rejects.toThrow('already exists');
  });

  test('git status --porcelain=v2 -z --untracked-files=all names a link, each file of a new folder and a deletion', async () => {
    const upstream = await newUpstream({ 'README.md': 'example\n', 'openspec/changes/old/proposal.md': 'old\n', 'openspec/changes/old/tasks.md': '- [ ] 1.1\n' });
    const { dir } = upstream;
    const git = new Git(join(dir, '.git'), { worktree: dir });
    const outside = tempDir();
    writeFileSync(join(outside, 'secret'), 'outside\n');
    mkdirSync(join(dir, 'openspec/changes/export-orders/specs/orders'), { recursive: true });
    writeFileSync(join(dir, 'openspec/changes/export-orders/proposal.md'), 'Export orders\n');
    writeFileSync(join(dir, 'openspec/changes/export-orders/specs/orders/spec.md'), 'spec\n');
    symlinkSync('../../../README.md', join(dir, 'openspec/changes/export-orders/link.md'));
    symlinkSync(outside, join(dir, 'openspec/changes/export-orders/folder'));
    rmSync(join(dir, 'openspec/changes/old/proposal.md'));
    // A tracked file that became a link.
    rmSync(join(dir, 'openspec/changes/old/tasks.md'));
    symlinkSync('../../../README.md', join(dir, 'openspec/changes/old/tasks.md'));

    const status = async () => (await git.text(['status', '--porcelain=v2', '-z', '--untracked-files=all'], { exactNames: true })).split('\0').filter(Boolean);
    const zeros = '0'.repeat(40);
    const [proposal, tasks] = (await git.text(['rev-parse', 'HEAD:openspec/changes/old/proposal.md', 'HEAD:openspec/changes/old/tasks.md'])).trim().split('\n');
    // `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>` for a tracked file, `? <path>` for one git does not know.
    expect(await status()).toEqual([
      `1 .D N... 100644 100644 000000 ${proposal} ${proposal} openspec/changes/old/proposal.md`,
      `1 .T N... 100644 100644 120000 ${tasks} ${tasks} openspec/changes/old/tasks.md`,
      // Each file of the new folder. A link git does not know is named without its mode, and a link to a folder is not followed.
      '? openspec/changes/export-orders/folder',
      '? openspec/changes/export-orders/link.md',
      '? openspec/changes/export-orders/proposal.md',
      '? openspec/changes/export-orders/specs/orders/spec.md',
    ]);
    // Only an lstat tells the new link from a file. Once added, the link has the mode 120000.
    expect(lstatSync(join(dir, 'openspec/changes/export-orders/link.md')).isSymbolicLink()).toBe(true);
    await git.text(['add', ':(top)openspec/changes/export-orders/link.md']);
    const link = (await git.text(['rev-parse', ':openspec/changes/export-orders/link.md'])).trim();
    expect(await status()).toContain(`1 A. N... 000000 120000 120000 ${zeros} ${link} openspec/changes/export-orders/link.md`);
  });
});
