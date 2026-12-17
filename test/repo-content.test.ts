import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Content, type Found, isProblem, readCommit, readContent } from '../src/guard/content.ts';
import { compare, forget, keep, keptTree, writeTree } from '../src/guard/kept.ts';
import { findGitLfs, Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { Clone, type CloneOptions } from '../src/worktree/clone.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { AUTHOR, commit, commitRaw, newUpstream, type Upstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { describeLfs, lfsServer } from './lfs-server.ts';
import { writeFiles } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const TICKET = { tracker: REPO, key: '12' };
const FILES = { '.archon/config.yaml': 'env:\n  A: b\n', '.archon/scripts/run.sh': '#!/bin/sh\necho hi\n', '.archon/workflows/build.yaml': 'name: build\n' };

/** A folder with these files. */
function folder(files: Record<string, string> = FILES): string {
  const root = tempDir();
  writeFiles(root, files);
  return root;
}
const content = (found: Found): Content => {
  if (found === undefined || isProblem(found)) throw new Error(`No content: ${JSON.stringify(found)}`);
  return found;
};
const print = (root: string) => content(readContent(root)).fingerprint;
const caseMatters = (() => {
  const root = folder({ a: '' });
  return !existsSync(join(root, 'A'));
})();

describe('the content of a folder', () => {
  test('is every file in it, in one order, and nothing from beside it', () => {
    const root = folder({ ...FILES, 'README.md': 'x', '.archon/.hidden': '', '.archon/Ünicode name\n': 'x' });
    expect(content(readContent(root)).files.map(({ name }) => name)).toEqual(['.archon/.hidden', '.archon/config.yaml', '.archon/scripts/run.sh', '.archon/workflows/build.yaml', '.archon/Ünicode name\n']);
    expect(print(folder())).toBe(print(folder()));
    expect(print(folder())).toMatch(/^[0-9a-f]{64}$/);
  });

  test('is nothing without files', () => {
    expect(readContent(folder({ 'README.md': 'x' }))).toBeUndefined();
    const root = folder({});
    mkdirSync(join(root, '.archon', 'workflows'), { recursive: true });
    expect(readContent(root)).toBeUndefined();
  });

  const changes: [string, (root: string) => void][] = [
    ['another content', root => writeFileSync(join(root, '.archon/config.yaml'), 'env:\n  A: c\n')],
    ['a new file in the root of it', root => writeFileSync(join(root, '.archon/.env'), '')],
    ['a new file deeper', root => writeFiles(root, { '.archon/workflows/a/b/c': '' })],
    ['a file less', root => rmSync(join(root, '.archon/scripts/run.sh'))],
    ['another name', root => renameSync(join(root, '.archon/scripts'), join(root, '.archon/script'))],
    ['a name in another case', root => renameSync(join(root, '.archon/config.yaml'), join(root, '.archon/Config.yaml'))],
    ['a file that can be run as a program', root => chmodSync(join(root, '.archon/scripts/run.sh'), 0o755)],
    ['two contents that are swapped', root => {
      const [a, b] = [join(root, '.archon/config.yaml'), join(root, '.archon/workflows/build.yaml')];
      renameSync(a, `${root}/x`);
      renameSync(b, a);
      renameSync(`${root}/x`, b);
    }],
  ];
  test.each(changes)('%s gives another fingerprint', (_, change) => {
    const root = folder();
    change(root);
    expect(print(root)).not.toBe(print(folder()));
  });

  test('two files cannot look like one', () => {
    const one = folder({ '.archon/a': 'x' });
    const [file] = content(readContent(one)).files;
    const both = folder({ '.archon/a': 'x', '.archon/b': 'x' });
    const joined = folder({ [`.archon/a - 1 ${file!.sha256}\n9 .archon`]: 'x' });
    expect(new Set([print(one), print(both), print(joined)]).size).toBe(3);
  });

  test('its date makes no difference', () => {
    const root = folder();
    utimesSync(join(root, '.archon/config.yaml'), 0, 0);
    expect(print(root)).toBe(print(folder()));
  });
});

describe('what cannot be approved', () => {
  const secret = join(tempDir(), 'secret');
  writeFileSync(secret, 'made-up secret');
  const pipe = (path: string) => void Bun.spawnSync(['/usr/bin/mkfifo', path]);
  const cases: [string, (root: string) => void, string, string][] = [
    ['the folder as a link', root => { writeFiles(root, { 'elsewhere/config.yaml': '' }); symlinkSync('elsewhere', join(root, '.archon')); }, '.archon', 'It is a link'],
    ['the folder as a file', root => writeFileSync(join(root, '.archon'), ''), '.archon', 'It is not a folder'],
    ['the folder as a pipe', root => pipe(join(root, '.archon')), '.archon', 'It is not a folder'],
    ['a link in it', root => { writeFiles(root, FILES); symlinkSync('config.yaml', join(root, '.archon/other.yaml')); }, '.archon/other.yaml', 'It is a link'],
    ['a link to a folder deeper', root => { writeFiles(root, FILES); symlinkSync('../../src', join(root, '.archon/workflows/more')); }, '.archon/workflows/more', 'It is a link'],
    ['a link to a private file', root => { writeFiles(root, FILES); symlinkSync(secret, join(root, '.archon/mine')); }, '.archon/mine', 'It is a link'],
    ['a link to nothing', root => { writeFiles(root, FILES); symlinkSync('/nowhere', join(root, '.archon/gone')); }, '.archon/gone', 'It is a link'],
    ['a pipe in it', root => { writeFiles(root, FILES); pipe(join(root, '.archon/pipe')); }, '.archon/pipe', 'It is not a plain file'],
    ['a pipe deeper', root => { writeFiles(root, FILES); pipe(join(root, '.archon/workflows/pipe')); }, '.archon/workflows/pipe', 'It is not a plain file'],
    ['data of git in it', root => writeFiles(root, { ...FILES, '.archon/x/.GIT/config': '' }), '.archon/x/.GIT', 'Git keeps its own data'],
    ['a file that cannot be read', root => { writeFiles(root, FILES); chmodSync(join(root, '.archon/config.yaml'), 0); }, '.archon/config.yaml', 'It cannot be read'],
    ['1,001 files', root => writeFiles(root, Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`.archon/${i % 7}/${i}`, '']))), '.archon', 'more than 1,000 files'],
    ['1,001 folders', root => Array.from({ length: 1001 }, (_, i) => mkdirSync(join(root, '.archon', String(i)), { recursive: true })), '.archon', 'more than 1,000 folders'],
    ['more than 10 MB', root => { writeFiles(root, FILES); writeFileSync(join(root, '.archon/big'), Buffer.alloc(10_000_000)); }, '.archon', 'more than 10 MB'],
  ];
  test.each(cases)('%s', (_, plant, name, problem) => {
    const root = folder({});
    plant(root);
    const found = readContent(root);
    expect(found).toMatchObject({ name });
    expect((found as { problem: string }).problem).toContain(problem);
    expect(JSON.stringify(found)).not.toContain('made-up secret');
  });

  test('1,000 files can be', () => {
    expect(content(readContent(folder(Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`.archon/${i}`, ''])))))).toMatchObject({ files: { length: 1000 } });
  });

  test.skipIf(caseMatters)('another spelling that this disk takes for the name', () => {
    expect(readContent(folder({ '.Archon/config.yaml': '' }))).toEqual({ name: '.Archon', problem: 'This disk takes it for .archon. Give it that name' });
    expect(readContent(folder({ '.ARCHON/config.yaml': '' }))).toMatchObject({ name: '.ARCHON' });
  });
});

