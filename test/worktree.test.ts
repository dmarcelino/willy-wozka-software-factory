import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { carelessGit, Git, initRepo, type Lfs } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { waitForLock } from '../src/lock.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { findTicket, recordTicket, type Ref } from '../src/state/tickets.ts';
import { findWorktree, forgetWorktree, recordWorktree } from '../src/state/worktrees.ts';
import { CommitGone } from '../src/worktree/clone.ts';
import { cloneFolder, newBranch } from '../src/worktree/names.ts';
import { ensureWorktree, removeWorktree, updateWorktree, type Wanted, type WorktreeOptions } from '../src/worktree/worktrees.ts';
import { AUTHOR, commit, commitRaw, newUpstream, type Upstream } from './git-repos.ts';
import { keepsCaseApart, tempDir, writeProgram } from './helpers.ts';
import { standInGitHub, TOKEN } from './stand-in-github.ts';
import { describeLfs, type LfsServer, lfsServer } from './lfs-server.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const TICKET = { tracker: REPO, key: '12' };
const OTHER = { tracker: REPO, key: '13' };
const WANTED: Wanted = { repo: REPO, title: 'Worktree manager' };
const BRANCH = 'wozka/12-worktree-manager';
/** Nothing listens there. */
const NO_LFS = 'http://127.0.0.1:9/lfs';

/** A factory folder in which every repo comes from `upstream`, with tickets 12 and 13 recorded. */
async function factory(upstream?: Upstream, lfs?: Lfs) {
  const from = upstream ?? (await newUpstream({ 'README.md': 'example\n', 'src/cart.ts': 'one\ntwo\nthree\n' }));
  const layout = layoutOf(tempDir());
  const store = openStore(layout);
  for (const ticket of [TICKET, OTHER]) recordTicket(store, ticket);
  const options: WorktreeOptions = { layout, store, remote: () => ({ url: from.url, lfsUrl: lfs?.url ?? NO_LFS, protocol: 'file' }), gitLfs: lfs?.program };
  const clone = (repo = REPO) => new Git(cloneFolder(layout, repo));
  const folder = (ticket: Ref = TICKET) => join(layout.worktrees, ticket.tracker.toLowerCase(), ticket.key.toLowerCase());
  return {
    upstream: from,
    layout,
    store,
    options,
    folder,
    clone,
    ensure: (ticket: Ref = TICKET, wanted: Partial<Wanted> = {}) => ensureWorktree(options, ticket, { ...WANTED, ...wanted }),
    update: (ticket: Ref = TICKET) => updateWorktree(options, ticket, AUTHOR),
    /** An update that leaves a conflict for an agent. */
    leave: (ticket: Ref = TICKET) => updateWorktree(options, ticket, AUTHOR, { leaveConflict: true }),
    remove: (ticket: Ref = TICKET) => removeWorktree(options, ticket),
    /** Git on a worktree, the way the factory calls it. Finds the data by its usual name. */
    git: (ticket: Ref = TICKET) =>
      new Git(join(cloneFolder(layout, REPO), 'worktrees', ticket.key), { worktree: folder(ticket), lfs }),
    branches: async () => (await clone().text(['for-each-ref', '--format=%(refname)', 'refs/heads/', 'refs/wozka/'])).split('\n').filter(Boolean),
    /** The same calls in a process of their own, killed at a step. */
    drive: (call: string, killAt = '-', more: Record<string, unknown> = {}) => {
      const json = JSON.stringify({ home: layout.home, url: from.url, lfsUrl: lfs?.url ?? NO_LFS, gitLfs: lfs?.program, ticket: TICKET, wanted: WANTED, ...more });
      const args = ['--no-env-file', join(import.meta.dir, 'worktree-driver.ts'), call, killAt, json];
      return exec(process.execPath, args, { cwd: '/', env: {}, timeoutMs: 30_000 });
    },
  };
}
type Factory = Awaited<ReturnType<typeof factory>>;

/** Commits everything in a worktree, as a step of the factory does. */
async function commitAll(at: Factory, files: Record<string, string>, ticket: Ref = TICKET): Promise<string> {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(at.folder(ticket), name, '..'), { recursive: true });
    writeFileSync(join(at.folder(ticket), name), content);
  }
  await at.git(ticket).text(['add', '--all']);
  await at.git(ticket).text(['commit', '--quiet', '--message', 'work'], { author: AUTHOR });
  return head(at, ticket);
}
const head = async (at: Factory, ticket: Ref = TICKET) => (await at.git(ticket).text(['rev-parse', 'HEAD'])).trim();

/** Every file, folder and link under `dir` with its content and time. */
function snapshot(dir: string): Record<string, string> {
  const all: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    const content = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : stat.isFile() ? readFileSync(path, 'utf8') : 'folder';
    all[name] = stat.isDirectory() ? content : `${stat.mtimeMs} ${content}`;
  }
  return all;
}

/** A program that leaves a mark when it is run. */
function trap() {
  const dir = tempDir();
  const mark = join(dir, 'mark');
  return {
    program: writeProgram(join(dir, 'trap.sh'), `#!/bin/sh\ntouch '${mark}'\ncat\n`),
    ran: () => existsSync(mark),
    reset: () => rmSync(mark, { force: true }),
  };
}

describe('the record of a worktree', () => {
  const place = () => {
    const store = openStore(layoutOf(tempDir()));
    for (const ticket of [TICKET, OTHER]) recordTicket(store, ticket);
    return store;
  };
  const record = { repo: REPO, branch: BRANCH, base: 'main', folder: 'github.com/acme/webshop/12', ownBranch: true };

  test('a store of the previous form keeps what it holds', () => {
    const layout = layoutOf(tempDir());
    const old = openStore(layout, { steps: STEPS.slice(0, 1) });
    const ticket = recordTicket(old, TICKET);
    old.close();
    const store = openStore(layout);
    expect(findTicket(store, TICKET)).toEqual(ticket);
    expect(findWorktree(store, TICKET)).toBeUndefined();
  });

  test('a store from before the factory knew whose branch it is says that the factory created each', () => {
    const layout = layoutOf(tempDir());
    const before = STEPS.slice(0, STEPS.findIndex(step => step.includes('ADD COLUMN own_branch')));
    const old = openStore(layout, { steps: before });
    recordTicket(old, TICKET);
    old.transaction(db =>
      db.run("INSERT INTO worktree (ticket_id, repo, branch, base, folder, state, created_at) VALUES (1, ?, ?, 'main', 'github.com/acme/webshop/12', 'ready', '')", [REPO, BRANCH])
    );
    old.close();
    expect(findWorktree(openStore(layout), TICKET)).toMatchObject({ branch: BRANCH, ownBranch: true });
    // A release from before this step cannot use the store any more.
    expect(() => openStore(layout, { steps: before })).toThrow('was changed by a newer version of the factory');
  });

  test('a ticket has one, and a branch belongs to one ticket', () => {
    const store = place();
    recordWorktree(store, TICKET, record);
    expect(findWorktree(store, TICKET)).toEqual({ ...record, state: 'creating', ticket: 1 });
    expect(() => recordWorktree(store, TICKET, { ...record, branch: 'another' })).toThrow('UNIQUE');
    expect(() => recordWorktree(store, OTHER, { ...record, repo: 'github.com/Acme/Webshop' })).toThrow(
      `The branch ${BRANCH} of github.com/Acme/Webshop is in use by ticket 12 of ${REPO}`
    );
    recordWorktree(store, OTHER, { ...record, repo: 'github.com/acme/api' });
  });

  test('a state this version does not know is an error', () => {
    const layout = layoutOf(tempDir());
    const store = openStore(layout);
    recordTicket(store, TICKET);
    recordWorktree(store, TICKET, record);
    new Database(layout.state).run("UPDATE worktree SET state = 'later'");
    expect(() => findWorktree(store, TICKET)).toThrow('in a state this version does not know: later');
  });
});

