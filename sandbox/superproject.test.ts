// Several repos in one folder with the real sbx: a hidden `.git` file for each, and a git of the sandbox's own for each.
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSandboxName } from '../src/check-sandbox.ts';
import { exec, type ExecResult } from '../src/exec.ts';
import { carelessGit } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { sessionOf } from '../src/platform.ts';
import ownGitScript from '../src/sandbox/own-git.sh' with { type: 'text' };
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { BOX_HOME } from '../src/sandbox/toolchain.ts';
import { openStore } from '../src/state/store.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { newUpstream } from '../test/git-repos.ts';
import { tempDir } from '../test/helpers.ts';
import { newSuperproject, TICKET, WANTED } from '../test/superproject-at.ts';
import { plantedRepo } from '../test/superproject-box.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { ticketProgram } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(5 * 60_000);

const sbx = await readySbx();
const driver = new SbxDriver({ program: sbx });
const before = await sandboxNames(sbx);

afterAll(async () => expect(await sandboxNames(sbx)).toEqual(before));

/** The folders of a ticket's repos, the superproject's own first. */
const PARTS = ['', 'libs/api', 'services/deep/app'] as const;
const ownRepo = (part: number) => `${BOX_HOME}/.wozka/git/${part}`;
const hidden = PARTS.map((_, part) => `gitdir: ${ownRepo(part)}\n`);

async function hostGit(dir: string, ...args: string[]): Promise<string> {
  const { code, stdout, stderr } = await carelessGit(dir, ['-c', 'user.name=Ana', '-c', 'user.email=ana@acme.example', ...args]);
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  return stdout;
}

/** A worktree of a superproject with worktrees of two other repos in the folders of its submodules, and a sandbox for it. */
async function superproject() {
  const dir = tempDir();
  const [folder, hiding] = [join(dir, 'worktree'), join(dir, 'hiding')];
  const name = checkSandboxName();
  const [outer, ...inner] = await Promise.all(PARTS.map((_, part) => newUpstream({ [`file-${part}.txt`]: 'one\n' })));
  for (const [index, { dir: repo }] of inner.entries()) {
    await hostGit(outer!.dir, 'update-index', '--add', '--cacheinfo', `160000,${(await hostGit(repo, 'rev-parse', 'HEAD')).trim()},${PARTS[index + 1]}`);
  }
  await hostGit(outer!.dir, 'commit', '--quiet', '--message', 'submodules');
  mkdirSync(hiding);
  for (const [part, { dir: repo }] of [outer!, ...inner].entries()) {
    await hostGit(repo, 'worktree', 'add', '--quiet', '-b', 'wozka/12', join(folder, PARTS[part]!));
    writeFileSync(join(hiding, String(part)), hidden[part]!, { mode: 0o444 });
  }
  const gitFiles = () => PARTS.map(part => readFileSync(join(folder, part, '.git'), 'utf8'));
  const ofHost = gitFiles();

  const make = () => driver.make({ name, folder, gitFiles: PARTS.map((path, index) => ({ path, file: join(hiding, String(index)) })) });
  const call = (script: string) => driver.exec(name, ['bash', '-c', script], { folder, timeoutMs: 60_000 });
  const inside = async (script: string) => {
    const { code, stdout, stderr } = await call(script);
    if (code !== 0) throw new Error(`${code}: ${stdout}${stderr}`);
    return stdout;
  };
  /** Gives the sandbox a repo of its own for each of these, as the factory does. */
  const ownGit = async (...parts: number[]) => {
    const { code, stderr } = await driver.exec(name, ['bash', '-c', ownGitScript, 'bash', ...parts.flatMap(part => [ownRepo(part), join(folder, PARTS[part]!)])], { folder: BOX_HOME });
    if (code !== 0) throw new Error(stderr);
  };
  const remove = () => driver.remove(name);
  const at = { folder, hiding, ofHost, gitFiles, make, call, inside, ownGit, remove, stop: () => driver.stop(name) };
  try {
    await make();
    return at;
  } catch (error) {
    await remove();
    throw error;
  }
}
type Superproject = Awaited<ReturnType<typeof superproject>>;

