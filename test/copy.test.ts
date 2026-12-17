import { expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { Clone } from '../src/worktree/clone.ts';
import { copyCommit } from '../src/worktree/copy.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { commit, newUpstream } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 5\n`;

test('a copy has the files of the commit as a worktree has them, without .git, and nothing from the repo runs', async () => {
  const dir = tempDir();
  const mark = join(dir, 'ran');
  const program = writeProgram(join(dir, 'planted'), `#!/bin/sh\ntouch '${mark}'\ncat\n`);
  const upstream = await newUpstream({ 'README.md': 'example\n', 'src/deep/a.ts': 'a\r\nb\n', 'run.sh': '#!/bin/sh\n', '.gitattributes': '*.ts text eol=lf\n*.md filter=planted\n' });
  chmodSync(join(upstream.dir, 'run.sh'), 0o755);
  symlinkSync('/etc/passwd', join(upstream.dir, 'outside'));
  symlinkSync('src', join(upstream.dir, 'inside'));
  await commit(upstream.dir, {});

  const layout = layoutOf(dir);
  const options = { layout, store: openStore(layout), remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/', protocol: 'file' as const }) };
  const ticket = recordTicket(options.store, { tracker: REPO, key: '12' });
  const worktree = await ensureWorktree(options, ticket, { repo: REPO, title: 'x' });
  const copy = (folder: string) => Clone.use(layout, REPO, options, async clone => {

    await copyCommit(clone, await clone.fetched('main'), folder);
  });
  const folder = join(dir, 'copies', 'one');
  await copy(folder);

  const list = (root: string) =>
    (readdirSync(root, { recursive: true }) as string[]).filter(name => name !== '.git').sort().map(name => {
      const path = join(root, name);
      const stat = lstatSync(path);
      return [name, stat.mode, stat.isSymbolicLink() ? readlinkSync(path) : stat.isFile() ? readFileSync(path, 'utf8') : ''];
    });
  expect(list(folder)).toEqual(list(worktree.folder));
  expect(list(folder).map(([name]) => name)).toEqual(expect.arrayContaining(['outside', 'inside', 'src/deep/a.ts', 'run.sh']));
  expect(existsSync(join(folder, '.git'))).toBe(false);
  expect(readdirSync(join(dir, 'copies'))).toEqual(['one']);
  expect(existsSync(mark)).toBe(false);
  // Control: the same filter runs where git knows it.
  const git = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir });
  await git.text(['-c', `filter.planted.clean=${program}`, 'hash-object', '--path=x.md', join(upstream.dir, 'README.md')]);
  expect(existsSync(mark)).toBe(true);
});

test('files in LFS stay pointers, also when git-lfs is there, and nothing is downloaded', async () => {
  const upstream = await newUpstream({ '.gitattributes': '*.bin filter=lfs -text\n', 'logo.bin': POINTER });
  const layout = layoutOf(tempDir());
  const options = { remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/', protocol: 'file' as const }), gitLfs: '/usr/bin/false' };
  const folder = join(layout.home, 'copy');
  await Clone.use(layout, REPO, options, async clone => {
    await clone.fetch('main');
    await copyCommit(clone, await clone.fetched('main'), folder);
  });
  expect(readFileSync(join(folder, 'logo.bin'), 'utf8')).toBe(POINTER);
});