/** A factory with a clone of the repo, fetched, and what it finds on the base branch. */
async function cloned(upstream: Upstream, more: Partial<CloneOptions> & { lfsUrl?: string } = {}) {
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const options = { ...more, remote: () => ({ url: upstream.url, lfsUrl: more.lfsUrl ?? 'http://127.0.0.1:9/lfs', protocol: 'file' as const }) };
  await Clone.use(layout, REPO, options, clone => clone.fetch('main'));
  const clone = Clone.reader(layout, REPO, options);
  const onBase = async () => readCommit(clone, await clone.fetched('main'), layout);
  const inWorktree = async () => {
    const store = openStore(layout);
    recordTicket(store, TICKET);
    return readContent((await ensureWorktree({ layout, store, ...options }, TICKET, { repo: REPO, title: 'x' })).folder);
  };
  return { layout, options, clone, onBase, inWorktree, leftovers: () => (existsSync(layout.tmp) ? readdirSync(layout.tmp) : []) };
}

describe('the content of a commit', () => {
  test('is nothing in a repo without the folder', async () => {
    const at = await cloned(await newUpstream());
    expect(await at.onBase()).toBeUndefined();
    expect(at.leftovers()).toEqual([]);
  });

  test('has the fingerprint of a new worktree, with rules for line endings and ids, and runs no filter of the repo', async () => {
    const mark = join(tempDir(), 'ran');
    const planted = writeProgram(join(tempDir(), 'planted'), `#!/bin/sh\ntouch '${mark}'\ncat\n`);
    const upstream = await newUpstream({
      ...FILES, '.archon/id.txt': '$Id$\n', '.archon/.gitattributes': '*.txt ident\n', '.archon/workflows/raw name *?.yaml': 'x\n',
      '.gitattributes': '*.yaml text eol=crlf\n*.sh filter=planted\n', '.gitconfig': `[filter "planted"]\n\tsmudge = ${planted}\n`,
    });
    chmodSync(join(upstream.dir, '.archon/scripts/run.sh'), 0o755);
    await commit(upstream.dir, {});
    const at = await cloned(upstream);
    const base = content(await at.onBase());
    expect(base).toEqual(content(await at.inWorktree()));
    const text = (name: string) => base.files.find(file => file.name === name)!.bytes.toString();
    expect(text('.archon/config.yaml')).toBe('env:\r\n  A: b\r\n');
    expect(text('.archon/id.txt')).toMatch(/^\$Id: [0-9a-f]+ \$\n$/);
    expect(base.files.map(({ executable }) => executable)).toContain(true);
    expect(existsSync(mark)).toBe(false);
    expect(at.leftovers()).toEqual([]);
  });

  const raw = async (dir: string, entry: string) => {
    const git = new Git(join(dir, '.git'), { worktree: dir });
    await git.text(['update-index', '--add', '--cacheinfo', entry]);
    await git.text(['commit', '--quiet', '--message', 'planted'], { author: AUTHOR });
  };
  test.each([
    ['a submodule in it', '160000', '.archon/more', '.archon/more', 'It is a submodule'],
    ['a submodule in its place', '160000', '.archon', '.archon', 'It is a submodule'],
    ['a link in it', '120000', '.archon/more', '.archon/more', 'It is a link'],
    ['a link in its place', '120000', '.archon', '.archon', 'It is a link'],
    ['a file in its place', '100644', '.archon', '.archon', 'It is not a folder'],
    ['another spelling', '100644', '.ARCHON/config.yaml', '.ARCHON', 'A disk can take it for .archon'],
    ['another spelling with wide letters', '100644', '.ａrchon/config.yaml', '.ａrchon', 'A disk can take it for .archon'],
    ['another spelling with a letter that cannot be seen', '100644', '.arc\u200bhon/config.yaml', '.arc\u200bhon', 'A disk can take it for .archon'],
  ])('%s cannot be approved', async (_, mode, path, name, problem) => {
    const upstream = await newUpstream();
    const git = new Git(join(upstream.dir, '.git'));
    const id = mode === '160000' ? (await git.text(['rev-parse', 'HEAD'])).trim() : (await git.text(['rev-parse', 'HEAD:README.md'])).trim();
    await raw(upstream.dir, `${mode},${id},${path}`);
    const at = await cloned(upstream);
    const found = await at.onBase();
    expect(found).toMatchObject({ name });
    expect((found as { problem: string }).problem).toContain(problem);
    expect(at.leftovers()).toEqual([]);
  });

  test('two names that the disk cannot keep apart are an error, and the scratch folder is gone after one', async () => {
    const upstream = await newUpstream();
    await commitRaw(upstream.dir, { '.archon/a.yaml': 'one', '.archon/A.yaml': 'two' });
    const at = await cloned(upstream);
    if (!caseMatters) await expect(at.onBase()).rejects.toThrow('two files that this disk cannot keep apart');
    const commit = await at.clone.fetched('main');
    const failing = Object.assign(Object.create(at.clone) as Clone, { assertNamesFit: async () => {}, writeFiles: async () => { throw new Error('the disk is full'); } });
    await expect(readCommit(failing, commit, at.layout)).rejects.toThrow('the disk is full');
    expect(at.leftovers()).toEqual([]);
  });
});

