import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { waitForLock } from '../src/lock.ts';
import { Clone, type CloneOptions, isOfTicket, onGitHub } from '../src/worktree/clone.ts';
import { checkedRepo, cloneFolder, newBranch, ticketFolder } from '../src/worktree/names.ts';
import { commit, newUpstream, type Upstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { describeLfs, type LfsServer, lfsServer } from './lfs-server.ts';

setDefaultTimeout(30_000);

const REPO = 'github.com/acme/webshop';

describe('folders', () => {
  const layout = layoutOf('/factory');

  test('follow from the repo and the ticket, in lower case', () => {
    expect(cloneFolder(layout, 'github.com/Acme/WebShop')).toBe('/factory/repos/github.com/acme/webshop.git');
    expect(cloneFolder(layout, 'github.com/acme/.github')).toBe('/factory/repos/github.com/acme/.github.git');
    expect(ticketFolder({ tracker: 'github.com/Acme/webshop', key: '12' })).toBe('github.com/acme/webshop/12');
    expect(ticketFolder({ tracker: 'acme.atlassian.net', key: 'PLAT-7' })).toBe('acme.atlassian.net/plat-7');
  });

  test.each([
    '', 'acme/webshop', 'github.com', 'github.com/acme', 'github.com/acme/webshop/more', 'gitlab.com/acme/webshop', 'github.com//webshop', 'github.com/acme/',
    'github.com/../webshop', 'github.com/acme/..', 'github.com/acme/.', 'github.com/acme/.git', 'github.com/-acme/webshop', 'github.com/acme/-webshop',
    'github.com/.acme/webshop', 'github.com/acme/web shop', 'github.com/acme/web\nshop', '/github.com/acme/webshop', 'https://github.com/acme/webshop',
  ])('%j is no repo', repo => {
    expect(() => checkedRepo(repo)).toThrow('is not a repo like');
    expect(() => cloneFolder(layout, repo)).toThrow('is not a repo like');
  });

  test.each([
    ['acme.atlassian.net', '..'], ['acme.atlassian.net', ''], ['acme.atlassian.net', '-7'], ['acme.atlassian.net', '.7'], ['acme.atlassian.net', 'a/b'],
    ['acme.atlassian.net', '12\n'], ['..', '12'], ['', '12'], ['-x', '12'], ['github.com', '12'], ['github.com/acme', '12'], ['acme.atlassian.net/x/y', '12'], ['github.com/acme/..', '12'],
  ])('%j with %j is no ticket', (tracker, key) => {
    expect(() => ticketFolder({ tracker, key })).toThrow('is not');
  });
});

describe('the name of a branch', () => {
  const words50 = 'one two three four five six seven eight nine ten el';
  test.each([
    ['12', 'Worktree manager', 'wozka/12-worktree-manager'],
    ['PLAT-7', 'Café: prices (incl. VAT) are wrong!', 'wozka/PLAT-7-cafe-prices-incl-vat-are-wrong'],
    ['12', '価格が間違っている', 'wozka/12'],
    ['12', '', 'wozka/12'],
    ['12', '---', 'wozka/12'],
    ['12', '-rf ../.. @{upstream} a..b', 'wozka/12-rf-upstream-a-b'],
    ['12', 'two\nlines\tand\u0000more', 'wozka/12-two-lines-and-more'],
    ['12', words50.slice(0, 50), 'wozka/12-one-two-three-four-five-six-seven-eight-nine-ten-e'],
    ['12', words50, 'wozka/12-one-two-three-four-five-six-seven-eight-nine-ten'],
    ['12', `${'x'.repeat(50)} y`, `wozka/12-${'x'.repeat(50)}`],
    ['12', 'x'.repeat(51), `wozka/12-${'x'.repeat(50)}`],
    ['12', `${'x'.repeat(49)} yy`, `wozka/12-${'x'.repeat(49)}`],
  ])('%s with the title %j', async (key, title, expected) => {
    const branch = newBranch(key, title);
    expect(branch).toBe(expected);
    const git = new Git(tempDir());
    expect((await git.text(['check-ref-format', '--branch', branch])).trim()).toBe(expected);
  });

  test('a branch belongs to a ticket with any title, and not to a longer key', () => {
    expect(['wozka/12', 'wozka/12-x', 'Wozka/12-X', 'wozka/123-x', 'wozka/1', 'x/wozka/12'].filter(name => isOfTicket(name, '12'))).toEqual([
      'wozka/12', 'wozka/12-x', 'Wozka/12-X',
    ]);
  });
});

describe('the lock of a clone', () => {
  test('two tasks of one process take turns', async () => {
    const path = join(tempDir(), 'lock');
    const order: string[] = [];
    const task = async (name: string) => {
      const unlock = await waitForLock(path, 'example', 10_000);
      order.push(`${name} starts`);
      await Bun.sleep(150);
      order.push(`${name} ends`);
      unlock();
    };
    await Promise.all([task('a'), task('b'), task('c')]);
    expect(order).toHaveLength(6);
    for (let i = 0; i < 6; i += 2) expect(order[i + 1]).toBe(order[i]!.replace('starts', 'ends'));
  });

  test('another process is waited for, not for ever, and one that was killed holds nothing', async () => {
    const path = join(tempDir(), 'lock');
    const holder = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'lock-holder.ts'), path], { stdout: 'pipe' });
    await holder.stdout.getReader().read();
    await expect(waitForLock(path, `another ticket in ${REPO}`, 300)).rejects.toThrow(`The factory is still busy with another ticket in ${REPO}. Nothing was changed.`);
    const waiting = waitForLock(path, 'example', 10_000);
    holder.kill('SIGKILL');
    (await waiting)();
  });
});

