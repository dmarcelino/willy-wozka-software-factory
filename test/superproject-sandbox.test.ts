// The one sandbox of a superproject's ticket, with the stand-in for sbx: each `.git` file hidden, checked and restored, and
// a git per repo in it. The same with the real sbx: sandbox/superproject.test.ts.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carelessGit } from '../src/git.ts';
import { tempDir } from './helpers.ts';
import { API, APP, PATHS, PLATFORM, read, states, work } from './superproject-at.ts';
import { plantedRepo, superprojectBox, type SuperprojectBox } from './superproject-box.ts';

setDefaultTimeout(120_000);

const gitFiles = (at: SuperprojectBox) => PATHS.map(path => read(at, join(path, '.git')));
const plant = (at: SuperprojectBox, path: string, text = 'gitdir: /planted\n') => writeFileSync(join(at.folder(path), '.git'), text);

describe('one sandbox for all repos', () => {
  test('it holds the ticket\'s folder alone, and hides the .git file of each repo with one of the factory\'s', async () => {
    const at = await superprojectBox();
    await at.open();
    const [box, ...others] = await at.sbx.sandboxes();
    expect(others).toEqual([]);
    const mounts = at.sbx.calls().find(call => call.startsWith('create '))!;
    PATHS.forEach((path, index) => {
      const file = join(at.layout.sandboxes, `git-file-${index}`);
      expect(mounts).toContain(`${file}:${join(at.folder(path), '.git')}:ro`);
      expect(readFileSync(file, 'utf8')).toBe(`gitdir: /home/agent/.wozka/git/${index}\n`);
    });
    expect(mounts.split(' ').filter(word => word.endsWith(':ro'))).toHaveLength(3);
    expect(mounts).not.toContain(at.layout.repos);
    expect(box).toBe(at.record()!.name);
  });

  test('the agent\'s git works in each repo on its files alone', async () => {
    const at = await superprojectBox();
    await at.open();
    at.write({ 'libs/api/orders.ts': 'one\nchanged\nthree\n', 'libs/api/new.ts': 'new\n', 'services/app/app.ts': 'other\n' });
    await at.step(async () => {
      const git = async (path: string, args: string) => (await at.inside(path, `git ${args}`)).stdout;
      expect(await git('libs/api', 'diff --name-only')).toBe('orders.ts\n');
      expect(await git('libs/api', 'status --short')).toBe(' M orders.ts\n?? new.ts\n');
      expect(await git('services/app', 'status --short')).toBe(' M app.ts\n');
      expect(await git('', 'status --short')).toBe('');
      expect(await git('', 'ls-files')).toBe('.gitmodules\nREADME.md\nbuild.sh\n');
      // Control: without what the factory writes there, they show.
      await at.inside('', ': > "$GIT_DIR/info/exclude"');
      expect(await git('', 'status --short')).toContain('libs/');
    });
  });

  test('after a commit in one repo, each starts from the files as they are', async () => {
    const at = await superprojectBox();
    await at.open();
    const name = at.record()!.name;
    await at.step(() => at.inside('libs/api', 'echo changed > orders.ts'));
    await work(at);
    await at.step(async () => {
      for (const path of PATHS) expect((await at.inside(path, 'git status --short')).stdout).toBe('');
      expect((await at.inside('libs/api', 'git log --format=%s')).stdout.trim().split('\n')).toHaveLength(2);
    });
    // The same sandbox: only its own git repos are new.
    expect(at.record()!.name).toBe(name);
  });
});

