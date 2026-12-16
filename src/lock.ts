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
    // No waiting: a second update has to be refused, not run after the first. IMMEDIATE, because of
    // several that ask for EXCLUSIVE at the same moment, all can be refused.
    db.run('PRAGMA busy_timeout = 0');
    db.run('BEGIN IMMEDIATE');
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
