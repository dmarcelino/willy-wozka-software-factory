import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Archon } from '../archon.ts';
import { deleteFolder } from '../worktree/worktrees.ts';

// Archon's project folders of a ticket: docs/engine.md, "What Archon keeps". Archon makes one at the first run in a
// folder: `workspaces/_local/<name>/` for a ticket's worktree, with a link `source` to it, and `workspaces/_folder/<name>/`
// for a triage's copy, without one. Every triage copy has the same name, so Archon numbers them. Which project is whose
// is read from Archon's own list, never guessed from a name.

/** A project as `archon project list --json` gives it. */
interface Listed {
  key?: unknown;
  default_cwd?: unknown;
}

/** A key the factory removes: one plain part below `_local` or `_folder`. */
const KEY = /^(?:_local|_folder)\/(?!\.{1,2}$)[^/\0]+$/;

/**
 * The project folders, in Archon's home, of the projects whose folder is one of `folders`. Each lies directly in
 * `workspaces/_local/` or `workspaces/_folder/`; a key of another form is left out.
 */
export function projectFoldersOf(home: string, listed: Record<string, unknown>, folders: readonly string[]): string[] {
  const wanted = new Set(folders.flatMap(folder => [folder, real(folder)]).filter((folder): folder is string => folder !== undefined));
  const projects = Array.isArray(listed.projects) ? (listed.projects as Listed[]) : [];
  return projects
    .filter(({ key, default_cwd: cwd }) => typeof key === 'string' && KEY.test(key) && typeof cwd === 'string' && (wanted.has(cwd) || wanted.has(real(cwd) ?? '')))
    .map(({ key }) => join(home, 'workspaces', key as string));
}

/**
 * Removes Archon's project folders of `folders`, without following a link: a link in a project folder's place is
 * removed as a link, and a link in the place of `workspaces/` or of its `_local/` or `_folder/` removes nothing. Returns
 * the folders removed. Archon keeps its rows of the projects: a later run in the same folder makes the folder again.
 */
export async function removeProjects(archon: Archon, home: string, folders: readonly string[]): Promise<string[]> {
  if (folders.length === 0) return [];
  const found = projectFoldersOf(home, await archon.json(['project', 'list']), folders);
  const removed: string[] = [];
  for (const folder of found) {
    // Each folder on the way is a real one: a link there would lead out of Archon's home.
    const parts = [join(home, 'workspaces'), join(folder, '..')];
    if (parts.some(part => lstatSync(part, { throwIfNoEntry: false })?.isDirectory() !== true)) continue;
    if (lstatSync(folder, { throwIfNoEntry: false }) === undefined) continue;
    await deleteFolder(folder);
    removed.push(folder);
  }
  return removed;
}

function real(folder: string): string | undefined {
  try {
    return realpathSync(folder);
  } catch {
    return undefined;
  }
}
