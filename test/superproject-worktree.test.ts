// The worktrees of a ticket with several repos: docs/superprojects.md. Real git, on repos on this machine.
import { describe, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreesOf } from '../src/state/worktrees.ts';
import { mergeIsWaiting } from '../src/worktree/commit.ts';
import { ensureWorktree, removeWorktree, resetPart, updateWorktree } from '../src/worktree/worktrees.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { API, APP, BRANCH, commitSubmodules, ensure, headOf, leftInClones, OTHER, PATHS, PLACES, PLATFORM, read, remoteOf, REPOS, SECRETS, serverGit, states, SUBMODULES, superprojectFactory, type SuperprojectFactory, TICKET, TITLE, WANTED, work } from './superproject-at.ts';

describe('one folder with a worktree for each repo', () => {
  test('each is on the latest commit of its base branch, on the branch of the ticket', async () => {
    const at = await superprojectFactory();
    const made = await ensure(at);
    expect(made).toMatchObject({ folder: at.folder(), branch: BRANCH, base: 'main', updated: false });
    expect(made.submodules?.map(({ repo, path, folder, branch, readOnly }) => ({ repo, path, folder, branch, readOnly }))).toEqual(
      [API, APP].map(repo => ({ repo, path: PLACES[repo]!, folder: at.folder(PLACES[repo]), branch: BRANCH, readOnly: false }))
    );
    for (const [i, repo] of REPOS.entries()) {
      const git = at.git(PATHS[i]);
      expect((await git.text(['symbolic-ref', 'HEAD'])).trim()).toBe(`refs/heads/${BRANCH}`);
      expect((await git.text(['rev-parse', 'HEAD'])).trim()).toBe(await headOf(at.upstreams[repo]!.dir));
    }
    // The superproject pins the commit before it.
    expect(read(at, 'libs/api/src/api.ts')).toBe('latest\n');
    const pinned = (await at.git().text(['ls-tree', 'HEAD', 'libs/api'])).split(/\s/)[2]!;
    expect(await headOf(at.upstreams[API]!.dir, 'HEAD~1')).toBe(pinned);
    // Not one shows as changed, and the one that nobody listed is empty.
    for (const path of PATHS) expect(await at.git(path).text(['status', '--porcelain', '-z'])).toBe('');
    expect(readdirSync(at.folder('libs/secrets'))).toEqual([]);
    expect(existsSync(at.clone(SECRETS).dir)).toBe(false);
    expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
  });

  test('asking again returns the same, with everything in it', async () => {
    const at = await superprojectFactory();
    const made = await ensure(at);
    at.write({ 'libs/api/src/api.ts': 'mine\n', 'notes.txt': 'mine\n' });
    expect(await ensure(at)).toEqual(made);
    expect([read(at, 'libs/api/src/api.ts'), read(at, 'notes.txt')]).toEqual(['mine\n', 'mine\n']);
  });

  test('two tickets have their own, also when they are made at the same moment', async () => {
    const at = await superprojectFactory();
    await Promise.all([ensure(at), ensure(at, OTHER)]);
    at.write({ 'libs/api/src/api.ts': 'twelve\n' });
    expect(read(at, 'libs/api/src/api.ts', OTHER)).toBe('latest\n');
    await removeWorktree(at.options, TICKET);
    expect(states(at, OTHER)).toEqual(PATHS.map(path => [path, 'ready']));
    for (const path of PATHS) expect(await at.git(path, OTHER).text(['status', '--porcelain', '-z'])).toBe('');
    expect((await leftInClones(at)).length).toBe(2 * REPOS.length);
  });

  test('two processes that ask at the same moment get the same one', async () => {
    const at = await superprojectFactory();
    const both = await Promise.all([at.drive('ensure'), at.drive('ensure')]);
    expect(both.map(({ code, stderr }) => ({ code, stderr }))).toEqual([{ code: 0, stderr: '' }, { code: 0, stderr: '' }]);
    expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
    expect((await leftInClones(at)).length).toBe(2 * REPOS.length);
  });

  test('a branch from before in one of them stops the ticket, and nothing is made', async () => {
    const at = await superprojectFactory();
    const before = await headOf(at.upstreams[APP]!.dir);
    await serverGit(at.upstreams[APP]!.dir, ['branch', 'wozka/12-old-title']);
    await expect(ensure(at)).rejects.toThrow(/platform-app has a branch wozka\/12-old-title already/);
    expect(await headOf(at.upstreams[APP]!.dir, 'wozka/12-old-title')).toBe(before);
    expect(worktreesOf(at.store, TICKET)).toEqual([]);
    expect(existsSync(at.folder())).toBe(false);
    expect(await leftInClones(at)).toEqual([]);
  });

  test('a repo that cannot be reached stops the ticket, and nothing is made', async () => {
    const at = await superprojectFactory();
    const { [APP]: _, ...others } = at.upstreams;
    await expect(ensureWorktree({ ...at.options, remote: remoteOf(others) }, TICKET, WANTED)).rejects.toThrow();
    expect(worktreesOf(at.store, TICKET)).toEqual([]);
    expect(existsSync(at.folder())).toBe(false);
    // Control: with it, the same call makes them.
    await ensure(at);
    expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
  });
});

