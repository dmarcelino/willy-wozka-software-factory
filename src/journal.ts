import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { isCheckSandboxName } from './check-sandbox.ts';
import { isVersion } from './version-number.ts';

/**
 * How far an installation or update got. Written before the step it names, so after a crash the
 * step may or may not have happened. A newer or an older factory may have to read it: keep the
 * meaning of existing fields and steps.
 *
 * - preparing: nothing that is in use has changed, apart from the hold on new runs
 * - switching: `current` names the old or the new release
 * - returning: the old data and the old release are being put back
 * - finishing: the new release works, only cleaning up is left
 */
export interface Journal {
  step: 'preparing' | 'switching' | 'returning' | 'finishing';
  /** The version before, or null for a first installation. */
  from: string | null;
  to: string;
  /** The copy of Archon's data, once it was made. */
  backup?: string;
  /** The sandbox of the smoke test, from before it is made until the test has ended by itself. */
  sandbox?: string;
}

const STEPS = ['preparing', 'switching', 'returning', 'finishing'];

export function readJournal(path: string): Journal | undefined {
  if (!existsSync(path)) return undefined;
  let value: Partial<Journal> | null;
  try {
    value = JSON.parse(readFileSync(path, 'utf8')) as Partial<Journal> | null;
  } catch {
    value = null;
  }
  const versionOk = (v: unknown) => typeof v === 'string' && isVersion(v);
  if (
    !value ||
    !STEPS.includes(String(value.step)) ||
    !(value.from === null || versionOk(value.from)) ||
    !versionOk(value.to) ||
    !(value.backup === undefined || typeof value.backup === 'string') ||
    !(value.sandbox === undefined || isCheckSandboxName(value.sandbox))
  ) {
    throw new Error(`${path} cannot be read. Nothing was changed.`);
  }
  return value as Journal;
}

/** Replaces the journal in one step and waits until it is on disk. */
export function writeJournal(path: string, journal: Journal): void {
  const next = `${path}.next`;
  const file = openSync(next, 'w', 0o600);
  try {
    writeSync(file, `${JSON.stringify(journal, null, 2)}\n`);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(next, path);
}

export function clearJournal(path: string): void {
  rmSync(path, { force: true });
}