describe('a new worktree', () => {
  test('starts from the latest commit of the default branch, with everything outside it', async () => {
    const at = await factory();
    const made = await at.ensure();
    expect(made).toEqual({ folder: at.folder(), branch: BRANCH, base: 'main', baseCommit: await head(at), updated: false });
    expect(findWorktree(at.store, TICKET)?.ownBranch).toBe(true);
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(await at.git().text(['symbolic-ref', 'HEAD'])).toBe(`refs/heads/${BRANCH}\n`);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(lstatSync(join(at.folder(), '.git')).isFile()).toBe(true);
    expect(readdirSync(at.layout.home).sort()).toEqual(['repos', 'state.db', 'worktrees']);

    const later = await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect((await at.ensure(OTHER)).baseCommit).toBe(later);
  });

  test('can start from another base branch, and stays with it', async () => {
    const at = await factory();
    await commit(at.upstream.dir, { 'next.txt': 'next' }, { branch: 'release/next' });
    const made = await at.ensure(TICKET, { base: 'release/next' });
    expect(made).toMatchObject({ base: 'release/next', branch: BRANCH });
    expect(existsSync(join(at.folder(), 'next.txt'))).toBe(true);
    await commit(at.upstream.dir, { 'later.txt': 'later' }, { branch: 'release/next' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(existsSync(join(at.folder(), 'later.txt'))).toBe(true);
  });

  test.each([
    [{ base: 'nothing' }, 'has no branch nothing to start from'],
    [{ branch: 'nothing' }, 'has no branch nothing'],
    [{ branch: 'main' }, 'main is the base branch of github.com/acme/webshop'],
    [{ base: '--upload-pack=x' }, '"--upload-pack=x" is not the name of a branch'],
    [{ branch: '@{-1}' }, '"@{-1}" is not the name of a branch'],
    [{ branch: 'a b' }, '"a b" is not the name of a branch'],
    [{ repo: 'github.com/acme/../x' }, 'is not a repo like'],
  ] as [Partial<Wanted>, string][])('%j fails and makes none', async (wanted, message) => {
    const at = await factory();
    await expect(at.ensure(TICKET, wanted)).rejects.toThrow(message);
    expect(existsSync(at.layout.worktrees)).toBe(false);
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
  });

  test('is not made for a ticket that is not recorded, or whose key is no plain name', async () => {
    const at = await factory();
    await expect(at.ensure({ tracker: REPO, key: '99' })).rejects.toThrow('is not recorded');
    const ticket = recordTicket(at.store, { tracker: REPO, key: '../../x' });
    await expect(at.ensure(ticket)).rejects.toThrow('is not the key of a ticket');
    expect(readdirSync(at.layout.home)).toEqual(['state.db']);
  });

  test('a repo without commits is an error', async () => {
    const dir = join(tempDir(), 'empty');
    await initRepo(dir);
    await expect((await factory({ dir, url: `file://${dir}` })).ensure()).rejects.toThrow('has no default branch');
  });

  test('a failure while the files are written leaves nothing behind', async () => {
    const at = await factory();
    mkdirSync(at.layout.worktrees, { recursive: true });
    chmodSync(at.layout.worktrees, 0o500);
    await expect(at.ensure()).rejects.toThrow('git worktree failed');
    chmodSync(at.layout.worktrees, 0o700);
    expect(await at.branches()).toEqual([]);
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
    await at.ensure();
  });
});

describe('asking again', () => {
  test('gives the same worktree with everything in it, also after the title changed', async () => {
    const at = await factory();
    const first = await at.ensure();
    writeFileSync(join(at.folder(), 'new.txt'), 'not committed');
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.ensure(TICKET, { title: 'Another title', base: 'main' })).toEqual(first);
    expect(readFileSync(join(at.folder(), 'new.txt'), 'utf8')).toBe('not committed');
    expect(existsSync(join(at.folder(), 'later.txt'))).toBe(false);
  });

  test.each([{ repo: 'github.com/acme/api' }, { base: 'develop' }, { branch: 'develop' }])('for something else is refused: %j', async wanted => {
    const at = await factory();
    await at.ensure();
    await expect(at.ensure(TICKET, wanted)).rejects.toThrow(`has a worktree already: ${BRANCH}, from main of ${REPO}`);
  });

  test('at the same moment in two processes gives both the same one', async () => {
    const at = await factory();
    const results = await Promise.all([1, 2].map(() => at.drive('ensure', '-', { at: Date.now() + 1_000 })));
    expect(results.map(({ code, stderr }) => ({ code, stderr }))).toEqual(Array(2).fill({ code: 0, stderr: '' }));
    expect(results[0]!.stdout).toBe(results[1]!.stdout);
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
  });

  test('six tickets of one repo at the same moment get six', async () => {
    const at = await factory();
    const keys = ['21', '22', '23', '24', '25', '26'];
    const tickets = keys.map(key => recordTicket(at.store, { tracker: REPO, key }));
    const moment = Date.now() + 1_500;
    const results = await Promise.all(tickets.map(ticket => at.drive('ensure', '-', { ticket, at: moment })));
    expect(results.map(({ code, stderr }) => ({ code, stderr }))).toEqual(Array(6).fill({ code: 0, stderr: '' }));
    expect(readdirSync(join(at.layout.worktrees, REPO)).sort()).toEqual(keys);
  });

  test('gives up when the clone stays in use, without having changed anything', async () => {
    const at = await factory();
    await at.ensure();
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    const before = snapshot(at.folder());
    const holder = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'lock-holder.ts'), `${cloneFolder(at.layout, REPO)}.lock`], { stdout: 'pipe' });
    await holder.stdout.getReader().read();
    await expect(updateWorktree({ ...at.options, waitMs: 200 }, TICKET, AUTHOR)).rejects.toThrow('still busy with another ticket');
    await expect(removeWorktree({ ...at.options, waitMs: 200 }, TICKET)).rejects.toThrow('still busy with another ticket');
    holder.kill('SIGKILL');
    await holder.exited;
    expect(snapshot(at.folder())).toEqual(before);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
  });

  test('the same number in two repos, or in two trackers, gives two folders', async () => {
    const at = await factory();
    const api = recordTicket(at.store, { tracker: 'github.com/acme/api', key: '12' });
    const jira = recordTicket(at.store, { tracker: 'acme.atlassian.net', key: 'PLAT-12' });
    const made = [await at.ensure(), await at.ensure(api, { repo: 'github.com/acme/api' }), await at.ensure(jira)];
    expect(made.map(({ folder }) => folder.replace(`${at.layout.worktrees}/`, ''))).toEqual([
      'github.com/acme/webshop/12', 'github.com/acme/api/12', 'acme.atlassian.net/plat-12',
    ]);
    expect(made[2]!.branch).toBe('wozka/PLAT-12-worktree-manager');
  });
});

describe('what the factory has no record of', () => {
  test('a branch on GitHub under another title is left alone', async () => {
    const at = await factory();
    const theirs = await commit(at.upstream.dir, { 'old.txt': 'old' }, { branch: BRANCH });
    await new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir }).text(['checkout', '--quiet', 'main']);
    await expect(at.ensure(TICKET, { title: 'Worktrees' })).rejects.toThrow(`has a branch ${BRANCH} already, but the factory has no record of it`);
    expect((await new Git(join(at.upstream.dir, '.git')).text(['rev-parse', BRANCH])).trim()).toBe(theirs);
    expect(existsSync(at.folder())).toBe(false);
  });

  test('a branch with a longer key is another ticket', async () => {
    const at = await factory();
    await new Git(join(at.upstream.dir, '.git')).text(['branch', 'wozka/123-checkout']);
    await at.ensure();
  });

  test('when the state was lost, the folder and the branch stay as they are', async () => {
    const at = await factory();
    await at.ensure();
    const work = await commitAll(at, { 'work.txt': 'work' });
    const before = snapshot(at.folder());
    at.store.close();
    rmSync(at.layout.state);
    const store = openStore(at.layout);
    recordTicket(store, TICKET);
    const again = () => ensureWorktree({ ...at.options, store }, TICKET, WANTED);
    await expect(again()).rejects.toThrow(`${at.folder()} is there already, but the factory has no record of it`);
    expect(snapshot(at.folder())).toEqual(before);

    renameSync(at.folder(), join(tempDir(), 'moved'));
    await expect(again()).rejects.toThrow(BRANCH);
    expect((await at.clone().text(['rev-parse', BRANCH])).trim()).toBe(work);
  });

  test('a recorded worktree whose folder was deleted is not replaced', async () => {
    const at = await factory();
    await at.ensure();
    rmSync(at.folder(), { recursive: true });
    await expect(at.ensure()).rejects.toThrow(`should be in ${at.folder()}, but that folder is not there`);
    await expect(at.update()).rejects.toThrow('that folder is not there');
    expect(existsSync(at.folder())).toBe(false);
    await at.remove();
    await at.ensure();
  });
});

describe('an existing branch', () => {
  const PR = { branch: 'deps/update-lodash' };
  async function withPr() {
    const at = await factory();
    const latest = await commit(at.upstream.dir, { 'lodash.txt': '5' }, { branch: PR.branch });
    await new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir }).text(['checkout', '--quiet', 'main']);
    return { at, latest };
  }

  test('is checked out at its latest commit, under its own name', async () => {
    const { at, latest } = await withPr();
    expect(await at.ensure(TICKET, PR)).toMatchObject({ branch: PR.branch, base: 'main' });
    // Not the factory's: the close never deletes it on GitHub.
    expect(findWorktree(at.store, TICKET)?.ownBranch).toBe(false);
    expect(await head(at)).toBe(latest);
    expect(await at.git().text(['symbolic-ref', 'HEAD'])).toBe(`refs/heads/${PR.branch}\n`);
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(existsSync(join(at.folder(), 'lodash.txt'))).toBe(true);
  });

  test('is refused when another ticket has it', async () => {
    const { at } = await withPr();
    await at.ensure(TICKET, PR);
    await expect(at.ensure(OTHER, PR)).rejects.toThrow(`The branch ${PR.branch} of ${REPO} is in use by ticket 12 of ${REPO}`);
    await at.remove();
    await at.ensure(OTHER, PR);
  });

  test('one that is in the clone without a record is left alone', async () => {
    const { at } = await withPr();
    const { baseCommit } = await at.ensure();
    await at.clone().text(['branch', PR.branch, baseCommit]);
    await expect(at.ensure(OTHER, PR)).rejects.toThrow(`has a branch ${PR.branch} already, but no record of it`);
    expect((await at.clone().text(['rev-parse', PR.branch])).trim()).toBe(baseCommit);
  });

  test('can have a name that starts with that of a branch that is gone', async () => {
    const { at } = await withPr();
    const git = new Git(join(at.upstream.dir, '.git'));
    await git.text(['branch', 'feature']);
    await at.ensure(TICKET, { branch: 'feature' });
    await at.remove();
    await git.text(['branch', '-D', 'feature']);
    await git.text(['branch', 'feature/a']);
    await at.ensure(TICKET, { branch: 'feature/a' });
  });
});