describeLfs('files of the folder in Git LFS', () => {
  test('have the fingerprint of a worktree, and only they are downloaded', async () => {
    const server = lfsServer();
    try {
      const upstream = await newUpstream({ '.gitattributes': '*.bin filter=lfs -text\n', '.archon/tool.bin': 'the tool', 'other.bin': 'not needed' }, server.lfs);
      server.requests.length = 0;
      const at = await cloned(upstream, { gitLfs: findGitLfs(process.env.PATH), lfsUrl: server.lfs.url });
      const base = content(await at.onBase());
      expect(base.files.map(({ bytes }) => bytes.toString())).toEqual(['the tool']);
      expect(server.requests.filter(request => request.startsWith('GET'))).toHaveLength(1);
      expect(content(await at.inWorktree()).fingerprint).toBe(base.fingerprint);
    } finally {
      await server.stop();
    }
  });

  test('are not looked for when only other files of the repo are there', async () => {
    const server = lfsServer();
    try {
      const upstream = await newUpstream({ ...FILES, '.gitattributes': '*.bin filter=lfs -text\n', 'other.bin': 'not needed' }, server.lfs);
      const at = await cloned(upstream);
      expect(content(await at.onBase()).files).toHaveLength(3);
    } finally {
      await server.stop();
    }
  });
});

