import { closeSync, constants, fstatSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { visibleName } from '../visible.ts';

/** Where agents write the texts for the steps of the factory. Never part of a commit. */
export const OUT = '.wozka/out';
const LIMIT = 10_000_000;

export interface AgentFile {
  text: string;
  /** Call it once the text was used, so that no later step takes it for a new one. */
  remove(): void;
}

/**
 * Reads a text that an agent wrote for a step of the factory. `name` is from the root of the worktree, as the workflow
 * gives it. Follows no link, because that could lead to a file of the developer. Nothing may run in the sandbox meanwhile.
 */
export function readAgentFile(folder: string, name: string): AgentFile {
  const path = pathOf(folder, name);
  // A named pipe would wait for somebody who writes into it.
  const file = open(path, constants.O_NONBLOCK, name);
  try {
    const found = fstatSync(file);
    if (!found.isFile()) throw refused(name, 'is not a plain file');
    // The second name can be that of any file of the developer on this disk.
    if (found.nlink !== 1) throw refused(name, 'has a second name elsewhere');
    if (found.size > LIMIT) throw refused(name, `is larger than ${LIMIT / 1_000_000} MB`);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
    } catch {
      throw refused(name, 'is not a text in UTF-8');
    }
    return { text, remove: () => unlinkSync(path) };
  } finally {
    closeSync(file);
  }
}

/** Removes a text that is not needed any more. Does nothing when it is not there. */
export function removeAgentFile(folder: string, name: string): void {
  try {
    unlinkSync(pathOf(folder, name));
  } catch (error) {
    if (!(error instanceof MissingFile) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export class MissingFile extends Error {}

/** Throws unless each folder on the way is a folder. */
function pathOf(folder: string, name: string): string {
  const own = name.startsWith(`${OUT}/`) ? name.slice(OUT.length + 1) : '';
  if (own === '' || own === '.' || own === '..' || /[/\0]/.test(own)) throw new Error(`"${visibleName(name)}" is not a file directly in ${OUT}/, so it was not read`);
  for (const part of ['.wozka', OUT]) closeSync(open(join(folder, part), constants.O_DIRECTORY, name));
  return join(folder, name);
}

function open(path: string, flags: number, name: string): number {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') throw new MissingFile(`${visibleName(name)} is not there. The agent should have written it. Nothing was done.`);
    throw refused(name, code === 'ELOOP' || code === 'ENOTDIR' ? 'is a link, or behind one' : `cannot be opened (${code})`);
  }
}

const refused = (name: string, why: string): Error => new Error(`${visibleName(name)} ${why}, so it was not read. Nothing was done.`);