describe('a pull request', () => {
  const PULL = { branch: 'deps/update-lodash', follow: 'refs/heads/deps/update-lodash' };
  const FORK = { branch: 'wozka/pr-52', follow: 'refs/pull/52/head' };
  const upstreamGit = (at: Factory) => new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir });
  const upstreamRefs = async (at: Factory) => (await upstreamGit(at).text(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/'])).split('\n').filter(Boolean);

  /** A pull request of the repo's own branch, with one commit on it. */
  async function withPull() {
    const at = await factory();
    const first = await commit(at.upstream.dir, { 'lodash.txt': '5' }, { branch: PULL.branch });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    return { at, first };
  }

  /** Moves the head of pull request 52 from a fork, which GitHub keeps only at `refs/pull/52/head`, to a new commit. */
  async function forkPush(at: Factory, files: Record<string, string>, onto = 'main'): Promise<string> {
    const git = upstreamGit(at);
    await git.text(['branch', '--force', 'fork-scratch', onto]);
    const made = await commit(at.upstream.dir, files, { branch: 'fork-scratch' });
    await git.text(['checkout', '--quiet', 'main']);
    await git.text(['branch', '--quiet', '-D', 'fork-scratch']);
    await git.text(['update-ref', 'refs/pull/52/head', made]);
    return made;
  }

  describe('with a fix that waits on a branch of the factory\'s', () => {
    const FIX = 'wozka/pr-51-fix';
    const WITH_FIX = { ...PULL, fix: FIX };
    /** The pull request at `d1`, and the fix branch on GitHub at `f1`, a commit on top of it. */
    async function withFix() {
      const { at, first: d1 } = await withPull();
      await upstreamGit(at).text(['branch', FIX, d1]);
      const f1 = await commit(at.upstream.dir, { 'fix.ts': 'fixed' }, { branch: FIX });
      await upstreamGit(at).text(['checkout', '--quiet', 'main']);
      return { at, d1, f1 };
    }
    const moveTo = async (at: Factory, files: Record<string, string>, branch: string) => {
      const made = await commit(at.upstream.dir, files, { branch });
      await upstreamGit(at).text(['checkout', '--quiet', 'main']);
      return made;
    };

    test('it holds the head: the worktree holds the fix, also a new one, and nothing is dropped', async () => {
      const { at, d1, f1 } = await withFix();
      await at.ensure(TICKET, PULL);
      expect(await head(at)).toBe(d1);
      expect(await at.ensure(TICKET, WITH_FIX)).not.toHaveProperty('dropped');
      expect(await head(at)).toBe(f1);
      await at.remove();
      await at.ensure(TICKET, WITH_FIX);
      expect(await head(at)).toBe(f1);
      expect(await at.git().text(['symbolic-ref', 'HEAD'])).toBe(`refs/heads/${PULL.branch}\n`);
    });

    test('escape: it does not hold the head: the worktree holds the head, with nothing of the fix; control: once it holds it, the fix', async () => {
      const { at, f1 } = await withFix();
      await at.ensure(TICKET, WITH_FIX);
      const d2 = await moveTo(at, { 'lodash.txt': '6' }, PULL.branch);
      // The fix was pushed, so it is not said to be lost.
      expect(await at.ensure(TICKET, WITH_FIX)).not.toHaveProperty('dropped');
      expect(await head(at)).toBe(d2);
      expect(existsSync(join(at.folder(), 'fix.ts'))).toBe(false);
      await upstreamGit(at).text(['branch', '--force', FIX, d2]);
      const f2 = await moveTo(at, { 'fix.ts': 'fixed again' }, FIX);
      expect(f2).not.toBe(f1);
      await at.ensure(TICKET, WITH_FIX);
      expect(await head(at)).toBe(f2);
    });

    test('it is gone after its merge: the head; and a commit that was never pushed is dropped, and named', async () => {
      const { at, f1 } = await withFix();
      await at.ensure(TICKET, WITH_FIX);
      writeFileSync(join(at.folder(), 'mine.ts'), 'mine');
      await at.git().text(['add', 'mine.ts']);
      await at.git().text(['-c', 'user.name=Ana', '-c', 'user.email=ana@acme.example', 'commit', '--quiet', '-m', 'Mine']);
      const mine = await head(at);
      await upstreamGit(at).text(['branch', '--force', PULL.branch, f1]);
      await upstreamGit(at).text(['branch', '-D', FIX]);
      expect(await at.ensure(TICKET, WITH_FIX)).toMatchObject({ dropped: [mine] });
      expect(await head(at)).toBe(f1);
    });
  });

  test('a pull request from a fork: the head GitHub keeps for it, on wozka/pr-52, and the repo\'s branches are not touched', async () => {
    const at = await factory();
    const head52 = await forkPush(at, { 'patch.txt': 'from a fork' });
    const before = await upstreamRefs(at);
    expect(await at.ensure(TICKET, FORK)).toMatchObject({ branch: 'wozka/pr-52', base: 'main' });
    expect(await head(at)).toBe(head52);
    expect(await at.git().text(['symbolic-ref', 'HEAD'])).toBe('refs/heads/wozka/pr-52\n');
    expect(findWorktree(at.store, TICKET)).toMatchObject({ branch: 'wozka/pr-52', ownBranch: false });
    expect(await upstreamRefs(at)).toEqual(before);
    // The next run follows the fork's head when it moved.
    const next = await forkPush(at, { 'patch.txt': 'from a fork, again' }, head52);
    expect(await at.ensure(TICKET, FORK)).not.toHaveProperty('dropped');
    expect(await head(at)).toBe(next);
  });

  test("escape: a fork's branch named like one of the repo is not the repo's branch", async () => {
    const at = await factory();
    const release = await commit(at.upstream.dir, { 'release.txt': 'the repo\'s own' }, { branch: 'release' });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    // The fork's pull request names its branch `release` too: the factory never uses that name.
    const fork = await forkPush(at, { 'release.txt': 'the fork\'s' });
    await at.ensure(TICKET, FORK);
    expect(await head(at)).toBe(fork);
    expect(readFileSync(join(at.folder(), 'release.txt'), 'utf8')).toBe('the fork\'s');
    // Its record names wozka/pr-52, so a push could only go there, and the step push refuses a fork's before it connects.
    expect(findWorktree(at.store, TICKET)?.branch).toBe('wozka/pr-52');
    expect(await at.branches()).not.toContain('refs/heads/release');
    expect((await upstreamGit(at).text(['rev-parse', 'release'])).trim()).toBe(release);
    // Control: a pull request from the repo's own branch `release` works on that branch.
    await at.ensure(OTHER, { branch: 'release', follow: 'refs/heads/release' });
    expect(await head(at, OTHER)).toBe(release);
    expect(findWorktree(at.store, OTHER)).toMatchObject({ branch: 'release', ownBranch: false });
  });

  test('rebased by its author: the next run holds the new commit, with no merge of the old one', async () => {
    const { at, first } = await withPull();
    await at.ensure(TICKET, PULL);
    expect(await head(at)).toBe(first);
    const git = upstreamGit(at);
    await commit(at.upstream.dir, { 'later.txt': 'on main' });
    await git.text(['branch', '--force', PULL.branch, 'main']);
    const rebased = await commit(at.upstream.dir, { 'lodash.txt': '6' }, { branch: PULL.branch });
    await git.text(['checkout', '--quiet', 'main']);
    // The author's old commit is gone from GitHub, so it is named with the dropped ones.
    expect(await at.ensure(TICKET, PULL)).toMatchObject({ dropped: [first] });
    expect(await head(at)).toBe(rebased);
    expect((await at.git().text(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ')).toHaveLength(2);
    expect((await at.git().run(['merge-base', '--is-ancestor', first, 'HEAD'], { accept: [0, 1] })).code).toBe(1);
  });

  test('leftovers of a check: files that are not committed are gone at the next run, also ignored build output', async () => {
    const at = await factory();
    await commit(at.upstream.dir, { 'lodash.txt': '5', '.gitignore': 'dist/\n' }, { branch: PULL.branch });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    await at.ensure(TICKET, PULL);
    mkdirSync(join(at.folder(), 'dist'));
    writeFileSync(join(at.folder(), 'dist', 'bundle.js'), 'built');
    writeFileSync(join(at.folder(), 'notes.txt'), 'left by an agent');
    writeFileSync(join(at.folder(), 'lodash.txt'), 'changed and not committed');
    mkdirSync(join(at.folder(), '.wozka', 'out'), { recursive: true });
    writeFileSync(join(at.folder(), '.wozka', 'out', 'verdict.json'), '{}');
    expect(await at.ensure(TICKET, PULL)).not.toHaveProperty('dropped');
    for (const gone of ['dist', 'notes.txt', '.wozka']) expect(existsSync(join(at.folder(), gone))).toBe(false);
    expect(readFileSync(join(at.folder(), 'lodash.txt'), 'utf8')).toBe('5');
    expect(await at.git().text(['status', '--porcelain', '--ignored'])).toBe('');
  });

  test('a failed push: the next run starts from the branch on GitHub, and names the commit it dropped', async () => {
    const { at, first } = await withPull();
    await at.ensure(TICKET, PULL);
    const unpushed = await commitAll(at, { 'fix.txt': 'a fix that was never pushed' });
    expect(await at.ensure(TICKET, PULL)).toMatchObject({ dropped: [unpushed] });
    expect(await head(at)).toBe(first);
    expect(existsSync(join(at.folder(), 'fix.txt'))).toBe(false);
    // Nothing more to drop the time after.
    expect(await at.ensure(TICKET, PULL)).not.toHaveProperty('dropped');
  });

  test('a continued run keeps its own commits and files', async () => {
    const { at } = await withPull();
    await at.ensure(TICKET, PULL);
    const own = await commitAll(at, { 'fix.txt': 'committed by this run' });
    writeFileSync(join(at.folder(), 'notes.txt'), 'not yet committed');
    expect(await at.ensure(TICKET, { ...PULL, continuing: true })).not.toHaveProperty('dropped');
    expect(await head(at)).toBe(own);
    expect(readFileSync(join(at.folder(), 'notes.txt'), 'utf8')).toBe('not yet committed');
  });

  test('a merge that waits is dropped with the rest', async () => {
    const at = await factory();
    const first = await commit(at.upstream.dir, { 'src/cart.ts': 'one\nTWO\nthree\n' }, { branch: PULL.branch });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    await at.ensure(TICKET, PULL);
    await commit(at.upstream.dir, { 'src/cart.ts': 'one\n2\nthree\n' });
    expect(await at.leave()).toMatchObject({ result: 'conflict', waiting: true });
    await at.ensure(TICKET, PULL);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
    expect(await at.branches()).not.toContain(expect.stringMatching(/^refs\/wozka\//));
    expect(await head(at)).toBe(first);
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\nTWO\nthree\n');
  });

  test('the stand-in for GitHub keeps a fork\'s head as GitHub does, and its branch is no branch of the repo', async () => {
    const gitHub = await standInGitHub();
    try {
      const upstream = await newUpstream();
      const own = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir, protocol: 'file' });
      await own.text(['push', '--quiet', gitHub.dir, 'HEAD:refs/heads/main']);
      const fork = await commit(upstream.dir, { 'patch.txt': 'from a fork' }, { branch: 'patch-1' });
      // Its commit reaches the repo as GitHub's copy of a fork's head does, and no branch of it.
      await own.text(['push', '--quiet', gitHub.dir, `${fork}:refs/heads/scratch`]);
      await gitHub.git.text(['update-ref', '-d', 'refs/heads/scratch']);
      const pull = gitHub.act.pull({ head: 'patch-1', fork: 'someone/webshop', commit: fork });
      const answer = (await (await fetch(`${gitHub.address}/repos/acme/webshop/pulls/${pull.number}`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as Record<string, any>;
      expect(answer.head).toEqual({ ref: 'patch-1', sha: fork, repo: { full_name: 'someone/webshop' } });
      const layout = layoutOf(tempDir());
      const store = openStore(layout);
      const ticket = { tracker: REPO, key: String(pull.number) };
      recordTicket(store, ticket);
      const options: WorktreeOptions = { layout, store, tokens: async () => TOKEN, remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' }) };
      const made = await ensureWorktree(options, ticket, { repo: REPO, title: 'A fork', branch: `wozka/pr-${pull.number}`, follow: `refs/pull/${pull.number}/head` });
      expect((await new Git(join(cloneFolder(layout, REPO), 'worktrees', ticket.key), { worktree: made.folder }).text(['rev-parse', 'HEAD'])).trim()).toBe(fork);
      const moved = await commit(upstream.dir, { 'patch.txt': 'again' }, { branch: 'patch-1' });
      await own.text(['push', '--quiet', gitHub.dir, `${moved}:refs/heads/scratch`]);
      await gitHub.git.text(['update-ref', '-d', 'refs/heads/scratch']);
      gitHub.act.pushToFork(pull.number, moved);
      await ensureWorktree(options, ticket, { repo: REPO, title: 'A fork', branch: `wozka/pr-${pull.number}`, follow: `refs/pull/${pull.number}/head` });
      expect(readFileSync(join(made.folder, 'patch.txt'), 'utf8')).toBe('again');
      expect((await gitHub.git.text(['for-each-ref', '--format=%(refname)', 'refs/heads/'])).trim()).toBe('refs/heads/main');
    } finally {
      await gitHub.stop();
    }
  });

  test('a ref that is not the branch\'s own, or no head of a pull request, is refused before anything is made', async () => {
    const { at } = await withPull();
    for (const wanted of [
      { branch: PULL.branch, follow: 'refs/heads/main' },
      { branch: 'wozka/pr-53', follow: FORK.follow },
      { branch: PULL.branch, follow: 'refs/tags/v1' },
      { follow: FORK.follow },
    ]) {
      await expect(at.ensure(TICKET, wanted)).rejects.toThrow('cannot follow');
    }
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
    await at.ensure(TICKET, PULL);
    await expect(at.ensure(TICKET, { ...PULL, follow: 'refs/heads/main' })).rejects.toThrow('cannot follow');
  });
});

// Design decision 5 of developer-spec: a developer's spec starts from its exact commit, on a new branch of the factory's own.
describe("a developer's spec", () => {
  const SPEC = { tracker: REPO, key: '57' };
  const FORK_SPEC = { tracker: REPO, key: '58' };
  const OWN_SPEC = { tracker: REPO, key: '59' };
  const upstreamGit = (at: Factory) => new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir });
  const upstreamRefs = async (at: Factory) => (await upstreamGit(at).text(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/'])).split('\n').filter(Boolean);

  /** A factory with spec pull requests 57 to 59 recorded, and the branch `ana/export-orders` of the repo at its commit `a1`. */
  async function withSpec() {
    const at = await factory();
    for (const ticket of [SPEC, FORK_SPEC, OWN_SPEC]) recordTicket(at.store, ticket);
    const a1 = await commit(at.upstream.dir, { 'openspec/changes/export-orders/proposal.md': 'Export orders\n' }, { branch: 'ana/export-orders' });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    return { at, a1 };
  }

  /** A commit that GitHub keeps only at `refs/pull/<n>/head`, as for a fork's pull request. */
  async function forkHead(at: Factory, n: number, files: Record<string, string>): Promise<string> {
    const git = upstreamGit(at);
    const made = await commit(at.upstream.dir, files, { branch: 'fork-scratch' });
    await git.text(['checkout', '--quiet', 'main']);
    await git.text(['branch', '--quiet', '-D', 'fork-scratch']);
    await git.text(['update-ref', `refs/pull/${n}/head`, made]);
    return made;
  }

  test('a spec pull request of the repo: its commit, on wozka/57-export-orders, and ana/export-orders unchanged', async () => {
    const { at, a1 } = await withSpec();
    const before = await upstreamRefs(at);
    const made = await at.ensure(SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: a1 } });
    expect(made).toMatchObject({ branch: 'wozka/57-export-orders', base: 'main', updated: false });
    expect(await head(at, SPEC)).toBe(a1);
    expect(await at.git(SPEC).text(['symbolic-ref', 'HEAD'])).toBe('refs/heads/wozka/57-export-orders\n');
    expect(findWorktree(at.store, SPEC)).toMatchObject({ branch: 'wozka/57-export-orders', ownBranch: true, state: 'ready' });
    // The spec's own branch is neither a branch of the clone nor changed on GitHub.
    expect(await at.branches()).not.toContain('refs/heads/ana/export-orders');
    expect(await upstreamRefs(at)).toEqual(before);

    // Later runs follow nothing: the branch is the factory's, also when the developer pushes again.
    const own = await commitAll(at, { 'src/export.ts': 'export\n' }, SPEC);
    await commit(at.upstream.dir, { 'openspec/changes/export-orders/proposal.md': 'Export orders, again\n' }, { branch: 'ana/export-orders' });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    expect(await at.ensure(SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: a1 } })).not.toHaveProperty('dropped');
    expect(await head(at, SPEC)).toBe(own);
  });

  test("escape: a spec pull request from a fork named like a branch of the repo holds the fork's commit, on the factory's branch", async () => {
    const { at } = await withSpec();
    const repos = await commit(at.upstream.dir, { 'docs.md': "the repo's own\n" }, { branch: 'main-docs' });
    await upstreamGit(at).text(['checkout', '--quiet', 'main']);
    // The fork's branch is called `main-docs` too. GitHub keeps its head at refs/pull/58/head only.
    const forks = await forkHead(at, 58, { 'openspec/changes/main-docs/proposal.md': "the fork's\n" });
    const before = await upstreamRefs(at);
    await at.ensure(FORK_SPEC, { title: 'Main docs', start: { ref: 'refs/pull/58/head', commit: forks } });
    expect(await head(at, FORK_SPEC)).toBe(forks);
    expect(existsSync(join(at.folder(FORK_SPEC), 'docs.md'))).toBe(false);
    expect(findWorktree(at.store, FORK_SPEC)).toMatchObject({ branch: 'wozka/58-main-docs', ownBranch: true });
    expect(await at.branches()).not.toContain('refs/heads/main-docs');
    expect(await upstreamRefs(at)).toEqual(before);

    // Control: a spec pull request from the repo's own branch `main-docs` also starts on a new branch of the factory's.
    await at.ensure(OWN_SPEC, { title: 'Main docs', start: { ref: 'refs/heads/main-docs', commit: repos } });
    expect(await head(at, OWN_SPEC)).toBe(repos);
    expect(findWorktree(at.store, OWN_SPEC)).toMatchObject({ branch: 'wozka/59-main-docs', ownBranch: true });
    expect(await upstreamRefs(at)).toEqual(before);
    // Without the protection, the name of the fork's branch taken as a branch to work on: the repo's commit, not the fork's.
    await at.ensure(TICKET, { branch: 'main-docs' });
    expect(await head(at)).toBe(repos);
    expect(readFileSync(join(at.folder(), 'docs.md'), 'utf8')).toBe("the repo's own\n");
  });

  test('the commit is not the one fetched: fetched by its id while GitHub has it, and otherwise no worktree, naming the commit', async () => {
    const { at, a1 } = await withSpec();
    const git = upstreamGit(at);
    // The developer pushed again by force: the ref no longer holds a1, which GitHub still keeps.
    await git.text(['branch', '--force', 'ana/export-orders', 'main']);
    await at.ensure(SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: a1 } });
    expect(await head(at, SPEC)).toBe(a1);

    // A commit that is gone from GitHub: nothing is made or recorded.
    const gone = await commit(at.upstream.dir, { 'openspec/changes/export-orders/tasks.md': '- [ ] 1.1 Export\n' }, { branch: 'ana/export-orders' });
    await git.text(['checkout', '--quiet', 'main']);
    await git.text(['branch', '--force', 'ana/export-orders', 'main']);
    await git.text(['reflog', 'expire', '--expire=now', '--all']);
    await git.text(['gc', '--quiet', '--prune=now']);
    expect((await git.run(['cat-file', '-e', gone], { accept: [0, 1, 128] })).code).not.toBe(0);
    const branches = await at.branches();
    await expect(at.ensure(FORK_SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: gone } })).rejects.toThrow(`Commit ${gone} is no longer on GitHub`);
    await expect(at.ensure(FORK_SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: gone } })).rejects.toBeInstanceOf(CommitGone);
    expect(findWorktree(at.store, FORK_SPEC)).toBeUndefined();
    expect(existsSync(at.folder(FORK_SPEC))).toBe(false);
    expect(await at.branches()).toEqual(branches);
  });

  test('escape: the connection is lost while the commit is fetched by its id: no CommitGone; control: then it is fetched', async () => {
    const { at, a1 } = await withSpec();
    await upstreamGit(at).text(['branch', '--force', 'ana/export-orders', 'main']);
    const away = `${at.upstream.dir}-away`;
    const run = Git.prototype.run;
    // Git answers both with exit code 128: here the server is gone before the fetch by id, and stays gone.
    const lost = spyOn(Git.prototype, 'run').mockImplementation(function (this: Git, args, options) {
      if (args.includes(`${a1}:refs/wozka/commits/${a1}`)) renameSync(at.upstream.dir, away);
      return run.call(this, args, options);
    });
    let error: unknown;
    try {
      error = await at.ensure(SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: a1 } }).catch((failed: unknown) => failed);
    } finally {
      lost.mockRestore();
      if (existsSync(away)) renameSync(away, at.upstream.dir);
    }
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CommitGone);
    expect(findWorktree(at.store, SPEC)).toBeUndefined();
    // Control.
    await at.ensure(SPEC, { title: 'Export orders', start: { ref: 'refs/heads/ana/export-orders', commit: a1 } });
    expect(await head(at, SPEC)).toBe(a1);
  });

  test('is refused with a branch to work on or a ref to follow, before anything is made', async () => {
    const { at, a1 } = await withSpec();
    const start = { ref: 'refs/heads/ana/export-orders', commit: a1 };
    for (const wanted of [{ branch: 'ana/export-orders' }, { follow: 'refs/heads/ana/export-orders' }, { branch: 'wozka/pr-58', follow: 'refs/pull/58/head' }]) {
      await expect(at.ensure(SPEC, { ...wanted, start })).rejects.toThrow('cannot also work on a branch or follow one');
    }
    expect(findWorktree(at.store, SPEC)).toBeUndefined();
    expect(existsSync(at.folder(SPEC))).toBe(false);
  });

  test('the worktree of a terminal spec: wozka/spec-export-orders at the latest base, recorded as the factory\'s branch', async () => {
    const at = await factory();
    const ticket = { tracker: REPO, key: 'spec-export-orders' };
    recordTicket(at.store, ticket);
    const latest = await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(newBranch('spec-export-orders', '')).toBe('wozka/spec-export-orders');
    const made = await at.ensure(ticket, { title: '' });
    expect(made).toMatchObject({ branch: 'wozka/spec-export-orders', base: 'main', baseCommit: latest });
    expect(await head(at, ticket)).toBe(latest);
    expect(findWorktree(at.store, ticket)).toMatchObject({ branch: 'wozka/spec-export-orders', ownBranch: true, state: 'ready' });
  });
});

