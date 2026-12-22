import { randomUUID } from 'node:crypto';
import { chmodSync, constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteFolder } from '../worktree/worktrees.ts';

/** What the `.git` file of a worktree holds. `data` is where the clone keeps its data on that worktree. */
export const gitFileFor = (data: string): string => `gitdir: ${realpathSync(data)}\n`;

/**
 * Makes sure that `.git` in the folder is a file with exactly this text, and returns whether it was. Looks at
 * nothing it leads to, and changes nothing outside the folder and `tmp`. Nothing may run in the sandbox meanwhile.
 */
export async function restoreGitFile(folder: string, text: string, tmp: string): Promise<'same' | 'restored'> {
  const path = join(folder, '.git');
  if (isFileWith(path, text)) return 'same';
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  const [old, next] = [join(tmp, `git-${randomUUID()}`), join(tmp, `git-${randomUUID()}`)];
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat !== undefined) {
    // A folder that nobody may write to cannot be moved to another one.
    if (stat.isDirectory()) chmodSync(path, 0o700);
    renameSync(path, old);
  }
  // Written elsewhere first: at every moment the whole file is there, or none.
  writeFileSync(next, text, { flag: 'wx', mode: 0o644 });
  renameSync(next, path);
  await deleteFolder(old);
  return 'restored';
}

/**
 * Whether `.git` in the folder is a file with exactly this text, as `restoreGitFile` judges it, without restoring it.
 * Looks at nothing it leads to, and changes nothing.
 */
export function hasGitFile(folder: string, text: string): boolean {
  return isFileWith(join(folder, '.git'), text);
}

function isFileWith(path: string, text: string): boolean {
  let file: number;
  try {
    // Not through a link, and without waiting for the other end of a pipe.
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return false;
  }
  try {
    const stat = fstatSync(file);
    // A second name for the same file would let it be changed from elsewhere.
    return stat.isFile() && stat.nlink === 1 && stat.size === Buffer.byteLength(text) && readFileSync(file, 'utf8') === text;
  } finally {
    closeSync(file);
  }
}