describe('the repos of a ticket stay the same', () => {
  test('one that is listed later is for the next ticket', async () => {
    const at = await superprojectFactory();
    await ensure(at, TICKET, { ...WANTED, submodules: [SUBMODULES[0]!] });
    expect((await ensure(at)).submodules?.map(({ repo }) => repo)).toEqual([API]);
    expect(readdirSync(at.folder('services/app'))).toEqual([]);
    expect((await ensure(at, OTHER)).submodules?.map(({ repo }) => repo)).toEqual([API, APP]);
  });

  test('a ticket from before any was listed goes on with its one worktree', async () => {
    const at = await superprojectFactory();
    await ensure(at, TICKET, { repo: PLATFORM, title: TITLE });
    const again = await ensure(at);
    expect(again.submodules).toBeUndefined();
    expect(readdirSync(at.folder('libs/api'))).toEqual([]);
  });

  test('escape: an agent that changes .gitmodules changes neither folder nor repo', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    const changed = '[submodule "libs/api"]\n\tpath = elsewhere\n\turl = https://github.com/acme/secrets.git\n';
    at.write({ '.gitmodules': changed });
    const asked: string[] = [];
    const again = await ensureWorktree({ ...at.options, remote: repo => (asked.push(repo), remoteOf(at.upstreams)(repo)) }, TICKET, WANTED);
    expect(again.submodules?.map(({ repo, path }) => [repo, path])).toEqual([[API, 'libs/api'], [APP, 'services/app']]);
    expect(asked).not.toContain(SECRETS);
    expect(existsSync(at.folder('elsewhere'))).toBe(false);
    // Control: on the base branch, another path counts for the next ticket.
    const pin = async (repo: string) => await headOf(at.upstreams[repo]!.dir);
    await commitSubmodules(at.upstreams[PLATFORM]!, { [API]: { path: 'elsewhere', commit: await pin(API) }, [APP]: { path: 'services/app', commit: await pin(APP) } });
    expect((await ensure(at, OTHER)).submodules?.map(({ repo, path }) => [repo, path])).toEqual([[API, 'elsewhere'], [APP, 'services/app']]);
    expect(readFileSync(join(at.folder('elsewhere', OTHER), 'src/api.ts'), 'utf8')).toBe('latest\n');
  });
});

describe('removing', () => {
  test('takes everything of the ticket out of every clone', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'libs/api/new.txt': 'not committed\n' });
    await removeWorktree(at.options, TICKET);
    expect(existsSync(at.folder())).toBe(false);
    expect(worktreesOf(at.store, TICKET)).toEqual([]);
    expect(await leftInClones(at)).toEqual([]);
  });
});

