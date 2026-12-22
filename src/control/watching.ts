import { existsSync } from 'node:fs';
import type { Layout } from '../layout.ts';
import { tryLock } from '../lock.ts';

/**
 * Whether `wozka watch` holds the factory's watch lock now. The only way to see that is to try to take it, so those who
 * look do it one at a time: otherwise one would take the other for the watcher. `wozka watch` waits for a look to end.
 */
export function watchRuns({ watchLock, watchLookLock }: Pick<Layout, 'watchLock' | 'watchLookLock'>): boolean {
  if (!existsSync(watchLock)) return false;
  const deadline = performance.now() + 2_000;
  let looking = tryLock(watchLookLock);
  // A look takes less than a millisecond. One that was stopped halfway is not waited for longer than this.
  for (; looking === undefined && performance.now() < deadline; looking = tryLock(watchLookLock)) Bun.sleepSync(1);
  try {
    const unlock = tryLock(watchLock);
    unlock?.();
    return unlock === undefined;
  } finally {
    looking?.();
  }
}

/** When `wozka watch` acts on what was just recorded. `what` is what then begins, such as `the triage starts`. */
export const watchLine = (watching: boolean, what: string): string => (watching ? `wozka watch runs: ${what} at its next pass.` : `wozka watch is not running: ${what} when it runs.`);

/** From when a changed setting counts: `start` is read at the start of `wozka watch` only, `use` each time it is used. */
export type Counts = 'start' | 'use';

export function countsLine(counts: Counts, watching: boolean): string {
  if (counts === 'use') return 'It counts from the next run or the next time it is used. wozka watch does not have to be started again.';
  return watching ? 'It counts from the next start of wozka watch. It runs now, so stop it and start it again.' : 'It counts from the next start of wozka watch.';
}