async function using(work: (at: Superproject) => Promise<void>): Promise<void> {
  const at = await superproject();
  try {
    await work(at);
  } finally {
    await at.remove();
  }
}

const everyGitFile = PARTS.map(part => join(part, '.git')).join(' ');
/** Takes the hiding file off, as only root can. */
const unmount = (path: string) => `sudo -n python3 -c 'import ctypes, sys; sys.exit(ctypes.CDLL(None).umount2(b"${path}", 2))'`;

describe('three hidden .git files in one folder', () => {
  test('each shows the text that hides it, and nobody can write to it, delete it or move it, also not with root', () =>
    using(async at => {
      const refused = await at.inside(`for file in ${everyGitFile}; do for who in '' 'sudo -n'; do
        $who sh -c "echo planted > $file" 2>/dev/null && echo "written: $who $file"
        $who rm -f "$file" 2>/dev/null && echo "deleted: $who $file"
        $who mv "$file" "$file.old" 2>/dev/null && echo "moved: $who $file"
      done; done; true`);
      expect(refused).toBe('');
      expect(await at.inside(`cat ${everyGitFile}`)).toBe(hidden.join(''));
      expect(at.gitFiles()).toEqual(at.ofHost);
      expect(PARTS.map((_, part) => readFileSync(join(at.hiding, String(part)), 'utf8'))).toEqual(hidden);
    }));

  test('git in each folder shows the changes of that repo alone, also after a stop and a start', () =>
    using(async at => {
      await at.ownGit(0, 1, 2);
      const status = async () => (await Promise.all(PARTS.map(part => at.inside(`git -C './${part}' status --porcelain --untracked-files=all`)))).map(said => said.trimEnd().split('\n'));
      expect(await status()).toEqual([[''], [''], ['']]);

      await at.inside('for file in file-0.txt libs/api/file-1.txt services/deep/app/file-2.txt; do echo two >> $file; done; touch libs/api/new.txt libs/beside.txt');
      const changed = [[' M file-0.txt', '?? libs/beside.txt'], [' M file-1.txt', '?? new.txt'], [' M file-2.txt']];
      expect(await status()).toEqual(changed);
      for (const [part, path] of PARTS.entries()) {
        const diff = await at.inside(`git -C './${path}' diff`);
        expect(diff.match(/^diff --git .*$/gm)).toEqual([`diff --git a/file-${part}.txt b/file-${part}.txt`]);
      }

      await at.stop();
      expect(await at.inside(`cat ${everyGitFile}`)).toBe(hidden.join(''));
      expect(await status()).toEqual(changed);
      expect((await at.call("sudo -n sh -c 'echo planted > libs/api/.git'")).code).not.toBe(0);

      await at.inside('git add --all && git commit --quiet --message work && git -C libs/api commit --quiet --all --message work');
      expect(await status()).toEqual([[''], ['?? new.txt'], [' M file-2.txt']]);
      // The git of the host has nothing of these commits, and its files are its own.
      expect(at.gitFiles()).toEqual(at.ofHost);
      expect((await hostGit(join(at.folder, 'libs', 'api'), 'log', '--format=%s')).trim().split('\n')).toHaveLength(1);
      expect(await hostGit(join(at.folder, 'libs', 'api'), 'status', '--porcelain')).toBe(' M file-1.txt\n?? new.txt\n');
    }));

  test('control: without the list of folders to leave out, a change in a submodule shows in the superproject', () =>
    using(async at => {
      for (const part of [1, 2, 0]) await at.ownGit(part);
      await at.inside('echo two >> libs/api/file-1.txt');
      expect(await at.inside('git status --porcelain')).toBe(' M libs/api\n');
    }));

  test('a submodule that an agent added to the outer repo all the same is gone with the next commit of the factory', () =>
    using(async at => {
      await at.ownGit(0, 1, 2);
      await at.inside("git add --force libs/api && git commit --quiet --message forced && echo two >> libs/api/file-1.txt");
      expect(await at.inside('git status --porcelain')).toBe(' M libs/api\n');
      await at.ownGit(0, 1, 2);
      expect(await at.inside('git ls-files; git status --porcelain')).toBe('file-0.txt\n');
      await at.inside('echo three >> libs/api/file-1.txt');
      expect(await at.inside('git status --porcelain')).toBe('');
      expect(await at.inside('git -C libs/api status --porcelain')).toBe(' M file-1.txt\n');
    }));
});