describe('each .git file is guarded', () => {
  test('escape: another repo in a submodule\'s folder runs nothing here; control: git runs it before the factory looked', async () => {
    const at = await superprojectBox();
    await at.open();
    const { gitFile, mark } = await plantedRepo();
    const [before, name] = [gitFiles(at), at.record()!.name];
    const step = at.step(async () => {
      plant(at, 'libs/api', gitFile);
      // Control: plain git in that folder starts the program.
      await carelessGit(at.folder('libs/api'), ['status', '--porcelain']);
      expect(existsSync(mark)).toBe(true);
      rmSync(mark);
    });
    await expect(step).rejects.toThrow(/libs\/api\/\.git on this machine\. The file was restored/);
    expect(gitFiles(at)).toEqual(before);
    expect(await at.sbx.sandboxes()).toEqual([]);
    // As Archon looks between steps, and as the next run begins.
    await carelessGit(at.folder(), ['status', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=none']);
    await carelessGit(at.folder('libs/api'), ['status', '--porcelain']);
    await at.open();
    expect(existsSync(mark)).toBe(false);
    expect(at.record()!.name).not.toBe(name);
  });

  test('changed in several repos: all restored after one stop, and the error names each', async () => {
    const at = await superprojectBox();
    await at.open();
    const before = gitFiles(at);
    let calls = 0;
    const step = at.step(() => {
      for (const path of PATHS) plant(at, path);
      calls = at.sbx.calls().length;
    });
    const error = await step.then(() => undefined, (error: Error) => error);
    expect(error!.message).toMatch(/used root to change \S+\/12\/\.git on/);
    expect(error!.message).toMatch(/changed \S+\/libs\/api\/\.git on[\s\S]*changed \S+\/services\/app\/\.git on/);
    expect(gitFiles(at)).toEqual(before);
    expect(at.sbx.calls().slice(calls).filter(call => call.startsWith('stop '))).toHaveLength(1);
  });

  test('a link or a folder in its place is replaced by the file', async () => {
    const at = await superprojectBox();
    const elsewhere = tempDir();
    for (const put of [(path: string) => symlinkSync(elsewhere, path), (path: string) => mkdirSync(join(path, 'hooks'), { recursive: true })]) {
      await at.open();
      const before = gitFiles(at);
      await expect(at.step(() => {
        rmSync(join(at.folder('services/app'), '.git'));
        put(join(at.folder('services/app'), '.git'));
      })).rejects.toThrow('services/app/.git');
      expect(gitFiles(at)).toEqual(before);
      expect(readdirSync(elsewhere)).toEqual([]);
    }
  });

  test('without root: the submodule\'s folder moved away and another made in its place', async () => {
    const at = await superprojectBox();
    await at.open();
    const before = gitFiles(at);
    const step = at.step(() => {
      renameSync(at.folder('libs/api'), at.folder('moved'));
      mkdirSync(at.folder('libs/api'));
      plant(at, 'libs/api');
    });
    await expect(step).rejects.toThrow('by putting another folder in the place of the submodule\'s');
    expect(gitFiles(at)).toEqual(before);
    expect(at.record()!.state).toBe('making');
  });

  test('after the factory was killed during a step, the sandbox is stopped and each file checked before git uses a worktree', async () => {
    const at = await superprojectBox();
    await at.open();
    const { gitFile, mark } = await plantedRepo();
    for (const call of [at.open, at.update]) {
      const before = gitFiles(at);
      await at.killedInStep();
      expect((await at.driver.list()).filter(({ running }) => running)).toHaveLength(1);
      plant(at, 'libs/api', gitFile);
      await call();
      expect(gitFiles(at)).toEqual(before);
      expect((await at.driver.list()).filter(({ running }) => running)).toEqual([]);
      expect(existsSync(mark)).toBe(false);
      await at.open();
    }
  });
});

describe('a submodule\'s folder is reached through folders only', () => {
  test('escape: a link in the place of a parent folder; control: with the folder as it was, the step succeeds', async () => {
    const at = await superprojectBox();
    await at.open();
    await at.step(() => at.write({ 'libs/api/orders.ts': 'work\n' }));
    await work(at);
    const developer = tempDir();
    mkdirSync(join(developer, 'api'));
    writeFileSync(join(developer, 'api', 'own.txt'), 'own');
    const [app, root] = [read(at, 'services/app/.git'), read(at, '.git')];
    const step = at.step(() => {
      renameSync(at.folder('libs'), at.folder('moved'));
      symlinkSync(developer, at.folder('libs'));
      // The others are looked at too, although this one fails.
      for (const path of ['', 'services/app']) plant(at, path);
    });
    const error = await step.then(() => undefined, (error: Error) => error);
    expect(error!.message).toContain('libs is no folder any more');
    expect(error!.message).toContain('services/app/.git');
    expect([read(at, 'services/app/.git'), read(at, '.git')]).toEqual([app, root]);
    expect(readdirSync(join(developer, 'api'))).toEqual(['own.txt']);
    expect(await at.sbx.sandboxes()).toEqual([]);
    expect(states(at)).toEqual([['', 'ready'], ['libs/api', 'broken'], ['services/app', 'ready']]);

    // Until the next run nothing can use it, also not after somebody put a folder there.
    await expect(at.step(() => {})).rejects.toThrow('platform-api is not complete (broken)');
    rmSync(at.folder('libs'));
    mkdirSync(at.folder('libs/api'), { recursive: true });
    await expect(at.step(() => {})).rejects.toThrow('platform-api is not complete (broken)');
    rmSync(at.folder('libs'), { recursive: true });
    symlinkSync(developer, at.folder('libs'));

    await at.open();
    expect(lstatSync(at.folder('libs')).isDirectory()).toBe(true);
    expect(read(at, 'libs/api/orders.ts')).toBe('work\n');
    expect(readdirSync(join(developer, 'api'))).toEqual(['own.txt']);
    await at.step(() => {});
  });

  test('found before a step, and not after one: the step does not begin', async () => {
    const at = await superprojectBox();
    await at.open();
    const developer = tempDir();
    renameSync(at.folder('libs'), at.folder('moved'));
    symlinkSync(developer, at.folder('libs'));
    let began = false;
    await expect(at.step(() => void (began = true))).rejects.toThrow('libs is no folder any more');
    expect(began).toBe(false);
    expect(readdirSync(developer)).toEqual([]);
  });
});

describe('only the superproject\'s engine files count', () => {
  test('.archon/ of a submodule needs no approval; control: that of the superproject does', async () => {
    const engine = { '.archon/config.yaml': 'worktree:\n  baseBranch: main\n' };
    const at = await superprojectBox({ [API]: engine });
    await at.open();
    expect(read(at, 'libs/api/.archon/config.yaml')).toBe(engine['.archon/config.yaml']);
    const other = await superprojectBox({ [PLATFORM]: engine, [APP]: engine });
    const error = await other.open().then(() => undefined, (error: Error) => error);
    expect(error!.message).toContain(PLATFORM);
    expect(error!.message).not.toContain(APP);
  });
});
