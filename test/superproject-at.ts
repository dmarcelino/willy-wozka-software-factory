// A superproject with two submodules, as real git repos on this machine, and a factory folder with two tickets of it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exec } from '../src/exec.ts';
import { Git } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { openStore } from '../src/state/store.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { recordTicket, type Ref } from '../src/state/tickets.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { cloneFolder } from '../src/worktree/names.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { ensureWorktree, type Submodule, type Wanted, type WorktreeOptions } from '../src/worktree/worktrees.ts';
import { AUTHOR, commit, newUpstream, type Upstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';

export const PLATFORM = 'github.com/acme/platform';
export const API = 'github.com/acme/platform-api';
export const APP = 'github.com/acme/platform-app';
/** A submodule that nobody listed. */
export const SECRETS = 'github.com/acme/secrets';
export const TICKET: Ref = { tracker: PLATFORM, key: '12' };
export const OTHER: Ref = { tracker: PLATFORM, key: '13' };
export const TITLE = 'Export orders';
export const BRANCH = 'wozka/12-export-orders';
export const SUBMODULES: readonly Submodule[] = [{ repo: API, readOnly: false }, { repo: APP, readOnly: false }];
/** Where the superproject has each submodule. */
export const PLACES: Readonly<Record<string, string>> = { [API]: 'libs/api', [APP]: 'services/app', [SECRETS]: 'libs/secrets' };

export type Upstreams = Record<string, Upstream>;

/** Git in a repo on the server. */
export const serverGit = (dir: string, args: string[]) => new Git(join(dir, '.git')).text(args);
export const headOf = async (dir: string, ref = 'HEAD') => (await serverGit(dir, ['rev-parse', ref])).trim();

/** Commits submodules and `.gitmodules` on the superproject's branch `main`. `places` replaces what was there. */
export async function commitSubmodules(platform: Upstream, places: Readonly<Record<string, { path: string; commit: string }>>): Promise<string> {
  const git = new Git(join(platform.dir, '.git'), { worktree: platform.dir });
  const now = (await git.text(['ls-files', '--stage', '-z'])).split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1));
  if (now.length > 0) await git.text(['update-index', '--force-remove', '--', ...now]);
  const text = Object.entries(places).map(([repo, { path }]) => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ../${repo.split('/')[2]}.git\n`).join('');
  writeFileSync(join(platform.dir, '.gitmodules'), text);
  await git.text(['add', '--all']);
  for (const { path, commit: at } of Object.values(places)) {
    mkdirSync(join(platform.dir, path), { recursive: true });
    await git.text(['update-index', '--add', '--cacheinfo', `160000,${at},${path}`]);
  }
  await git.text(['commit', '--quiet', '-m', 'submodules'], { author: AUTHOR });
  return await headOf(platform.dir);
}

/**
 * The repos on their server. The superproject pins the first commit of each submodule, and each has one more by now, so
 * that the latest commit differs from the pinned one.
 */
export async function newSuperproject(files: Readonly<Record<string, Record<string, string>>> = {}): Promise<Upstreams> {
  const [platform, api, app, secrets] = await Promise.all([
    newUpstream({ 'README.md': 'platform\n', 'build.sh': 'one\ntwo\nthree\n', ...files[PLATFORM] }),
    newUpstream({ 'orders.ts': 'one\ntwo\nthree\n', 'src/api.ts': 'old\n', ...files[API] }),
    newUpstream({ 'app.ts': 'one\ntwo\nthree\n', ...files[APP] }),
    newUpstream({ 'secret.txt': 'secret\n' }),
  ]);
  const pinned: Record<string, string> = { [API]: await headOf(api.dir), [APP]: await headOf(app.dir), [SECRETS]: await headOf(secrets.dir) };
  await commitSubmodules(platform, Object.fromEntries(Object.entries(PLACES).map(([repo, path]) => [repo, { path, commit: pinned[repo]! }])));
  await commit(api.dir, { 'src/api.ts': 'latest\n' });
  await commit(app.dir, { 'latest.txt': 'latest\n' });
  return { [PLATFORM]: platform, [API]: api, [APP]: app, [SECRETS]: secrets };
}

/** The address of each repo, for the options of the factory's calls. Another one has none, so a call for it fails. */
export const remoteOf = (upstreams: Upstreams) => (repo: string) => {
  const found = Object.entries(upstreams).find(([name]) => name.toLowerCase() === repo.toLowerCase());
  if (found === undefined) throw new Error(`Nothing may connect to ${repo}`);
  return { url: found[1].url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const };
};

export async function superprojectFactory(files?: Parameters<typeof newSuperproject>[0], home = join(tempDir(), 'factory')) {
  const upstreams = await newSuperproject(files);
  const layout = layoutOf(home);
  mkdirSync(layout.home);
  const store = openStore(layout);
  for (const ticket of [TICKET, OTHER]) recordTicket(store, ticket);
  const options: WorktreeOptions = { layout, store, remote: remoteOf(upstreams) };
  const folder = (path = '', ticket: Ref = TICKET) => join(layout.worktrees, ticket.tracker, ticket.key, path);
  const repoAt = (path: string) => Object.entries(PLACES).find(([, place]) => place === path)?.[0] ?? PLATFORM;
  return {
    upstreams, layout, store, options, folder,
    clone: (repo: string) => new Git(cloneFolder(layout, repo)),
    /** Git on one of the worktrees, the way the factory calls it. */
    git: (path = '', ticket: Ref = TICKET) => new Git(Clone.reader(layout, repoAt(path)).worktreeData(folder(path, ticket))!, { worktree: folder(path, ticket) }),
    /** Writes files as an agent would, by their names in the ticket's folder. */
    write: (names: Record<string, string>, ticket: Ref = TICKET) => {
      for (const [name, content] of Object.entries(names)) {
        mkdirSync(dirname(join(folder('', ticket), name)), { recursive: true });
        writeFileSync(join(folder('', ticket), name), content);
      }
    },
    /** A commit on the server. */
    publish: (repo: string, names: Record<string, string>) => commit(upstreams[repo]!.dir, names),
    /** A worktree call in a process of its own, killed when it comes to a step for the `count`th time. */
    drive: (call: string, killAt = '-', { count = 1, ...more }: { count?: number } & Record<string, unknown> = {}) => {
      const urls = Object.fromEntries(Object.entries(upstreams).map(([repo, { url }]) => [repo, url]));
      const json = JSON.stringify({ home: layout.home, urls, lfsUrl: 'http://127.0.0.1:9/lfs', ticket: TICKET, wanted: { repo: PLATFORM, title: TITLE, submodules: SUBMODULES }, count, ...more });
      return exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'worktree-driver.ts'), call, killAt, json], { cwd: '/', env: {}, timeoutMs: 30_000 });
    },
  };
}
export type SuperprojectFactory = Awaited<ReturnType<typeof superprojectFactory>>;

export const WANTED: Wanted = { repo: PLATFORM, title: TITLE, submodules: SUBMODULES };
export const REPOS = [PLATFORM, API, APP];
export const PATHS = ['', 'libs/api', 'services/app'];

export const ensure = (at: SuperprojectFactory, ticket = TICKET, wanted = WANTED) => ensureWorktree(at.options, ticket, wanted);
export const read = (at: SuperprojectFactory, name: string, ticket = TICKET) => readFileSync(join(at.folder('', ticket), name), 'utf8');
export const states = (at: SuperprojectFactory, ticket = TICKET) => worktreesOf(at.store, ticket).map(({ path, state }) => [path, state]);
/** Every worktree and every branch of tickets that the clones know. */
export async function leftInClones(at: SuperprojectFactory): Promise<string[]> {
  const found: string[] = [];
  for (const repo of REPOS) {
    const git = at.clone(repo);
    if (!existsSync(git.dir)) continue;
    found.push(...(await git.text(['worktree', 'list', '--porcelain'])).split('\n').filter(line => line.startsWith('worktree ') && line.includes('/worktrees/')));
    found.push(...(await git.text(['for-each-ref', '--format=%(refname)', 'refs/heads/wozka'])).split('\n').filter(line => line !== ''));
  }
  return found;
}
export const work = (at: SuperprojectFactory, ticket = TICKET) => commitWorktree({ layout: at.layout, store: at.store, remote: at.options.remote }, ticket, { message: Outgoing.message('work'), author: AUTHOR, secrets: [] });
