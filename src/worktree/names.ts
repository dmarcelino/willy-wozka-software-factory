import { join } from 'node:path';
import type { Layout } from '../layout.ts';
import type { Ref } from '../state/tickets.ts';

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** GitHub has repos like `.github`. A folder called `.git` would be taken for git data. */
const REPO_NAME = /^(?!\.{1,2}$|\.git$)[A-Za-z0-9._][A-Za-z0-9._-]*$/i;
const TITLE_LIMIT = 50;

/** `github.com/<owner>/<name>` as it is. Throws for anything else. */
export function checkedRepo(repo: string): string {
  const [host, owner, name, ...rest] = repo.split('/');
  if (host?.toLowerCase() !== 'github.com' || !PLAIN.test(owner ?? '') || !REPO_NAME.test(name ?? '') || rest.length > 0) {
    throw new Error(`"${repo}" is not a repo like github.com/acme/webshop`);
  }
  return repo;
}

/** The folder of the clone. Lower case, because GitHub and macOS see no difference. */
export function cloneFolder(layout: Pick<Layout, 'repos'>, repo: string): string {
  return join(layout.repos, `${checkedRepo(repo).toLowerCase()}.git`);
}

/** The folder of a ticket's worktree, relative to the folder with all worktrees. */
export function ticketFolder({ tracker, key }: Ref): string {
  // A repo on GitHub, or the name of a server.
  if (tracker.includes('/')) checkedRepo(tracker);
  else if (!PLAIN.test(tracker) || tracker.toLowerCase() === 'github.com') throw new Error(`"${tracker}" is not a tracker like github.com/acme/webshop or acme.atlassian.net`);
  if (!PLAIN.test(key)) throw new Error(`"${key}" is not the key of a ticket like 12 or PLAT-7`);
  return join(tracker, key).toLowerCase();
}

/** What the branches the factory makes for a ticket start with. Another title, or none, can follow. */
export const ticketBranch = (key: string): string => `wozka/${key}`;

/** The branch of a new worktree. Anybody can write a title, so only letters, digits and hyphens are left of it. */
export function newBranch(key: string, title: string): string {
  const words = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  let short = words.slice(0, TITLE_LIMIT);
  // Not in the middle of a word, unless the first word alone is too long.
  if (words.length > TITLE_LIMIT && words[TITLE_LIMIT] !== '-' && short.includes('-')) short = short.slice(0, short.lastIndexOf('-'));
  short = short.replace(/-$/, '');
  return short === '' ? ticketBranch(key) : `${ticketBranch(key)}-${short}`;
}
