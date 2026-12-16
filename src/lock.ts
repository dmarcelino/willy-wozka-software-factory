import { Database } from 'bun:sqlite';

/** Keeps held locks from being garbage collected, which would close the file and drop the lock. */
const held = new Set<Database>();

/**
 * Takes the factory's lock and returns the function that releases it. The operating system holds
 * the lock for this process and drops it when the process ends, however it ends. A crash therefore
 * leaves nothing to clean up, and no process id has to be judged.
 */
export function takeLock(path: string): () => void {
  const db = new Database(path, { create: true });
  try {
    // Long enough to let one of two that ask at the same moment win, instead of refusing both.
    db.run('PRAGMA busy_timeout = 1000');
    db.run('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (String((error as { code?: unknown }).code).startsWith('SQLITE_BUSY')) {
      throw new Error('Another installation or update is running in this factory folder. Nothing was changed.');
    }
    throw error;
  }
  held.add(db);
  return () => {
    held.delete(db);
    db.close();
  };
}
