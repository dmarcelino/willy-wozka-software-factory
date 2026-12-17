import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Clone } from './clone.ts';

/**
 * Writes the files of a commit into the new folder `folder`, without a `.git` file. Files in Git LFS stay
 * pointers. Nothing from the repo runs: the clone has no hooks, and git knows no filter that a repo names.
 */
export async function copyCommit(clone: Clone, commit: string, folder: string): Promise<void> {
  mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
  mkdirSync(folder);
  await clone.assertNamesFit(commit);
  const git = clone.withoutLfs(folder);
  const index = `${folder}.index`;
  try {
    await git.text(['read-tree', commit], { index });
    await git.text(['checkout-index', '--all', '--quiet'], { index });
  } finally {
    rmSync(index, { force: true });
  }
}