/** A factory folder whose repos come from `upstreams` on this machine. */
function factoryFor(upstreams: Record<string, Upstream>, lfsUrl = 'http://127.0.0.1:9/lfs') {
  const layout = layoutOf(tempDir());
  const options: CloneOptions = { remote: repo => ({ url: upstreams[repo]!.url, lfsUrl, protocol: 'file' }) };
  return { layout, options, use: <T>(work: (clone: Clone) => Promise<T>, repo = REPO) => Clone.use(layout, repo, options, work) };
}

describe('clone', () => {
  test('comes from GitHub over HTTPS', () => {
    expect(onGitHub(REPO)).toEqual({ url: `https://${REPO}.git`, lfsUrl: `https://${REPO}.git/info/lfs` });
  });

  test('is made when it is needed, and holds no address', async () => {
    const upstream = await newUpstream();
    const { layout, use } = factoryFor({ [REPO]: upstream });
    const head = await use(async clone => {
      await clone.fetch('main');
      return clone.fetched('main');
    });
    expect(head).toBe((await new Git(join(upstream.dir, '.git')).text(['rev-parse', 'main'])).trim());
    const dir = cloneFolder(layout, REPO);
    expect(readFileSync(join(dir, 'config'), 'utf8')).not.toContain('remote');
    expect(existsSync(join(dir, 'hooks'))).toBe(false);
    expect(readdirSync(layout.home)).toEqual(['repos']);
  });

  test('a fetch gets the latest commit, and the default branch can be renamed in between', async () => {
    const upstream = await newUpstream();
    const { use } = factoryFor({ [REPO]: upstream });
    const look = () =>
      use(async clone => {
        const { main } = await clone.remoteBranches();
        await clone.fetch(main!);
        return { main, commit: await clone.fetched(main!) };
      });
    expect((await look()).main).toBe('main');
    await new Git(join(upstream.dir, '.git')).text(['branch', '-m', 'main', 'trunk']);
    const latest = await commit(upstream.dir, { 'more.txt': 'more' });
    expect(await look()).toEqual({ main: 'trunk', commit: latest });
  });

  test('a clone that was interrupted is completed', async () => {
    const upstream = await newUpstream({ 'big.txt': 'x'.repeat(1000) });
    const { layout, use } = factoryFor({ [REPO]: upstream });
    // Killed right after the empty clone was made, and killed during the fetch.
    const source = join(import.meta.dir, '..', 'src');
    const code = `
      import { layoutOf } from '${source}/layout.ts';
      import { Clone } from '${source}/worktree/clone.ts';
      await Clone.use(layoutOf('${layout.home}'), '${REPO}', { remote: () => ({ url: '${upstream.url}', lfsUrl: '', protocol: 'file' }) }, async clone => {
        if (process.argv.at(-1) === 'fetch') { void clone.fetch('main'); await Bun.sleep(5); }
        process.kill(process.pid, 'SIGKILL');
      });`;
    for (const moment of ['init', 'fetch']) {
      const killed = await exec(process.execPath, ['--no-env-file', '-e', code, moment], { cwd: '/', env: {}, timeoutMs: 20_000 });
      expect(killed.code).toBeNull();
    }
    // Git outlives the process that was killed, for a moment.
    await Bun.sleep(500);
    await use(clone => clone.fetch('main'));
    await use(async clone => expect(await clone.fetched('main')).toBe(await commitOf(upstream)));
  });

  test('a branch that is not there is an error that names it', async () => {
    const { use } = factoryFor({ [REPO]: await newUpstream() });
    await expect(use(clone => clone.fetch('nothing'))).rejects.toThrow("couldn't find remote ref refs/heads/nothing");
  });

  test('while one repo is busy, another is not', async () => {
    const other = 'github.com/acme/api';
    const { use } = factoryFor({ [REPO]: await newUpstream(), [other]: await newUpstream() });
    let release = () => {};
    const busy = use(() => new Promise<void>(resolve => (release = resolve)));
    await use(clone => clone.fetch('main'), other);
    release();
    await busy;
  });
});

