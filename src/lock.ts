import { Database } from 'bun:sqlite';

/** Keeps held locks from being garbage collected, which would close the file and drop the lock. */
const held = new Set<Database>();

/**
 * Takes the lock in the file `path` and returns the function that releases it, or undefined when it is
 * taken. The operating system holds the lock for this process and drops it when the process ends,
 * however it ends. A crash therefore leaves nothing to clean up, and no process id has to be judged.
 */
export function tryLock(path: string): (() => void) | undefined {
  const db = new Database(path, { create: true });
  try {
    // SQLite must not wait: that stops the whole process, also the part of it that may hold the lock.
    // IMMEDIATE, because of several that ask for EXCLUSIVE at the same moment, all can be refused.
    db.run('PRAGMA busy_timeout = 0');
    db.run('BEGIN IMMEDIATE');
  } catch (error) {
    db.close();
    if (String((error as { code?: unknown }).code).startsWith('SQLITE_BUSY')) return undefined;
    throw error;
  }
  held.add(db);
  return () => {
    held.delete(db);
    db.close();
  };
}

/** Takes the factory's lock. Does not wait: a second update has to be refused, not run after the first. */
export function takeLock(path: string): () => void {
  const unlock = tryLock(path);
  if (unlock === undefined) throw new Error('Another installation or update is running in this factory folder. Nothing was changed.');
  return unlock;
}

/** Somebody else has a lock for longer than one wanted to wait. */
export class BusyError extends Error {}

/** Takes a lock and waits for it when it is taken. `what` is what it protects, for the message. */
export async function waitForLock(path: string, what: string, limitMs: number, signal?: AbortSignal): Promise<() => void> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const unlock = tryLock(path);
    if (unlock !== undefined) return unlock;
    if (signal?.aborted) throw new Error(`Waiting for ${what} was stopped. Nothing was changed.`);
    if (performance.now() >= deadline) throw new BusyError(`The factory is still busy with ${what}. Nothing was changed. Try again later.`);
    await Bun.sleep(100);
  }
}