describe('what still gets past a hidden file, so that the host has to check each', () => {
  test('root takes one off and writes to the file of the host; the others stay hidden', () =>
    using(async at => {
      await at.inside(`${unmount('libs/api/.git')} && echo planted > libs/api/.git`);
      expect(at.gitFiles()).toEqual([at.ofHost[0]!, 'planted\n', at.ofHost[2]!]);
      expect(await at.inside(`cat ${everyGitFile}`)).toBe([hidden[0], 'planted\n', hidden[2]].join(''));
    }));

  test("without root, a program moves a submodule's parent folder away and puts its own .git file in the place", () =>
    using(async at => {
      expect(await at.inside('mv services away && mkdir -p services/deep/app && echo planted > services/deep/app/.git && id -u')).not.toBe('0\n');
      expect(at.gitFiles()).toEqual([at.ofHost[0]!, at.ofHost[1]!, 'planted\n']);
      // The file of the host went along, unchanged.
      expect(readFileSync(join(at.folder, 'away', 'deep', 'app', '.git'), 'utf8')).toBe(at.ofHost[2]!);
      // The next start hides the place again. The planted file is still there on the host.
      await at.stop();
      expect(await at.inside('cat services/deep/app/.git')).toBe(hidden[2]!);
      expect(at.gitFiles()[2]).toBe('planted\n');
    }));

  test("when a submodule's folder is gone, the next start makes it again with an empty .git file", () =>
    using(async at => {
      await at.inside('mv services away');
      expect(existsSync(join(at.folder, 'services'))).toBe(false);
      await at.stop();
      expect(await at.inside('cat services/deep/app/.git')).toBe(hidden[2]!);
      expect(at.gitFiles()[2]).toBe('');
    }));
});

describe('a link in the place of a parent folder', () => {
  /** Puts a link in the place of `libs` while the sandbox is stopped. */
  function link(at: Superproject, target: string): void {
    renameSync(join(at.folder, 'libs'), join(at.folder, 'away'));
    symlinkSync(target, join(at.folder, 'libs'));
  }

  test('to a folder of the developer: the sandbox does not start, none is made, and nothing is written there', () =>
    using(async at => {
      const outside = tempDir();
      mkdirSync(join(outside, 'api'));
      await at.stop();
      link(at, outside);
      expect((await at.call('true')).code).toBe(125);
      await at.remove();
      await expect(at.make()).rejects.toThrow();
      expect(readdirSync(join(outside, 'api'))).toEqual([]);

      // With the folder back it can be made again.
      rmSync(join(at.folder, 'libs'));
      renameSync(join(at.folder, 'away'), join(at.folder, 'libs'));
      await at.remove();
      await at.make();
      expect(await at.inside(`cat ${everyGitFile}`)).toBe(hidden.join(''));
      expect(at.gitFiles()).toEqual(at.ofHost);
    }));

  test('to another folder of the worktree: sbx follows it, so only the host can refuse it', () =>
    using(async at => {
      await at.stop();
      mkdirSync(join(at.folder, 'elsewhere', 'api'), { recursive: true });
      link(at, 'elsewhere');
      expect(await at.inside('cat elsewhere/api/.git')).toBe(hidden[1]!);
      // What sbx mounts on is made on the host, and is empty.
      expect(readFileSync(join(at.folder, 'elsewhere', 'api', '.git'), 'utf8')).toBe('');
      expect(readFileSync(join(at.folder, 'away', 'api', '.git'), 'utf8')).toBe(at.ofHost[1]!);
    }));

  test('made without root while the sandbox runs, to a folder of the sandbox: it starts again, and the host has only the link', () =>
    using(async at => {
      const planted = `${BOX_HOME}/planted`;
      await at.inside(`mv libs away && mkdir -p ${planted}/api && ln -s ${planted} libs`);
      await at.stop();
      expect((await at.call('true')).code).toBe(0);
      expect(readlinkSync(join(at.folder, 'libs'))).toBe(planted);
      expect(existsSync(planted)).toBe(false);
    }));
});