describe('a folder is reached through folders only', () => {
  /** Puts a link in the place of `libs`, to a folder of the developer that holds a folder `api`. */
  async function linked(home?: string) {
    const at = await superprojectFactory(undefined, home);
    await ensure(at);
    at.write({ 'libs/api/src/api.ts': 'committed\n' });
    await work(at);
    const theirs = join(tempDir(), 'theirs');
    mkdirSync(join(theirs, 'api'), { recursive: true });
    writeFileSync(join(theirs, 'api', 'own.txt'), 'own\n');
    const link = () => {
      renameSync(at.folder('libs'), join(at.folder(), '..', 'moved-away'));
      symlinkSync(theirs, at.folder('libs'));
    };
    const untouched = () => expect([readdirSync(theirs), readdirSync(join(theirs, 'api')), readFileSync(join(theirs, 'api', 'own.txt'), 'utf8')]).toEqual([['api'], ['own.txt'], 'own\n']);
    return { at, theirs, link, untouched };
  }

  const calls: [string, (at: SuperprojectFactory) => Promise<unknown>][] = [
    ['a commit', work],
    ['an update', at => updateWorktree(at.options, TICKET, AUTHOR)],
  ];
  for (const [what, call] of calls) {
    test(`escape: ${what} goes through no link in the place of a parent folder`, async () => {
      const { at, link, untouched } = await linked();
      at.write({ 'libs/api/src/api.ts': 'more\n' });
      // Control: with the folder as it was, the same call goes through.
      if (what === 'a commit') expect(await call(at)).toMatchObject({ result: 'committed' });
      else {
        await work(at);
        expect(await call(at)).toEqual({ result: 'current' });
      }
      link();
      await expect(call(at)).rejects.toThrow(/libs is no folder any more/);
      untouched();
      expect(states(at)).toContainEqual(['libs/api', 'broken']);
    });
  }

  test('escape: the folder that an agent moved away is never committed to the superproject; control: without it, the commit goes through', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    renameSync(at.folder('libs'), at.folder('away'));
    await expect(work(at)).rejects.toThrow(/libs/);
    await ensure(at);
    at.write({ 'docs/orders.md': 'orders\n' });
    const before = await at.git().text(['rev-parse', 'HEAD']);
    await expect(work(at)).rejects.toThrow(/away\/api/);
    expect(await at.git().text(['rev-parse', 'HEAD'])).toBe(before);
    rmSync(at.folder('away'), { recursive: true });
    expect(await work(at)).toMatchObject({ result: 'committed' });
    expect(await at.git().text(['ls-tree', '-r', '--name-only', 'HEAD', 'away'])).toBe('');
  });

  test('the next run begins with the folder made again from the branch', async () => {
    const { at, link, untouched } = await linked();
    link();
    await expect(work(at)).rejects.toThrow(/libs is no folder any more/);
    await ensure(at);
    expect(lstatSync(at.folder('libs')).isDirectory()).toBe(true);
    expect(read(at, 'libs/api/src/api.ts')).toBe('committed\n');
    expect(await at.git('libs/api').text(['status', '--porcelain', '-z'])).toBe('');
    expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
    // Its neighbour, which nobody listed, went with the folder. Without it no commit would go through.
    expect(readdirSync(at.folder('libs/secrets'))).toEqual([]);
    at.write({ 'libs/api/src/api.ts': 'after\n' });
    expect(await work(at)).toMatchObject({ result: 'committed' });
    untouched();
  });

  test('the same when the factory itself is reached through a link, as on another disk', async () => {
    const disk = join(tempDir(), 'disk');
    symlinkSync(tempDir(), disk);
    const { at, link, untouched } = await linked(join(disk, 'factory'));
    link();
    await expect(work(at)).rejects.toThrow(/libs is no folder any more/);
    await ensure(at);
    expect(read(at, 'libs/api/src/api.ts')).toBe('committed\n');
    untouched();
  });

  for (const first of [TICKET, OTHER]) test(`escape: a link to the same folder of another ticket, with ticket ${first.key} made first: that ticket's work stays, and the folder is made again`, async () => {
    const at = await superprojectFactory();
    await ensure(at, first);
    await ensure(at, first === TICKET ? OTHER : TICKET);
    at.write({ 'libs/api/src/api.ts': 'of the other\n' }, OTHER);
    renameSync(at.folder('libs'), join(at.folder(), '..', 'moved-away'));
    symlinkSync(at.folder('libs', OTHER), at.folder('libs'));
    await expect(work(at)).rejects.toThrow(/libs is no folder any more/);
    await ensure(at);
    expect(read(at, 'libs/api/src/api.ts')).toBe('latest\n');
    expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
    expect(read(at, 'libs/api/src/api.ts', OTHER)).toBe('of the other\n');
  });

  test('removing takes the link away and leaves what it leads to', async () => {
    const { at, link, untouched } = await linked();
    link();
    await removeWorktree(at.options, TICKET);
    untouched();
    expect(existsSync(at.folder())).toBe(false);
    expect(await leftInClones(at)).toEqual([]);
  });

  test('a folder that is gone is made again', async () => {
    const { at } = await linked();
    rmSync(at.folder('libs/api'), { recursive: true });
    await expect(work(at)).rejects.toThrow(/that folder is gone/);
    await ensure(at);
    expect(read(at, 'libs/api/src/api.ts')).toBe('committed\n');
  });

  test('a run that opens the ticket first finds the link too', async () => {
    const { at, link, untouched } = await linked();
    link();
    await expect(ensure(at)).rejects.toThrow(/libs is no folder any more/);
    await ensure(at);
    expect(read(at, 'libs/api/src/api.ts')).toBe('committed\n');
    untouched();
  });
});

