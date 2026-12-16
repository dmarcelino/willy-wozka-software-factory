import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const DATABASE = 'archon.db';

/**
 * Puts a copy made by `archon home backup` back into an Archon data folder. Archon has no command
 * for this. Can be repeated after an interruption. Anything the copy does not hold, such as the
 * artifacts of runs, stays as it is.
 */
export function restoreBackup(backup: string, archonHome: string): void {
  const { database, names } = readBackupManifest(backup);
  for (const name of names) putBack(join(backup, 'files', name), archonHome, name);
  // SQLite would apply a log of the newer database to the restored one, so the logs go first.
  for (const suffix of ['-wal', '-shm', '-journal']) rmSync(join(archonHome, DATABASE + suffix), { force: true });
  putBack(join(backup, database), archonHome, DATABASE);
}

function putBack(from: string, folder: string, name: string): void {
  const target = join(folder, name);
  const next = join(folder, `.${name}.restoring`);
  mkdirSync(folder, { recursive: true });
  rmSync(next, { recursive: true, force: true });
  cpSync(from, next, { recursive: true, preserveTimestamps: true });
  // A rename replaces a file in one step, but not a folder that has content.
  if (statSync(target, { throwIfNoEntry: false })?.isDirectory()) rmSync(target, { recursive: true });
  renameSync(next, target);
}

function readBackupManifest(backup: string): { database: string; names: string[] } {
  const path = join(backup, 'manifest.json');
  const unreadable = () => new Error(`${path} is not a backup description this factory can read`);
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as {
    database?: { file?: unknown } | null;
    files?: { name?: unknown; stored?: unknown; originalPath?: unknown }[];
  };
  const database = manifest.database?.file;
  if (!isPlainName(database) || !Array.isArray(manifest.files)) throw unreadable();
  const names = manifest.files
    // A file Archon was pointed to outside its data folder. The factory's environment names none.
    .filter(({ originalPath }) => originalPath === undefined)
    .map(({ name, stored }) => {
      if (!isPlainName(name) || stored !== name) throw unreadable();
      return name;
    });
  return { database, names };
}

function isPlainName(value: unknown): value is string {
  return typeof value === 'string' && !['', '.', '..'].includes(value) && !/[/\\]/.test(value);
}
