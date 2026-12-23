import { existsSync, mkdirSync, rmdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Clone } from './clone.ts';

/**
 * Writes the files of a commit into the new folder `folder`, without a `.git` file. Files in Git LFS stay
 * pointers. Nothing from the repo runs: the clone has no hooks, and git knows no filter that a repo names. An empty
 * folder may be there: git makes one for each submodule. `index` is where git keeps a file meanwhile.
 */
export async function copyCommit(clone: Clone, commit: string, folder: string, index = `${folder}.index`): Promise<void> {
  mkdirSync(dirname(folder), { recursive: true, mode: 0o700 });
  // Refuses a link and a folder that holds something.
  if (existsSync(folder)) rmdirSync(folder);
  mkdirSync(folder);
  await clone.assertNamesFit(commit);
  const git = clone.withoutLfs(folder);
  try {
    await git.text(['read-tree', commit], { index });
    await git.text(['checkout-index', '--all', '--quiet'], { index });
  } finally {
    rmSync(index, { force: true });
  }
}