const commitOf = async (upstream: Upstream) => (await new Git(join(upstream.dir, '.git')).text(['rev-parse', 'HEAD'])).trim();

test('a repo without LFS needs no git-lfs, and one with it says so', async () => {
  const plain = await newUpstream({ '.gitattributes': '# *.bin filter=lfs\n*.txt text\n*.x filter=lfsx\n' });
  const nested = await newUpstream({ 'assets/.gitattributes': '*.bin filter=lfs -text\n', 'assets/a.bin': 'raw' });
  const { use } = factoryFor({ [REPO]: plain, 'github.com/acme/api': nested });
  const look = async (clone: Clone) => {
    await clone.fetch('main');
    await clone.fetchLfs(await clone.fetched('main'));
  };
  await use(look);
  await expect(use(look, 'github.com/acme/api')).rejects.toThrow(
    'github.com/acme/api keeps files in Git LFS, and git-lfs was not found on your PATH. Install it and try again: https://git-lfs.com'
  );
});

describeLfs('LFS files of a commit', () => {
  let server: LfsServer;
  afterEach(() => server.stop());

  async function withLfs() {
    server = lfsServer();
    const upstream = await newUpstream({ 'assets/.gitattributes': '*.bin filter=lfs -text\n', 'assets/a.bin': 'the real file' }, server.lfs);
    const { options, use } = factoryFor({ [REPO]: upstream }, server.lfs.url);
    options.gitLfs = server.lfs.program;
    server.requests.length = 0;
    const look = () =>
      use(async clone => {
        await clone.fetch('main');
        await clone.fetchLfs(await clone.fetched('main'));
      });
    return { look };
  }

  test('are downloaded once', async () => {
    const { look } = await withLfs();
    await look();
    expect(server.requests.filter(request => request.startsWith('GET'))).toHaveLength(1);
    await look();
    expect(server.requests.filter(request => request.startsWith('GET'))).toHaveLength(1);
  });

  test('one that is missing on the server is an error', async () => {
    const { look } = await withLfs();
    server.files.clear();
    await expect(look()).rejects.toThrow('This file is not on the example server');
  });

  test('a server that cannot be reached is an error', async () => {
    const { look } = await withLfs();
    await server.stop();
    await expect(look()).rejects.toThrow('connection refused');
  });
});
