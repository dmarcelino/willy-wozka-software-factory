import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, type Stats, writeSync } from 'node:fs';
import { join } from 'node:path';
import { assertUsable, quoted } from './store.ts';

// Credentials in private files, on Linux when there is no keyring to reach. One file each, so that two commands at the
// same time cannot lose each other's change. They are not encrypted: a key would have to lie next to them.

/** More than any credential, and little enough to read at once. */
const MAX_BYTES = 65_536;
/** Of the name of a file, in the form it has there. With what a new file has in front, it stays below what a disk takes. */
const MAX_NAME = 200;
export const FILE_MODE = 0o600;
export const FOLDER_MODE = 0o700;

/** What could not be deleted, and why. */
export interface Left {
  path: string;
  why: string;
}

export class CredentialFiles {
  constructor(private readonly root: string) {}

  /** The value, or undefined when there is no file. Throws when somebody else could read or change it, or a link is in its place. */
  read(service: string, account: string, what: string): string | undefined {
    const { folder, path } = this.placeOf(service, account, what);
    if (!this.isSafe(folder)) return undefined;
    let file: number;
    try {
      // Not waiting: a pipe that nobody writes to would hold the step.
      file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT') return undefined;
      if (code === 'ELOOP') throw refusedLink(path);
      throw new Error(`The ${what} could not be read: ${path} cannot be opened (${code})`);
    }
    try {
      const found = fstatSync(file);
      assertPrivate(path, found, 'file');
      if (found.size > MAX_BYTES) throw new Error(`${path} is larger than ${MAX_BYTES / 1024} KB, so the ${what} was not read from it`);
      const bytes = Buffer.alloc(MAX_BYTES);
      const value = bytes.subarray(0, readSync(file, bytes, 0, MAX_BYTES, 0)).toString();
      assertUsable(value, `The ${what} in ${path}`);
      return value;
    } finally {
      closeSync(file);
    }
  }

  /** Puts a value in the place of another, in one step. Returns the path of the file. */
  write(service: string, account: string, value: string, what: string): string {
    const { folder, name, path } = this.placeOf(service, account, what);
    const bytes = Buffer.from(value);
    if (bytes.length > MAX_BYTES) throw new Error(`The ${what} is longer than ${MAX_BYTES / 1024} KB, so it was not stored`);
    for (const dir of [this.root, folder]) {
      if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined) continue;
      mkdirSync(dir, { recursive: true, mode: FOLDER_MODE });
      // Whatever the umask took away.
      chmodSync(dir, FOLDER_MODE);
    }
    this.isSafe(folder);
    const before = lstatSync(path, { throwIfNoEntry: false });
    if (before !== undefined) assertPrivate(path, before, 'file');
    this.removeUnfinished(folder, name, false);
    const next = join(folder, `${unfinished(process.pid)}${name}`);
    // Never one that is there: with `wx` a link in its place is not followed either.
    const file = openSync(next, 'wx', FILE_MODE);
    try {
      chmodSync(next, FILE_MODE);
      for (let at = 0; at < bytes.length; ) at += writeSync(file, bytes, at);
      fsyncSync(file);
      renameSync(next, path);
    } catch (error) {
      rmSync(next, { force: true });
      throw error;
    } finally {
      closeSync(file);
    }
    return path;
  }

  /** Whether there is something in the place of its file, whatever it is. */
  has(service: string, account: string): boolean {
    return lstatSync(this.placeOf(service, account, 'credential').path, { throwIfNoEntry: false }) !== undefined;
  }

  /** Deletes the file, and what an ended writer left of it. Returns what could not be deleted. */
  remove(service: string, account: string): Left | undefined {
    const { folder, name, path } = this.placeOf(service, account, 'credential');
    try {
      // Through a link in the place of a folder it would delete elsewhere. Rights that are too wide do not matter here.
      for (const dir of [this.root, folder]) {
        const found = lstatSync(dir, { throwIfNoEntry: false });
        if (found === undefined) return undefined;
        if (!found.isDirectory()) throw refusedLink(dir);
      }
      rmSync(path, { force: true });
      this.removeUnfinished(folder, name, true);
      return undefined;
    } catch (error) {
      return { path, why: (error as NodeJS.ErrnoException).code ?? (error as Error).message };
    }
  }

  private placeOf(service: string, account: string, what: string): { folder: string; name: string; path: string } {
    const name = encodeURIComponent(account);
    if (!/^[a-z0-9-]+$/.test(service) || name === '' || name === '.' || name === '..' || name.length > MAX_NAME) throw new Error(`The ${what} has a name that is not stored`);
    const folder = join(this.root, service);
    return { folder, name, path: join(folder, name) };
  }

  /** Whether the folder is there. Throws when it or the one above is not a folder for this user only. */
  private isSafe(folder: string): boolean {
    for (const dir of [this.root, folder]) {
      const found = lstatSync(dir, { throwIfNoEntry: false });
      if (found === undefined) return false;
      assertPrivate(dir, found, 'folder');
    }
    return true;
  }

  /** Deletes what writers of this file left when they were ended, and with `all` also what one is writing now. */
  private removeUnfinished(folder: string, name: string, all: boolean): void {
    for (const entry of readdirSync(folder)) {
      const pid = /^\.next-(\d+)-/.exec(entry)?.[1];
      if (pid !== undefined && entry === `${unfinished(Number(pid))}${name}` && (all || !isRunning(Number(pid)))) rmSync(join(folder, entry), { force: true });
    }
  }
}

/** What a file has in front of its name while it is written. No name of a credential begins with a dot. */
const unfinished = (pid: number): string => `.next-${pid}-`;

function isRunning(pid: number): boolean {
  if (pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const refusedLink = (path: string): Error => new Error(`${path} is a link or something else that the factory did not make, so nothing was read or written there. Remove it, and store the credential again`);

/** Throws unless only this user can read and write it. Never repaired by itself: the developer should know that others could read it. */
function assertPrivate(path: string, found: Stats, kind: 'file' | 'folder'): void {
  if (!(kind === 'file' ? found.isFile() : found.isDirectory())) throw refusedLink(path);
  if (found.uid !== process.getuid!()) throw new Error(`${path} belongs to another account, so it was not used. Remove it, store the credential again, and replace the value where it came from`);
  if ((found.mode & 0o077) === 0) return;
  const [mode, whose] = kind === 'file' ? [FILE_MODE, 'the credential in it'] : [FOLDER_MODE, 'each credential in it'];
  throw new Error(
    `${path} can be read or changed by other accounts, so it was not used. Fix that with: chmod ${mode.toString(8)} ${quoted(path)}\n` +
      `Others could read ${whose} until now, so replace it: make a new one where it came from, and store that.`
  );
}