describe('bringing each repo up to date', () => {
  const update = (at: SuperprojectFactory, leaveConflict = false) => updateWorktree(at.options, TICKET, AUTHOR, { leaveConflict });

  test('merges where the ticket has commits, and only moves the branch where it has none', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'libs/api/mine.txt': 'mine\n' });
    await work(at);
    for (const repo of REPOS) await at.publish(repo, { 'theirs.txt': `${repo}\n` });
    expect(await update(at)).toEqual({ result: 'updated' });
    for (const [i, path] of PATHS.entries()) expect(read(at, join(path, 'theirs.txt'))).toBe(`${REPOS[i]}\n`);
    expect(read(at, 'libs/api/mine.txt')).toBe('mine\n');
    const parents = async (path: string) => (await at.git(path).text(['rev-list', '--parents', '-n1', 'HEAD'])).trim().split(' ').length - 1;
    expect(await parents('libs/api')).toBe(2);
    for (const [path, repo] of [['', PLATFORM], ['services/app', APP]] as const) {
      expect((await at.git(path).text(['rev-parse', 'HEAD'])).trim()).toBe(await headOf(at.upstreams[repo]!.dir));
    }
    expect(await update(at)).toEqual({ result: 'current' });
  });

  test('a conflict in two repos waits in both, and the third is merged', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'build.sh': 'one\nmine\nthree\n', 'libs/api/orders.ts': 'one\nmine\nthree\n', 'services/app/mine.txt': 'mine\n' });
    await work(at);
    await at.publish(PLATFORM, { 'build.sh': 'one\ntheirs\nthree\n' });
    await at.publish(API, { 'orders.ts': 'one\ntheirs\nthree\n' });
    await at.publish(APP, { 'theirs.txt': 'theirs\n' });
    expect(await update(at, true)).toEqual({ result: 'conflict', files: ['build.sh', 'libs/api/orders.ts'], updated: true, waiting: true });
    expect(states(at)).toEqual([['', 'merging'], ['libs/api', 'merging'], ['services/app', 'ready']]);
    expect(read(at, 'libs/api/orders.ts')).toContain('<<<<<<<');
    expect(read(at, 'services/app/theirs.txt')).toBe('theirs\n');
    expect(mergeIsWaiting(at.store, TICKET)).toBe(true);
    // One that is left unsolved keeps both from being committed.
    at.write({ 'build.sh': 'one\nboth\nthree\n' });
    await expect(work(at)).rejects.toThrow(/libs\/api\/orders\.ts/);
    expect(mergeIsWaiting(at.store, TICKET)).toBe(true);
    at.write({ 'libs/api/orders.ts': 'one\nboth\nthree\n' });
    const done = await work(at);
    expect(done).toMatchObject({ result: 'committed', commits: [{ repo: PLATFORM, path: '' }, { repo: API, path: 'libs/api' }] });
    expect(mergeIsWaiting(at.store, TICKET)).toBe(false);
  });

  test('killed between two merges, the next call does the rest', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    for (const repo of REPOS) await at.publish(repo, { 'theirs.txt': 'theirs\n' });
    expect((await at.drive('update', 'updated', { count: 1 })).code).not.toBe(0);
    expect(existsSync(at.folder('libs/api/theirs.txt'))).toBe(false);
    expect(await update(at)).toEqual({ result: 'updated' });
    for (const path of PATHS) expect(read(at, join(path, 'theirs.txt'))).toBe('theirs\n');
  });

  test('changes that are not committed in one of them keep all from being changed', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'services/app/app.ts': 'mine\n' });
    for (const repo of REPOS) await at.publish(repo, { 'theirs.txt': 'theirs\n' });
    await expect(update(at)).rejects.toThrow(/services\/app has changes that are not committed/);
    for (const path of PATHS) expect(existsSync(at.folder(join(path, 'theirs.txt')))).toBe(false);
  });

  test('a base branch that moves a submodule changes nothing in any repo', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    const pin = async (repo: string) => ({ commit: await headOf(at.upstreams[repo]!.dir) });
    await at.publish(API, { 'theirs.txt': 'theirs\n' });
    const heads = async () => await Promise.all(PATHS.map(async path => (await at.git(path).text(['rev-parse', 'HEAD'])).trim()));
    const before = await heads();
    await commitSubmodules(at.upstreams[PLATFORM]!, { [API]: { path: 'services/api', ...(await pin(API)) }, [APP]: { path: 'services/app', ...(await pin(APP)) } });
    await expect(update(at)).rejects.toThrow(/moved the submodule github\.com\/acme\/platform-api.*it is in services\/api now.*start over/s);
    expect(await heads()).toEqual(before);
    await commitSubmodules(at.upstreams[PLATFORM]!, { [APP]: { path: 'services/app', ...(await pin(APP)) } });
    await expect(update(at)).rejects.toThrow(/moved the submodule github\.com\/acme\/platform-api.*not there any more/s);
    expect(await heads()).toEqual(before);
    // Control: with both in their places again, it goes through.
    await commitSubmodules(at.upstreams[PLATFORM]!, { [API]: { path: 'libs/api', ...(await pin(API)) }, [APP]: { path: 'services/app', ...(await pin(APP)) } });
    expect(await update(at)).toEqual({ result: 'updated' });
    expect(read(at, 'libs/api/theirs.txt')).toBe('theirs\n');
  });
});

