// Real git repos on this machine, in the place of repos on GitHub.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Git, initRepo, type Lfs } from '../src/git.ts';
import { tempDir } from './helpers.ts';

export const AUTHOR = { name: 'Ana', email: 'ana@acme.example' };

export interface Upstream {
  dir: string;
  url: string;
}

/** A repo with one commit on `main`. */
export async function newUpstream(files: Record<string, string> = { 'README.md': 'example\n' }, lfs?: Lfs): Promise<Upstream> {
  const dir = join(tempDir(), 'upstream');
  await initRepo(dir);
  await commit(dir, files, { lfs });
  return { dir, url: `file://${dir}` };
}

/** Commits files exactly as given. No filter or rule for line endings changes them, and names may differ only in case. */
export async function commitRaw(dir: string, files: Record<string, string>): Promise<void> {
  const git = new Git(join(dir, '.git'), { worktree: dir });
  const file = join(tempDir(), 'file');
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(file, content);
    const id = (await git.text(['hash-object', '-w', '--no-filters', file])).trim();
    await git.text(['update-index', '--add', '--cacheinfo', `100644,${id},${name}`], { exactNames: true });
  }
  await git.text(['commit', '--quiet', '--message', `add ${Object.keys(files).join(', ')}`], { author: AUTHOR });
}

/**
 * Commits files in a repo, and uploads the LFS files when `lfs` is given. Give it for every commit in a
 * repo with LFS files. On `branch` when one is named: an existing one, or a new one from where the repo is.
 */
export async function commit(dir: string, files: Record<string, string>, { branch, lfs }: { branch?: string; lfs?: Lfs | undefined } = {}): Promise<string> {
  const git = new Git(join(dir, '.git'), { worktree: dir, lfs });
  if (branch !== undefined) {
    const exists = (await git.run(['show-ref', '--quiet', '--verify', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0;
    await git.text(['checkout', '--quiet', ...(exists ? [] : ['-b']), branch]);
  }
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  await git.text(['add', '--all', '--force']);
  await git.text(['commit', '--quiet', '--message', `change ${Object.keys(files).join(', ')}`], { author: AUTHOR });
  if (lfs !== undefined) await git.lfs(['push', '--all', lfs.url], { network: true });
  return (await git.text(['rev-parse', 'HEAD'])).trim();
}
