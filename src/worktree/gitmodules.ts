import { visible, visibleName } from '../visible.ts';
import type { Clone } from './clone.ts';
import { checkedRepo } from './names.ts';

// Where a superproject has its submodules: docs/superprojects.md. Read from a commit in the factory's clone and never from a
// file in a worktree, which an agent can change. What is in it is only compared with the repos the developer listed: it adds
// none, and nothing connects to an address in it.

/** A listed submodule and its folder in the superproject. */
export interface Place {
  repo: string;
  path: string;
}

export interface Places {
  /** Those that are listed, in the order of `.gitmodules`. */
  places: Place[];
  /** The folders of the other submodules. They stay empty. */
  empty: string[];
}

/** A listed submodule that cannot be used as `.gitmodules` has it. Nothing was made. The message can quote a path of the repo. */
export class PlaceRefused extends Error {}

/** Names that git, the engine, the factory or GitHub give a meaning of their own, as any part of a path. */
const TAKEN = new Set(['.git', '.wozka', '.archon', '.github']);

/**
 * Finds the folder of each listed repo in a commit of the superproject. Throws a `PlaceRefused` that names the submodule and
 * the reason when one is not there, is there twice, or has a folder that cannot be used.
 */
export async function placesOf(clone: Clone, commit: string, listed: readonly string[]): Promise<Places> {
  const { names } = await clone.files(commit);
  const submodules = [...names].filter(([, kind]) => kind === 'submodule').map(([name]) => name);
  const entries = names.get('.gitmodules') === 'file' ? await entriesOf(clone, commit) : [];
  const places: Place[] = [];
  for (const { path, url } of entries) {
    const found = url === undefined ? undefined : repoOfAddress(url, clone.repo);
    const repo = listed.find(name => name.toLowerCase() === found?.toLowerCase());
    if (repo === undefined) continue;
    const refused = (why: string) => new PlaceRefused(`The submodule ${repo} of ${clone.repo} cannot be used, so nothing was made: ${why}`);
    if (places.some(other => other.repo === repo)) throw refused('.gitmodules names it twice');
    if (path === undefined) throw refused('.gitmodules gives it no path');
    const wrong = wrongPath(path);
    if (wrong !== undefined) throw refused(`its path in .gitmodules is ${visibleName(path)}, ${wrong}`);
    if (!submodules.includes(path)) throw refused(`its path in .gitmodules is ${visibleName(path)}, and there is no submodule in the same commit`);
    if (places.some(other => other.path === path)) throw refused(`its path in .gitmodules is ${visibleName(path)}, which another listed submodule has too`);
    places.push({ repo, path });
  }
  const missing = listed.find(repo => !places.some(place => place.repo === repo));
  if (missing !== undefined) throw new PlaceRefused(`${clone.repo} does not have the submodule ${missing}, which the machine configuration lists for it, so nothing was made. Its .gitmodules on the base branch does not name it.`);
  return { places, empty: submodules.filter(name => !places.some(({ path }) => path === name)) };
}

/** What is wrong with a path that the factory would make a worktree in, or undefined. */
function wrongPath(path: string): string | undefined {
  const parts = path.split('/');
  if (path === '' || parts.some(part => part === '' || part === '.' || part === '..')) return 'which leaves the worktree or is no plain path';
  // As the disk of a Mac sees a name: without a difference of case, and without characters that nobody sees.
  if (parts.some(part => TAKEN.has(part.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase()))) return 'which has a part that means something to git, GitHub or the factory';
  // sbx takes a `:` for the end of a path when it hides the submodule's `.git` file.
  if (/[:\p{Cc}]/u.test(path)) return 'which has a character that the sandbox cannot take in a path';
  return undefined;
}

/** The entries of `.gitmodules`, in its order, as git itself reads them. */
async function entriesOf(clone: Clone, commit: string): Promise<{ path?: string; url?: string }[]> {
  let text: string;
  try {
    // Without --no-includes, git follows an `include` also from a commit, and reads a file of the developer.
    text = await clone.git.text(['config', '--no-includes', '--blob', `${commit}:.gitmodules`, '--list', '-z']);
  } catch (error) {
    throw new PlaceRefused(`The file .gitmodules of ${clone.repo} cannot be read, so nothing was made: ${visible((error as Error).message)}`);
  }
  const entries = new Map<string, { path?: string; url?: string }>();
  for (const line of text.split('\0')) {
    // `<key>\n<value>`. The name between the dots can hold dots itself.
    const [, name, key, value] = /^submodule\.([\s\S]+)\.([a-z][a-z0-9-]*)\n([\s\S]*)$/.exec(line) ?? [];
    if (name === undefined || (key !== 'path' && key !== 'url')) continue;
    const entry = entries.get(name) ?? {};
    entry[key] = value!;
    entries.set(name, entry);
  }
  return [...entries.values()];
}

/**
 * The repo that an address in `.gitmodules` means, as `github.com/<owner>/<name>`, or undefined for any other. Relative ones
 * are relative to the superproject's own address, as git takes them.
 */
export function repoOfAddress(address: string, superproject: string): string | undefined {
  const [, owner, name] = checkedRepo(superproject).split('/') as [string, string, string];
  const absolute = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)(.+)$/i.exec(address)?.[1];
  let parts: string[];
  if (absolute !== undefined) parts = absolute.replace(/\/$/, '').split('/');
  else if (/^\.\.?\//.test(address)) {
    parts = [owner, name];
    for (const part of address.replace(/\/$/, '').split('/')) {
      if (part === '.') continue;
      if (part !== '..') parts.push(part);
      else if (parts.pop() === undefined) return undefined;
    }
  } else return undefined;
  if (parts.length !== 2) return undefined;
  const repo = `github.com/${parts[0]}/${parts[1]!.replace(/\.git$/i, '')}`;
  try {
    return checkedRepo(repo);
  } catch {
    return undefined;
  }
}
