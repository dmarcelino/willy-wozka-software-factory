import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Layout } from '../layout.ts';
import { waitForLock } from '../lock.ts';
import type { ConfigChange } from './config-change.ts';
import type { Source } from './source.ts';

// The log of changes of `config.yaml`, for the developer: docs/configuration.md. A JSON object on each line. It is no
// evidence against a program that runs as the developer, which can change it as well.

/** A change that the factory made, or that it found. */
export type LogEntry =
  | { at: string; source: Source; request?: string | undefined; change: ConfigChange; before: string | null; after: string }
  /** Changed by something else since the last entry. `after` is null when the file is gone. */
  | { at: string; source: 'outside'; since: string; changedAt: string | null; before: string | null; after: string | null }
  /** The file as it was when the factory first looked. */
  | { at: string; source: 'first seen'; changedAt: string; after: string };

type Place = Pick<Layout, 'config' | 'configLog'>;

export const sha256 = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');

/** The entries, oldest first. A line that cannot be read is left out: the process that wrote it was killed. */
export function changesIn({ configLog }: Pick<Place, 'configLog'>): LogEntry[] {
  if (!existsSync(configLog)) return [];
  return readFileSync(configLog, 'utf8').split('\n').flatMap(line => {
    try {
      const entry = JSON.parse(line) as LogEntry | null;
      return typeof entry === 'object' && entry !== null && typeof entry.at === 'string' && 'after' in entry ? [entry] : [];
    } catch {
      return [];
    }
  });
}

export function appendChange(place: Place, change: { source: Source; request?: string | undefined; change: ConfigChange; before: string | null; after: string }): void {
  append(place, { at: new Date().toISOString(), ...change });
}

/**
 * Adds an entry when the file is not as the last entry left it. The caller holds the lock of the file. Returns whether
 * something else changed it.
 */
export function noteOutsideChange(place: Place): boolean {
  const last = changesIn(place).at(-1);
  const there = existsSync(place.config);
  const after = there ? sha256(readFileSync(place.config)) : null;
  if (after === (last?.after ?? null)) return false;
  const [at, changedAt] = [new Date().toISOString(), there ? statSync(place.config).mtime.toISOString() : null];
  if (last === undefined) append(place, { at, source: 'first seen', changedAt: changedAt!, after: after! });
  else append(place, { at, source: 'outside', since: last.at, changedAt, before: last.after, after });
  return last !== undefined;
}

/** The look at the start of `wozka watch`, which holds no lock of the file yet. */
export async function lookForOutsideChange(layout: Place & Pick<Layout, 'configLock'>, signal?: AbortSignal): Promise<void> {
  const unlock = await waitForLock(layout.configLock, 'the machine configuration', 5_000, signal);
  try {
    noteOutsideChange(layout);
  } finally {
    unlock();
  }
}

function append({ configLog }: Pick<Place, 'configLog'>, entry: LogEntry): void {
  const { O_RDWR, O_APPEND, O_CREAT, O_NOFOLLOW } = constants;
  const file = openSync(configLog, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW, 0o600);
  try {
    const { size } = fstatSync(file);
    const last = Buffer.alloc(1);
    // An entry that was cut off by a kill keeps its line for itself.
    const cut = size > 0 && readSync(file, last, 0, 1, size - 1) === 1 && last.toString() !== '\n';
    writeFileSync(file, `${cut ? '\n' : ''}${JSON.stringify(entry)}\n`);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}