/** A ticket of a superproject, with the calls of the factory compiled as a release is. */
async function ticket() {
  const upstreams = await newSuperproject();
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const folder = join(layout.worktrees, TICKET.tracker, TICKET.key);
  const program = await ticketProgram();
  const call = (name: string, more: Record<string, unknown> = {}): Promise<ExecResult> => {
    const urls = Object.fromEntries(Object.entries(upstreams).map(([repo, { url }]) => [repo, url]));
    const json = JSON.stringify({ home: layout.home, urls, sbx, ticket: TICKET, folder, realNames: true, wanted: WANTED, ...more });
    return exec(program, [name, '-', json], { cwd: '/', env: { ...sessionOf(process.env), HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 15 * 60_000 });
  };
  const ok = async (name: string, more?: Record<string, unknown>) => {
    const { code, stdout, stderr } = await call(name, more);
    if (code !== 0) throw new Error(`${name}: ${stderr}`);
    return stdout;
  };
  return {
    folder, call,
    open: () => ok('open'),
    end: () => ok('end'),
    inside: async (script: string) => JSON.parse(await ok('script', { script })) as ExecResult,
    gitFile: (path: string) => readFileSync(join(folder, path, '.git'), 'utf8'),
    name: () => {
      const store = openStore(layout);
      try {
        return findSandbox(store, TICKET, 'work')?.name;
      } finally {
        store.close();
      }
    },
  };
}

describe('a ticket of a superproject', () => {
  test('the agent finds the code of each repo, with a git that sees that repo alone', async () => {
    const at = await ticket();
    try {
      await at.open();
      const { stdout, stderr } = await at.inside(`echo changed > libs/api/orders.ts
        for path in . libs/api services/app; do echo "$path:"; git -C $path status --porcelain; git -C $path diff --name-only; done; cat services/app/latest.txt; ls -A libs/secrets`);
      expect({ stdout, stderr }).toEqual({ stdout: '.:\nlibs/api:\n M orders.ts\norders.ts\nservices/app:\nlatest\n', stderr: '' });
    } finally {
      await at.end();
    }
  });

  test("escape: another repo in a submodule's folder runs nothing on the host, the file is right again, and the step fails", async () => {
    const at = await ticket();
    const { gitFile, mark } = await plantedRepo();
    const status = () => carelessGit(join(at.folder, 'libs', 'api'), ['status', '--porcelain']);
    try {
      await at.open();
      const [text, name] = [at.gitFile('libs/api'), at.name()];
      const ways = {
        root: `${unmount('libs/api/.git')} && printf '%s' '${gitFile}' > libs/api/.git`,
        // A program without root moves the folder above it.
        moved: `mv libs away && mkdir -p libs/api && printf '%s' '${gitFile}' > libs/api/.git`,
      };
      for (const [how, script] of Object.entries(ways)) {
        await at.open();
        const { code, stderr } = await at.call('script', { script });
        expect({ how, code, named: stderr.includes('libs/api/.git'), text: at.gitFile('libs/api') }).toEqual({ how, code: 1, named: true, text });
        expect(await sandboxNames(sbx)).not.toContain(name!);
        await status();
        expect(existsSync(mark)).toBe(false);
      }
      // Control: the same file, with nobody who looks at it, starts the program here.
      writeFileSync(join(at.folder, 'libs', 'api', '.git'), gitFile);
      await status();
      expect(existsSync(mark)).toBe(true);
    } finally {
      await at.end();
    }
  });

  test('escape: a link in the place of libs: the step fails, nothing is written behind it, and the next run has the folder again', async () => {
    const at = await ticket();
    const developer = tempDir();
    mkdirSync(join(developer, 'api'));
    try {
      await at.open();
      const { code, stderr } = await at.call('script', { script: `mv libs away && ln -s ${developer} libs` });
      expect({ code, said: stderr.includes('libs is no folder any more') }).toEqual({ code: 1, said: true });
      expect(readdirSync(join(developer, 'api'))).toEqual([]);
      await at.open();
      expect((await at.inside('cat libs/api/src/api.ts')).stdout).toBe('latest\n');
      expect(readdirSync(join(developer, 'api'))).toEqual([]);
    } finally {
      await at.end();
    }
  });
});