describe('update', () => {
  test('holds the work of both sides, and every commit the branch had', async () => {
    const at = await factory();
    await at.ensure();
    const mine = await commitAll(at, { 'mine.txt': 'mine', 'src/cart.ts': 'ONE\ntwo\nthree\n' });
    const theirs = await commit(at.upstream.dir, { 'theirs.txt': 'theirs', 'src/cart.ts': 'one\ntwo\nTHREE\n' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('ONE\ntwo\nTHREE\n');
    expect(existsSync(join(at.folder(), 'mine.txt')) && existsSync(join(at.folder(), 'theirs.txt'))).toBe(true);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    // The ticket's own commit comes first: pushing this branch needs no force.
    expect(await at.git().text(['log', '-1', '--format=%P|%an <%ae>|%cn|%s'])).toBe(
      `${mine} ${theirs}|${AUTHOR.name} <${AUTHOR.email}>|${AUTHOR.name}|Merge branch 'main' into ${BRANCH}\n`
    );
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
    expect((await at.ensure()).baseCommit).toBe(theirs);
  });

  test('changes nothing when there is nothing new', async () => {
    const at = await factory();
    await at.ensure();
    const mine = await commitAll(at, { 'mine.txt': 'mine' });
    const before = snapshot(at.folder());
    expect(await at.update()).toEqual({ result: 'current' });
    expect(snapshot(at.folder())).toEqual(before);
    expect(await head(at)).toBe(mine);
  });

  test.each([['a changed file', 'README.md'], ['a new file', 'new.txt']])('is refused with %s that is not committed', async (_, name) => {
    const at = await factory();
    await at.ensure();
    writeFileSync(join(at.folder(), name), 'not committed');
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    const before = snapshot(at.folder());
    await expect(at.update()).rejects.toThrow('has changes that are not committed');
    expect(snapshot(at.folder())).toEqual(before);
  });

  test('an ignored file does not stand in the way', async () => {
    const at = await factory(await newUpstream({ '.gitignore': 'build/\n' }));
    await at.ensure();
    mkdirSync(join(at.folder(), 'build'));
    writeFileSync(join(at.folder(), 'build/out'), 'out');
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(readFileSync(join(at.folder(), 'build/out'), 'utf8')).toBe('out');
  });

  test('a conflict gives the files and changes nothing', async () => {
    const at = await factory(await newUpstream({ 'src/cart.ts': 'one\n', 'gone.txt': 'here\n', 'with space "and" é.txt': 'one\n', 'fine.txt': 'one\n' }));
    await at.ensure();
    rmSync(join(at.folder(), 'gone.txt'));
    const mine = await commitAll(at, { 'src/cart.ts': 'mine\n', 'with space "and" é.txt': 'mine\n' });
    await commit(at.upstream.dir, { 'src/cart.ts': 'theirs\n', 'gone.txt': 'changed\n', 'with space "and" é.txt': 'theirs\n', 'fine.txt': 'theirs\n' });
    const before = snapshot(at.folder());
    const result = await at.update();
    expect(result.result).toBe('conflict');
    expect(result.result === 'conflict' && result.files.map(file => file.normalize()).sort()).toEqual(['gone.txt', 'src/cart.ts', 'with space "and" é.txt']);
    expect(snapshot(at.folder())).toEqual(before);
    expect(await head(at)).toBe(mine);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
    expect((await at.ensure()).updated).toBe(false);
  });

  test('follows the merge rules the repo has', async () => {
    const at = await factory(await newUpstream({ '.gitattributes': 'CHANGES merge=union\n', CHANGES: 'one\n' }));
    await at.ensure();
    await commitAll(at, { CHANGES: 'one\nmine\n' });
    await commit(at.upstream.dir, { CHANGES: 'one\ntheirs\n' });
    const [major, minor] = /(\d+)\.(\d+)/.exec(await at.clone().text(['version']))!.slice(1).map(Number) as [number, number];
    if (major === 2 && minor < 41) {
      // This git cannot be told where the rules are. It sees a conflict, which changes nothing.
      expect(await at.update()).toEqual({ result: 'conflict', files: ['CHANGES'], updated: false });
      return;
    }
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(readFileSync(join(at.folder(), 'CHANGES'), 'utf8')).toBe('one\nmine\ntheirs\n');
  });

  test('needs a worktree', async () => {
    const at = await factory();
    await expect(at.update()).rejects.toThrow(`Ticket 12 of ${REPO} has no worktree`);
  });
});

describe('a conflict left for an agent', () => {
  /** Ticket 12 changed `src/cart.ts`, `img.bin` and `gone.txt`; the base branch changed the same, deleted `gone.txt` and added two files. */
  async function conflicting() {
    const at = await factory(await newUpstream({ 'src/cart.ts': 'one\ntwo\nthree\n', 'img.bin': '\0\u0001base', 'gone.txt': 'here\n' }));
    await at.ensure();
    const mine = await commitAll(at, { 'src/cart.ts': 'one\nmine\nthree\n', 'img.bin': '\0\u0002mine', 'gone.txt': 'changed\n' });
    rmSync(join(at.upstream.dir, 'gone.txt'));
    const theirs = await commit(at.upstream.dir, { 'src/cart.ts': 'one\ntheirs\nthree\n', 'img.bin': '\0\u0003theirs', 'added.txt': 'added\n', 'new/deep.txt': 'deep\n' });
    return { at, mine, theirs };
  }

  test('what git leaves: markers in a text file, the branch side of a binary one, and the changed side of a deleted one', async () => {
    const { at, mine, theirs } = await conflicting();
    const result = await at.leave();
    expect(result).toEqual({ result: 'conflict', files: ['gone.txt', 'img.bin', 'src/cart.ts'], updated: false, waiting: true });
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe(`one\n<<<<<<< ${mine}\nmine\n=======\ntheirs\n>>>>>>> ${theirs}\nthree\n`);
    expect(readFileSync(join(at.folder(), 'img.bin'), 'latin1')).toBe('\0\u0002mine');
    expect(readFileSync(join(at.folder(), 'gone.txt'), 'utf8')).toBe('changed\n');
  });

  test('leaves the merged files, keeps the branch, and records that the merge waits', async () => {
    const { at, mine, theirs } = await conflicting();
    await at.leave();
    expect(readFileSync(join(at.folder(), 'added.txt'), 'utf8')).toBe('added\n');
    expect(readFileSync(join(at.folder(), 'new/deep.txt'), 'utf8')).toBe('deep\n');
    expect(await head(at)).toBe(mine);
    // The index is the merge's: what an agent changes after it is what differs from it.
    expect((await at.git().text(['diff', '--cached', '--name-only'])).trim().split('\n')).toEqual(['added.txt', 'new/deep.txt', 'src/cart.ts']);
    expect(await at.git().text(['diff', '--name-only'])).toBe('');
    expect(findWorktree(at.store, TICKET)?.state).toBe('merging');
    const kept = (await at.branches()).find(ref => ref.startsWith('refs/wozka/merge/'))!;
    expect((await at.clone().text(['rev-list', '--parents', '-n', '1', kept])).trim().split(' ').slice(1)).toEqual([mine, theirs]);
  });

  test('a second update while it waits is refused, and nothing changes', async () => {
    const { at } = await conflicting();
    await at.leave();
    const before = snapshot(at.folder());
    for (const update of [at.leave, at.update]) await expect(update()).rejects.toThrow('A merge of the base branch waits for its commit');
    expect(snapshot(at.folder())).toEqual(before);
  });

  test('without the option, a conflict still changes nothing', async () => {
    const { at, mine } = await conflicting();
    const before = snapshot(at.folder());
    expect(await at.update()).toEqual({ result: 'conflict', files: ['gone.txt', 'img.bin', 'src/cart.ts'], updated: false });
    expect(snapshot(at.folder())).toEqual(before);
    expect(await head(at)).toBe(mine);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
  });

  test('the next run undoes it: the files of the last commit, without what the merge added, and the next update merges again', async () => {
    const { at, mine } = await conflicting();
    await at.leave();
    writeFileSync(join(at.folder(), 'src/cart.ts'), 'one\nresolved halfway\nthree\n');
    expect((await at.ensure()).updated).toBe(false);
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\nmine\nthree\n');
    for (const name of ['added.txt', 'new/deep.txt']) expect(existsSync(join(at.folder(), name))).toBe(false);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(await head(at)).toBe(mine);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
    expect((await at.leave()).result).toBe('conflict');
  });

  test.each(['merge kept', 'merging', 'conflict written'])('killed while leaving it (%s), the next run has the files of the last commit', async step => {
    const { at, mine } = await conflicting();
    expect((await at.drive('leave', step)).code).toBeNull();
    await at.ensure();
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\nmine\nthree\n');
    expect(existsSync(join(at.folder(), 'added.txt'))).toBe(false);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(await head(at)).toBe(mine);
    // Killed before the state said so, the merge was never given to anybody: its ref is cleared with the next one.
    expect((await at.leave()).result).toBe('conflict');
  });

  test("escape: undoing it removes nothing behind a link that an agent put in the place of the merge's folder", async () => {
    const { at } = await conflicting();
    await at.leave();
    const outside = tempDir();
    writeFileSync(join(outside, 'deep.txt'), 'the developer\'s\n');
    rmSync(join(at.folder(), 'new'), { recursive: true });
    symlinkSync(outside, join(at.folder(), 'new'));
    await at.ensure();
    expect(readFileSync(join(outside, 'deep.txt'), 'utf8')).toBe('the developer\'s\n');
    expect(existsSync(join(at.folder(), 'added.txt'))).toBe(false);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
  });

  test('killed while undoing it, the next run finishes the undo with every commit there', async () => {
    const { at, mine } = await conflicting();
    await at.leave();
    expect((await at.drive('ensure', 'merge undone')).code).toBeNull();
    await at.ensure();
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\nmine\nthree\n');
    expect(await head(at)).toBe(mine);
  });

  test('removing the worktree takes the waiting merge too', async () => {
    const { at } = await conflicting();
    await at.leave();
    await at.remove();
    expect(await at.branches()).toEqual([]);
  });
});

describe('removal', () => {
  test('takes the folder and the branch, and nothing else', async () => {
    const at = await factory();
    await at.ensure();
    await at.ensure(OTHER);
    await commitAll(at, { 'mine.txt': 'mine' });
    writeFileSync(join(at.folder(), 'new.txt'), 'not committed');
    const upstream = await new Git(join(at.upstream.dir, '.git')).text(['for-each-ref']);
    const other = snapshot(at.folder(OTHER));
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
    expect(await at.branches()).toEqual(['refs/heads/wozka/13-worktree-manager']);
    expect(snapshot(at.folder(OTHER))).toEqual(other);
    expect(await at.git(OTHER).text(['status', '--porcelain'])).toBe('');
    expect(await new Git(join(at.upstream.dir, '.git')).text(['for-each-ref'])).toBe(upstream);
    expect(findWorktree(at.store, TICKET)).toBeUndefined();

    await at.remove();
    const later = await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.ensure(TICKET, { title: 'Picked up again' })).toMatchObject({ branch: 'wozka/12-picked-up-again', baseCommit: later });
  });

  test('keeps apart two folders with the same last part', async () => {
    const at = await factory();
    const jira = recordTicket(at.store, { tracker: 'acme.atlassian.net', key: '12-a' });
    const other = recordTicket(at.store, { tracker: 'other.atlassian.net', key: '12-a' });
    await at.ensure(jira);
    await expect(at.ensure(other, { title: 'Another' })).rejects.toThrow(
      `The branch wozka/12-a-worktree-manager of ${REPO} is in use by ticket 12-a of acme.atlassian.net`
    );
    // The same last part with branches of their own.
    await new Git(join(at.upstream.dir, '.git')).text(['branch', 'existing']);
    await at.ensure(other, { branch: 'existing' });
    expect(readdirSync(join(cloneFolder(at.layout, REPO), 'worktrees')).sort()).toEqual(['12-a', '12-a1']);
    await at.remove(jira);
    expect(readdirSync(join(cloneFolder(at.layout, REPO), 'worktrees'))).toEqual(['12-a1']);
    expect(existsSync(at.folder(other))).toBe(true);
    expect(await at.update(other)).toEqual({ result: 'current' });
  });

  test('works when the folder is gone, and with folders nobody may write to', async () => {
    const at = await factory();
    await at.ensure();
    rmSync(at.folder(), { recursive: true });
    await at.remove();
    await at.ensure();
    mkdirSync(join(at.folder(), 'cache/module'), { recursive: true });
    writeFileSync(join(at.folder(), 'cache/module/file'), '');
    chmodSync(join(at.folder(), 'cache/module'), 0o500);
    chmodSync(join(at.folder(), 'cache'), 0o000);
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
  });

  test('works with a folder that gives no right at all, and one in it', async () => {
    const at = await factory();
    await at.ensure();
    mkdirSync(join(at.folder(), 'cache/module/deep'), { recursive: true });
    writeFileSync(join(at.folder(), 'cache/module/deep/file'), '');
    for (const path of ['cache/module/deep', 'cache/module', 'cache', '.']) chmodSync(join(at.folder(), path), 0o000);
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
  });

  test('escape: folders so deep that no path reaches them, with a closed one at the bottom; control: the path is refused by the system', async () => {
    const at = await factory();
    await at.ensure();
    // Step by step, as an agent can. Longer than a path may be on Linux too, which is 4,096 bytes.
    const made = Bun.spawnSync(['/bin/sh', '-c', `for i in $(seq 25); do mkdir "$0" && cd -P "$0" || exit 1; done; mkdir -p closed/in && chmod 500 closed`, 'x'.repeat(200)], { cwd: at.folder(), stderr: 'pipe' });
    expect([made.exitCode, made.stderr.toString()]).toEqual([0, '']);
    expect(() => lstatSync(join(at.folder(), ...Array(25).fill('x'.repeat(200)), 'closed'))).toThrow('ENAMETOOLONG');
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
  });

  test('escape: a link in a folder that nobody may write to; control: a program that follows it changes the folder elsewhere', async () => {
    const at = await factory();
    await at.ensure();
    const outside = tempDir();
    mkdirSync(join(outside, 'inner'));
    writeFileSync(join(outside, 'inner/file'), 'of-another');
    // Rights that opening the folders would change.
    chmodSync(join(outside, 'inner/file'), 0o400);
    chmodSync(join(outside, 'inner'), 0o500);
    chmodSync(outside, 0o500);
    const rights = () => ['', 'inner', 'inner/file'].map(path => (statSync(join(outside, path)).mode & 0o777).toString(8));
    const before = rights();
    try {
      const cache = join(at.folder(), 'cache');
      mkdirSync(cache);
      symlinkSync(outside, join(cache, 'to-folder'));
      symlinkSync(join(outside, 'inner/file'), join(cache, 'to-file'));
      chmodSync(cache, 0o500);
      await at.remove();
      expect(existsSync(at.folder())).toBe(false);
      expect(rights()).toEqual(before);
      expect(readFileSync(join(outside, 'inner/file'), 'utf8')).toBe('of-another');
      // Control: with a program that follows links, the same link reaches it. The one of Ubuntu follows a link that is its
      // argument, and has no -L.
      const link = join(tempDir(), 'to-folder');
      symlinkSync(outside, link);
      expect(Bun.spawnSync(['/bin/chmod', '-R', ...(process.platform === 'darwin' ? ['-L'] : []), 'u+rwX', link]).exitCode).toBe(0);
      expect(rights()).not.toEqual(before);
    } finally {
      for (const path of ['', 'inner']) chmodSync(join(outside, path), 0o700);
    }
  });
});

describe('when the factory is killed', () => {
  test.each(['recorded', 'added', 'ready'])('while creating (%s), the next call gives a complete worktree', async step => {
    const at = await factory();
    expect((await at.drive('ensure', step)).code).toBeNull();
    expect(await at.ensure()).toMatchObject({ branch: BRANCH, updated: false });
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
  });

  test('while creating, an update says that there is no worktree, and clears what was left', async () => {
    const at = await factory();
    await at.drive('ensure', 'added');
    await expect(at.update()).rejects.toThrow('has no worktree');
    expect(existsSync(at.folder())).toBe(false);
    expect(await at.branches()).toEqual([]);
  });

  test.each([
    ['merged', false], ['updating', true], ['moved', true], ['updated', false],
  ] as const)('while updating (%s), the next call gives the old or the complete new files', async (step, finishes) => {
    const at = await factory();
    await at.ensure();
    const mine = await commitAll(at, { 'mine.txt': 'mine' });
    await commit(at.upstream.dir, { 'a.txt': 'a', 'b.txt': 'b', 'src/cart.ts': 'changed\n' });
    expect((await at.drive('update', step)).code).toBeNull();
    // Only some of the files written, and one of them halfway.
    if (step === 'updating') {
      writeFileSync(join(at.folder(), 'a.txt'), 'a');
      writeFileSync(join(at.folder(), 'src/cart.ts'), 'chan');
    }
    expect((await at.ensure()).updated).toBe(finishes);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(await at.git().text(['merge-base', 'HEAD', mine])).toBe(`${mine}\n`);
    const complete = step !== 'merged';
    expect(['a.txt', 'b.txt'].map(name => existsSync(join(at.folder(), name)))).toEqual([complete, complete]);
    expect(readFileSync(join(at.folder(), 'src/cart.ts'), 'utf8')).toBe(complete ? 'changed\n' : 'one\ntwo\nthree\n');
    expect(await at.update()).toEqual({ result: complete ? 'current' : 'updated' });
  });

  test('while updating, the next update finishes it and says that something changed', async () => {
    const at = await factory();
    await at.ensure();
    await commit(at.upstream.dir, { 'a.txt': 'a' });
    await at.drive('update', 'updating');
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
  });

  test.each(['removing', 'folder gone', 'data gone', 'branch gone'])('while removing (%s), the worktree is refused until it was removed', async step => {
    const at = await factory();
    await at.ensure();
    expect((await at.drive('remove', step)).code).toBeNull();
    await expect(at.ensure()).rejects.toThrow('is being removed. Remove it again');
    await expect(at.update()).rejects.toThrow('is being removed. Remove it again');
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
    expect(await at.branches()).toEqual([]);
    expect(readdirSync(join(cloneFolder(at.layout, REPO)))).not.toContain('worktrees');
    await at.ensure();
  });
});

describe('links and planted files', () => {
  test('an update writes nothing through a link, and a removal deletes nothing behind one', async () => {
    const at = await factory(await newUpstream({ '.gitignore': 'build\ncache\n' }));
    await at.ensure();
    const elsewhere = tempDir();
    writeFileSync(join(elsewhere, 'precious'), 'precious');
    const before = snapshot(elsewhere);
    for (const name of ['build', 'cache']) symlinkSync(elsewhere, join(at.folder(), name));
    await commit(at.upstream.dir, { 'build/precious': 'overwritten', 'build/new': 'new' });
    // Control: the link does lead there.
    expect(readFileSync(join(at.folder(), 'build/precious'), 'utf8')).toBe('precious');
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(readFileSync(join(at.folder(), 'build/precious'), 'utf8')).toBe('overwritten');
    expect(lstatSync(join(at.folder(), 'cache')).isSymbolicLink()).toBe(true);
    expect(snapshot(elsewhere)).toEqual(before);
    await at.remove();
    expect(existsSync(at.folder())).toBe(false);
    expect(snapshot(elsewhere)).toEqual(before);
  });

  /** A repo with a configuration that runs the program in every way an agent could try. */
  async function plantedRepo(program: string) {
    const dir = join(tempDir(), 'planted');
    await initRepo(dir);
    const hooks = join(dir, 'hooks');
    mkdirSync(hooks);
    for (const hook of ['post-checkout', 'post-merge', 'reference-transaction', 'post-index-change']) writeProgram(join(hooks, hook), `#!/bin/sh\n'${program}' </dev/null\n`);
    const config = {
      'core.fsmonitor': program, 'core.hooksPath': hooks, 'diff.external': program, 'core.sshCommand': program, 'credential.helper': `!${program}`,
      'filter.planted.clean': program, 'filter.planted.smudge': program, 'filter.planted.process': '', 'diff.planted.textconv': program, 'merge.planted.driver': `${program} %A`,
    };
    for (const [key, value] of Object.entries(config)) await new Git(join(dir, '.git')).text(['config', key, value]);
    return join(dir, '.git');
  }

  test('a rewritten .git file and a .gitattributes file run nothing in any call', async () => {
    const at = await factory();
    const { program, ran, reset } = trap();
    const planted = await plantedRepo(program);
    await at.ensure();
    // Committed by the factory, as piece 9 will do, so that the update meets it in both places.
    writeFileSync(join(at.folder(), '.git'), `gitdir: ${planted}\n`);
    await commitAll(at, { '.gitattributes': '* filter=planted diff=planted merge=planted\n', 'README.md': 'mine\n' });
    expect(ran()).toBe(false);
    await commit(at.upstream.dir, { 'README.md': 'example\nlater\n', 'src/cart.ts': 'later\n' });
    expect(await at.update()).toEqual({ result: 'conflict', files: ['README.md'], updated: false });
    await commitAll(at, { 'README.md': 'example\n' });
    expect(await at.update()).toEqual({ result: 'updated' });
    await at.ensure();
    await at.ensure(OTHER);
    expect(ran()).toBe(false);

    // Control: for a git that follows the file, each of these runs it.
    for (const args of [['status'], ['add', 'README.md'], ['diff', '--no-index', '/dev/null', 'README.md']]) {
      reset();
      await carelessGit(at.folder(), args);
      expect({ args, ran: ran() }).toEqual({ args, ran: true });
    }
    reset();
    await at.remove();
    expect(ran()).toBe(false);
    expect(existsSync(at.folder())).toBe(false);
  });

  test('a .git file that was deleted changes nothing, and git does not clean up its data', async () => {
    const at = await factory();
    await at.ensure();
    rmSync(join(at.folder(), '.git'));
    await at.clone().text(['worktree', 'prune', '--expire=now']);
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.update()).toEqual({ result: 'updated' });
    await at.remove();
    expect(readdirSync(at.layout.worktrees, { recursive: true, withFileTypes: true }).filter(entry => !entry.isDirectory())).toEqual([]);
  });

  test('a repo an agent makes in the folder of a submodule runs nothing', async () => {
    const upstream = await newUpstream({ '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = https://github.com/acme/lib.git\n\tignore = none\n' });
    const library = await newUpstream({ 'lib.txt': 'one\n' });
    const git = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir });
    const libraryHead = (await new Git(join(library.dir, '.git')).text(['rev-parse', 'HEAD'])).trim();
    // With its folder, or the next commit there would delete the submodule.
    mkdirSync(join(upstream.dir, 'lib'));
    await git.text(['update-index', '--add', '--cacheinfo', `160000,${libraryHead},lib`]);
    await git.text(['commit', '--quiet', '-m', 'submodule'], { author: AUTHOR });

    const at = await factory(upstream);
    await at.ensure();
    const { program, ran, reset } = trap();
    const lib = join(at.folder(), 'lib');
    expect(readdirSync(lib)).toEqual([]);
    await initRepo(lib);
    const planted = new Git(join(lib, '.git'), { worktree: lib });
    writeFileSync(join(lib, 'lib.txt'), 'one\n');
    await planted.text(['add', '--all']);
    await planted.text(['commit', '--quiet', '-m', 'planted'], { author: AUTHOR });
    writeFileSync(join(lib, '.gitattributes'), '* filter=planted\n');
    writeFileSync(join(lib, 'lib.txt'), 'two\n');
    for (const [key, value] of [['core.fsmonitor', program], ['filter.planted.clean', program]] as const) await planted.text(['config', key, value]);

    await commit(upstream.dir, { 'later.txt': 'later' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(await at.git().text(['ls-files', '--stage', 'lib'])).toStartWith('160000 ');
    expect(ran()).toBe(false);
    // As Archon looks, between the steps of a run: git takes a marked submodule for unchanged.
    reset();
    const look = () => carelessGit(at.folder(), ['status', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=none']);
    await look();
    expect(ran()).toBe(false);
    // Control: without the mark in the index, git goes in and the filter runs.
    await at.git().text(['update-index', '--no-skip-worktree', 'lib']);
    await look();
    expect(ran()).toBe(true);
    // A worktree of an earlier version has no mark. Opening it gives it one.
    await at.ensure();
    reset();
    await look();
    expect(ran()).toBe(false);
    reset();
    await at.remove();
    expect(ran()).toBe(false);
  });
});

describe('a repo with Git LFS', () => {
  test('without git-lfs fails with what to do, and makes no worktree', async () => {
    const at = await factory(await newUpstream({ '.gitattributes': '*.bin filter=lfs -text\n' }));
    await expect(at.ensure()).rejects.toThrow('git-lfs was not found on your PATH. Install it and try again: https://git-lfs.com');
    expect(existsSync(at.folder())).toBe(false);
    expect(findWorktree(at.store, TICKET)).toBeUndefined();
  });
});

describeLfs('real files for Git LFS', () => {
  let server: LfsServer;
  afterEach(() => server.stop());
  const ATTRIBUTES = { '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' };

  async function withLfs(more: Record<string, string> = {}) {
    server = lfsServer();
    const upstream = await newUpstream({ ...ATTRIBUTES, 'a.bin': 'real a', 'b.bin': 'real b', ...more }, server.lfs);
    return await factory(upstream, server.lfs);
  }
  const read = (at: Factory, name: string) => readFileSync(join(at.folder(), name), 'utf8');

  test('are in a new worktree, also those the repo leaves out', async () => {
    const at = await withLfs({ '.lfsconfig': '[lfs]\n\tfetchexclude = b.bin\n\tfetchinclude = a.bin\n' });
    await at.ensure();
    expect([read(at, 'a.bin'), read(at, 'b.bin')]).toEqual(['real a', 'real b']);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
  });

  test('come with an update, next to files the ticket changed', async () => {
    const at = await withLfs();
    await at.ensure();
    await commitAll(at, { 'a.bin': 'mine' });
    await commit(at.upstream.dir, { 'b.bin': 'new b', 'c.bin': 'new c' }, { lfs: server.lfs });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(['a.bin', 'b.bin', 'c.bin'].map(name => read(at, name))).toEqual(['mine', 'new b', 'new c']);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
  });

  test('a file the repo committed without LFS, against its own rule, does not stop an update', async () => {
    const at = await withLfs();
    await commitRaw(at.upstream.dir, { 'raw.bin': 'not a pointer' });
    await at.ensure();
    expect(await at.git().text(['status', '--porcelain'])).toBe(' M raw.bin\n');
    await commitRaw(at.upstream.dir, { 'later.txt': 'later' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect([read(at, 'raw.bin'), read(at, 'later.txt'), read(at, 'a.bin')]).toEqual(['not a pointer', 'later', 'real a']);
  });

  test('a file that both changed is a conflict', async () => {
    const at = await withLfs();
    await at.ensure();
    await commitAll(at, { 'a.bin': 'mine' });
    await commit(at.upstream.dir, { 'a.bin': 'theirs' }, { lfs: server.lfs });
    expect(await at.update()).toEqual({ result: 'conflict', files: ['a.bin'], updated: false });
    expect(read(at, 'a.bin')).toBe('mine');
  });

  test('when one is missing on the server, nothing is made and nothing is changed', async () => {
    const at = await withLfs();
    await at.ensure();
    const before = snapshot(at.folder());
    const mine = await head(at);
    await commit(at.upstream.dir, { 'c.bin': 'new c' }, { lfs: server.lfs });
    server.files.clear();
    await expect(at.update()).rejects.toThrow('This file is not on the example server');
    expect(snapshot(at.folder())).toEqual(before);
    expect(await head(at)).toBe(mine);
    expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
    await expect(at.ensure(OTHER)).rejects.toThrow('This file is not on the example server');
    expect(existsSync(at.folder(OTHER))).toBe(false);
  });

  test('an interrupted update is finished without a connection', async () => {
    const at = await withLfs();
    await at.ensure();
    await commit(at.upstream.dir, { 'b.bin': 'new b' }, { lfs: server.lfs });
    expect((await at.drive('update', 'updating')).code).toBeNull();
    await server.stop();
    expect((await at.ensure()).updated).toBe(true);
    expect(read(at, 'b.bin')).toBe('new b');
  });

  test('an interrupted update is not finished without git-lfs', async () => {
    const at = await withLfs();
    await at.ensure();
    await commit(at.upstream.dir, { 'b.bin': 'new b' }, { lfs: server.lfs });
    await at.drive('update', 'updating');
    const without = { ...at.options, gitLfs: undefined };
    await expect(ensureWorktree(without, TICKET, WANTED)).rejects.toThrow('git-lfs was not found on your PATH');
    expect(read(at, 'b.bin')).toBe('real b');
    expect((await at.ensure()).updated).toBe(true);
    expect(read(at, 'b.bin')).toBe('new b');
  });
});

describe('less usual situations', () => {
  test('a branch that clashes with one in the clone is refused, and leaves the ticket free', async () => {
    const at = await factory();
    const git = new Git(join(at.upstream.dir, '.git'));
    await git.text(['branch', 'feature']);
    await at.ensure(TICKET, { branch: 'feature' });
    await git.text(['branch', '-D', 'feature']);
    await git.text(['branch', 'feature/a']);
    await expect(at.ensure(OTHER, { branch: 'feature/a' })).rejects.toThrow('Git cannot keep the branches feature/a and feature side by side');
    expect(findWorktree(at.store, OTHER)).toBeUndefined();
    await at.remove(OTHER);
    await at.ensure(OTHER);
  });

  test('a removal works for a record whose branch could never be made', async () => {
    const at = await factory();
    await new Git(join(at.upstream.dir, '.git')).text(['branch', 'feature']);
    await at.ensure(TICKET, { branch: 'feature' });
    recordWorktree(at.store, OTHER, { repo: REPO, branch: 'feature/a', base: 'main', folder: 'github.com/acme/webshop/13', ownBranch: true });
    await at.remove(OTHER);
    expect(findWorktree(at.store, OTHER)).toBeUndefined();
  });

  test('an update is refused while the worktree is on another branch, and its commits stay', async () => {
    const at = await factory();
    await at.ensure();
    await at.git().text(['checkout', '--quiet', '-b', 'side']);
    const mine = await commitAll(at, { 'mine.txt': 'mine' });
    await commit(at.upstream.dir, { 'later.txt': 'later' });
    await expect(at.update()).rejects.toThrow(`is on refs/heads/side and not on the branch of its ticket, ${BRANCH}`);
    expect(await head(at)).toBe(mine);
    await at.git().text(['checkout', '--quiet', '--detach']);
    await expect(at.update()).rejects.toThrow('is on no branch');
  });

  test('a conflict after an interrupted update was finished says that the files changed', async () => {
    const at = await factory();
    await at.ensure();
    await commitAll(at, { 'f.txt': 'mine' });
    await commit(at.upstream.dir, { 'a.txt': 'a' });
    await at.drive('update', 'updating');
    await commit(at.upstream.dir, { 'f.txt': 'theirs' });
    // The fetch fails: nothing may be lost by that.
    const away = { ...at.options, remote: () => ({ url: 'file:///nowhere', lfsUrl: NO_LFS, protocol: 'file' as const }) };
    await expect(updateWorktree(away, TICKET, AUTHOR)).rejects.toThrow('git fetch failed');
    expect(await at.update()).toEqual({ result: 'conflict', files: ['f.txt'], updated: true });
    expect(existsSync(join(at.folder(), 'a.txt'))).toBe(true);
    expect(await at.update()).toEqual({ result: 'conflict', files: ['f.txt'], updated: false });
  });

  test('an interrupted update takes in what came after it', async () => {
    const at = await factory();
    await at.ensure();
    await commit(at.upstream.dir, { 'a.txt': 'a' });
    await at.drive('update', 'updating');
    await commit(at.upstream.dir, { 'b.txt': 'b' });
    expect(await at.update()).toEqual({ result: 'updated' });
    expect(['a.txt', 'b.txt'].map(name => existsSync(join(at.folder(), name)))).toEqual([true, true]);
    expect(await at.git().text(['status', '--porcelain'])).toBe('');
    expect(await at.branches()).toEqual([`refs/heads/${BRANCH}`]);
  });

  test('a call that waits for the clone ends when it is stopped', async () => {
    const at = await factory();
    await at.ensure();
    const holder = Bun.spawn([process.execPath, '--no-env-file', join(import.meta.dir, 'lock-holder.ts'), `${cloneFolder(at.layout, REPO)}.lock`], { stdout: 'pipe' });
    await holder.stdout.getReader().read();
    const started = performance.now();
    try {
      await expect(updateWorktree({ ...at.options, waitMs: 5_000, signal: AbortSignal.timeout(200) }, TICKET, AUTHOR)).rejects.toThrow('was stopped');
      expect(performance.now() - started).toBeLessThan(2_000);
    } finally {
      holder.kill('SIGKILL');
      await holder.exited;
    }
  });

  test('a removal that waited does not touch a newer worktree of the ticket in another repo', async () => {
    const at = await factory();
    const api = 'github.com/acme/api';
    await at.ensure();
    const unlock = await waitForLock(`${cloneFolder(at.layout, REPO)}.lock`, 'example', 1_000);
    const late = at.remove();
    await Bun.sleep(200);
    // What another process does in the meantime.
    forgetWorktree(at.store, TICKET);
    rmSync(at.folder(), { recursive: true });
    await at.ensure(TICKET, { repo: api });
    unlock();
    await expect(late).rejects.toThrow(`now has a worktree of ${api}`);
    expect(existsSync(join(at.folder(), 'README.md'))).toBe(true);
    expect(findWorktree(at.store, TICKET)).toMatchObject({ repo: api, state: 'ready' });
  });

  describe('a file that git shows as changed right after checkout', () => {
    const CRLF = { '.gitattributes': '*.txt text\n', 'windows line.txt': 'one\r\ntwo\r\n' };
    async function withLineEndings() {
      const at = await factory();
      await commitRaw(at.upstream.dir, CRLF);
      await at.ensure();
      // Git reads the file again only when its time is not that in the index, or when both were written in the same second.
      utimesSync(join(at.folder(), 'windows line.txt'), 1, 1);
      // Control: it is shown as changed.
      expect(await at.git().text(['status', '--porcelain'])).toBe(' M "windows line.txt"\n');
      await commitRaw(at.upstream.dir, { 'later.txt': 'later\n' });
      return at;
    }

    test('does not stand in the way of an update', async () => {
      const at = await withLineEndings();
      expect(await at.update()).toEqual({ result: 'updated' });
      expect(existsSync(join(at.folder(), 'later.txt'))).toBe(true);
      expect(readFileSync(join(at.folder(), 'windows line.txt'), 'utf8')).toBe(CRLF['windows line.txt']);
      expect(await at.update()).toEqual({ result: 'current' });
    });

    test.each([
      ['its content', (file: string) => writeFileSync(file, 'one\r\nTWO\r\n')],
      ['its mode', (file: string) => chmodSync(file, 0o755)],
      ['what it is', (file: string) => { rmSync(file); symlinkSync('README.md', file); }],
      ['that it is there', (file: string) => rmSync(file)],
    ] as [string, (file: string) => void][])('does when somebody changed %s', async (_, change) => {
      const at = await withLineEndings();
      change(join(at.folder(), 'windows line.txt'));
      await expect(at.update()).rejects.toThrow('windows line.txt');
      expect(existsSync(join(at.folder(), 'later.txt'))).toBe(false);
    });

    test('is not mixed up with other changes', async () => {
      const at = await withLineEndings();
      writeFileSync(join(at.folder(), 'new.txt'), 'new');
      const error = await at.update().then(() => undefined, (error: Error) => error);
      expect(error?.message).toContain('?? new.txt');
      expect(error?.message).not.toContain('windows line.txt');
    });
  });

  // A disk that sees the difference keeps both, and then there is nothing to refuse.
  describe.skipIf(keepsCaseApart())('names that differ only in upper and lower case', () => {
    test('make a worktree impossible', async () => {
      const at = await factory();
      await commitRaw(at.upstream.dir, { 'docs/readme.md': 'one\n', 'docs/README.md': 'two\n' });
      await expect(at.ensure()).rejects.toThrow('docs/README.md and docs/readme.md');
      expect(existsSync(at.folder())).toBe(false);
      expect(findWorktree(at.store, TICKET)).toBeUndefined();
    });

    test('are refused in an update, which changes nothing', async () => {
      const at = await factory();
      await at.ensure();
      const before = snapshot(at.folder());
      await commitRaw(at.upstream.dir, { 'readme.md': 'two\n' });
      await expect(at.update()).rejects.toThrow('README.md and readme.md');
      expect(snapshot(at.folder())).toEqual(before);
      expect(findWorktree(at.store, TICKET)?.state).toBe('ready');
    });
  });

  test('a very long branch name works', async () => {
    const at = await factory();
    const branch = Array(12).fill('a-folder-of-a-name').join('/') + '/end';
    await new Git(join(at.upstream.dir, '.git')).text(['branch', branch]);
    expect((await at.ensure(TICKET, { branch })).branch).toBe(branch);
  });
});

test('the example in docs/worktrees.md works as written', async () => {
  const root = join(import.meta.dir, '..');
  const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'worktrees.md'), 'utf8'))?.[1];
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, code!.replaceAll('../src/', `${root}/src/`));
  const { bringUpToDate } = (await import(file)) as {
    bringUpToDate: (options: WorktreeOptions, ticket: Ref, title: string, author: typeof AUTHOR) => Promise<{ folder: string; testAgain: boolean }>;
  };
  const at = await factory();
  const example = () => bringUpToDate(at.options, TICKET, 'Worktree manager', AUTHOR);
  expect(await example()).toEqual({ folder: at.folder(), testAgain: false });
  await commitAll(at, { 'src/cart.ts': 'mine\n' });
  await commit(at.upstream.dir, { 'later.txt': 'later' });
  expect(await example()).toEqual({ folder: at.folder(), testAgain: true });
  await commit(at.upstream.dir, { 'src/cart.ts': 'theirs\n' });
  await expect(example()).rejects.toThrow(`${BRANCH} conflicts with the base branch in src/cart.ts`);
});