test('a state that only an update or a merge has is finished in a submodule too', async () => {
  const at = await superprojectFactory();
  await ensure(at);
  at.write({ 'libs/api/orders.ts': 'one\nmine\nthree\n' });
  await work(at);
  await commit(at.upstreams[API]!.dir, { 'orders.ts': 'one\ntheirs\nthree\n' });
  await updateWorktree(at.options, TICKET, AUTHOR, { leaveConflict: true });
  expect(states(at)).toContainEqual(['libs/api', 'merging']);
  // A new run begins with the branch's last commit.
  await ensure(at);
  expect(states(at)).toEqual(PATHS.map(path => [path, 'ready']));
  expect(read(at, 'libs/api/orders.ts')).toBe('one\nmine\nthree\n');
});

describe('taking back one repo', () => {
  test('its branch and files go to the latest base commit, and the others stay', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'libs/api/src/api.ts': 'mine\n', 'services/app/app.ts': 'mine\n' });
    await work(at);
    at.write({ 'libs/api/left.txt': 'left\n', 'libs/api/new/left.txt': 'left\n', 'services/app/left.txt': 'left\n' });
    await at.publish(API, { 'theirs.txt': 'theirs\n' });
    expect(await resetPart(at.options, TICKET, 'libs/api')).toBe('reset');
    expect([read(at, 'libs/api/src/api.ts'), read(at, 'libs/api/theirs.txt')]).toEqual(['latest\n', 'theirs\n']);
    expect([existsSync(at.folder('libs/api/left.txt')), existsSync(at.folder('libs/api/new/left.txt'))]).toEqual([false, false]);
    expect([read(at, 'services/app/app.ts'), read(at, 'services/app/left.txt')]).toEqual(['mine\n', 'left\n']);
    expect(await headOf(at.upstreams[API]!.dir)).toBe((await at.git('libs/api').text(['rev-parse', 'HEAD'])).trim());
  });

  test('after a merge, a branch with later commits is kept', async () => {
    const at = await superprojectFactory();
    await ensure(at);
    at.write({ 'libs/api/src/api.ts': 'mine\n' });
    await work(at);
    const merged = (await at.git('libs/api').text(['rev-parse', 'HEAD'])).trim();
    at.write({ 'libs/api/src/api.ts': 'more\n' });
    await work(at);
    expect(await resetPart(at.options, TICKET, 'libs/api', { merged })).toBe('kept');
    expect(read(at, 'libs/api/src/api.ts')).toBe('more\n');
    // Control: at the commit that was merged it is taken back, and doing it again says the same.
    const later = (await at.git('libs/api').text(['rev-parse', 'HEAD'])).trim();
    for (let i = 0; i < 2; i++) expect(await resetPart(at.options, TICKET, 'libs/api', { merged: later })).toBe('reset');
    expect(read(at, 'libs/api/src/api.ts')).toBe('latest\n');
  });
});