describe('kept content', () => {
  const tree = (at: Awaited<ReturnType<typeof cloned>>, root: string) => writeTree(at.clone, content(readContent(root)).files, at.layout);

  test('has the exact bytes, whatever the repo says about them, and stays after git cleaned up and fetched', async () => {
    const at = await cloned(await newUpstream({ '.gitattributes': '* text eol=lf ident\n' }));
    const root = folder({ '.archon/a, b.txt': 'one\r\ntwo\n$Id: x $\n', '.archon/.gitattributes': '* text eol=lf\n', ...Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`.archon/many/${i}`, `${i}`])) });
    chmodSync(join(root, '.archon/many/7'), 0o755);
    const id = await tree(at, root);
    await keep(at.clone, 'archon', 'a'.repeat(64), id);
    await at.clone.git.text(['gc', '--prune=now', '--quiet']);
    await at.clone.fetch('main');
    expect(await keptTree(at.clone, 'archon', 'a'.repeat(64))).toBe(id);
    expect(await keptTree(at.clone, 'sandbox', 'a'.repeat(64))).toBeUndefined();
    expect(await at.clone.git.text(['cat-file', 'blob', `${id}:.archon/a, b.txt`])).toBe('one\r\ntwo\n$Id: x $\n');
    expect(await at.clone.git.text(['ls-tree', id, '.archon/many/7'])).toStartWith('100755');
    expect((await at.clone.git.text(['ls-tree', '-r', '--name-only', id])).trim().split('\n')).toHaveLength(152);
    expect(at.leftovers()).toEqual([]);
    await forget(at.clone, 'archon', 'a'.repeat(64));
    await forget(at.clone, 'archon', 'a'.repeat(64));
    expect(await keptTree(at.clone, 'archon', 'a'.repeat(64))).toBeUndefined();
  });

  test('is compared file by file, and no rule of the repo hides anything', async () => {
    const hiding = { '.gitattributes': '* -diff binary\n' };
    const at = await cloned(await newUpstream(hiding));
    await at.clone.git.text(['update-ref', 'refs/heads/main', await at.clone.fetched('main')]);
    const before = folder({ ...FILES, '.archon/.gitattributes': '* -diff\n', '.archon/gone': 'bye\n', '.archon/same': 'same', '.archon/program': 'a\0b' });
    const after = folder({ ...FILES, '.archon/.gitattributes': '* -diff\n', '.archon/config.yaml': 'env:\n  A: c', '.archon/new *': 'hello\n', '.archon/same': 'same', '.archon/program': 'a\0c' });
    chmodSync(join(after, '.archon/scripts/run.sh'), 0o755);
    expect(await compare(at.clone, await tree(at, before), await tree(at, after))).toEqual([
      { name: '.archon/config.yaml', what: 'changed', diff: '@@ -1,2 +1,2 @@\n env:\n-  A: b\n+  A: c\n\\ No newline at end of file\n' },
      { name: '.archon/gone', what: 'deleted', diff: '@@ -1 +0,0 @@\n-bye\n' },
      { name: '.archon/new *', what: 'added', diff: '@@ -0,0 +1 @@\n+hello\n' },
      { name: '.archon/program', what: 'changed', diff: undefined },
      { name: '.archon/scripts/run.sh', what: 'changed', executable: true, diff: '' },
    ]);
  });
});
