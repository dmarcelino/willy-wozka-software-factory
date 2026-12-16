import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { exec } from './exec.ts';
import { isVersion } from './version-number.ts';

/** The PATH of every program the factory starts for itself. */
export const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** Where everything is in the factory's folder. */
export interface Layout {
  home: string;
  bin: string;
  current: string;
  releases: string;
  archonHome: string;
  backups: string;
  launch: string;
  tmp: string;
  lock: string;
  journal: string;
  /** What the factory remembers: docs/state.md. */
  state: string;
}

export function layoutOf(home: string): Layout {
  return {
    home,
    bin: join(home, 'bin'),
    current: join(home, 'current'),
    releases: join(home, 'releases'),
    archonHome: join(home, 'archon-home'),
    backups: join(home, 'backups'),
    launch: join(home, 'launch'),
    tmp: join(home, 'tmp'),
    lock: join(home, 'lock'),
    journal: join(home, 'update.json'),
    state: join(home, 'state.db'),
  };
}

/**
 * The factory's folder: the one WOZKA_HOME names, else the one the running program is installed
 * in, else ~/.wozka.
 */
export function resolveHome(env: Record<string, string | undefined>, program = process.execPath): string {
  const named = env.WOZKA_HOME;
  if (named !== undefined && named !== '') {
    if (!isAbsolute(named)) throw new Error(`WOZKA_HOME must be an absolute path, not "${named}"`);
    return named;
  }
  const release = dirname(existsSync(program) ? realpathSync(program) : program);
  const home = dirname(dirname(release));
  if (basename(program) === 'wozka' && isVersion(basename(release)) && basename(dirname(release)) === 'releases' && existsSync(join(home, 'current'))) {
    return home;
  }
  if (!env.HOME || !isAbsolute(env.HOME)) throw new Error('HOME is not set, so the factory folder is unknown. Set WOZKA_HOME.');
  return join(env.HOME, '.wozka');
}

/** Creates the factory's folder, readable by the user only. Comes before taking the lock in it. */
export function claimHome(layout: Layout): void {
  if (existsSync(layout.home)) {
    // WOZKA_HOME may name a folder that holds something else. Never take that over.
    const entries = readdirSync(layout.home).filter(name => name !== '.DS_Store');
    if (entries.length > 0 && !existsSync(layout.releases)) {
      throw new Error(`${layout.home} is not empty and is not a factory folder. Nothing was changed.`);
    }
  }
  mkdirSync(layout.releases, { recursive: true, mode: 0o700 });
  chmodSync(layout.home, 0o700);
}

/** Creates what is missing in the factory's folder. Expects the lock to be held. */
export async function prepareHome(layout: Layout): Promise<void> {
  for (const dir of [layout.bin, layout.archonHome, layout.backups, layout.launch, layout.tmp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  replaceLink(join(layout.bin, 'wozka'), '../current/wozka');
  replaceLink(join(layout.archonHome, 'plugins'), '../current/archon/plugins');
  if (!existsSync(join(layout.launch, '.git'))) await initRepo(layout.launch);
}

/** An empty git repo without hooks or templates. */
export async function initRepo(dir: string): Promise<void> {
  await git(dir, ['init', '--quiet', '--template=', '--initial-branch=main']);
}

/** Runs git without the user's or the system's git settings. */
export async function git(dir: string, args: readonly string[]): Promise<void> {
  const result = await exec('/usr/bin/git', args, {
    cwd: dir,
    env: { PATH: SYSTEM_PATH, HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    timeoutMs: 30_000,
  });
  if (result.code !== 0) throw new Error(`git ${args[0]} failed in ${dir}: ${result.stderr.trim()}`);
}

/** Points `path` at `target` in one step: at every moment the old or the new link is there. */
export function replaceLink(path: string, target: string): void {
  if (linkTarget(path) === target) return;
  const next = `${path}.next`;
  rmSync(next, { force: true });
  symlinkSync(target, next);
  renameSync(next, path);
}

function linkTarget(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  if (!stat.isSymbolicLink()) throw new Error(`${path} should be a link. Nothing was changed.`);
  return readlinkSync(path);
}

export function releaseDir(layout: Layout, version: string): string {
  if (!isVersion(version)) throw new Error(`"${version}" is not a version like 1.2.3`);
  return join(layout.releases, version);
}

/** The Archon program inside a release folder. */
export function archonProgram(release: string): string {
  return join(release, 'archon', 'archon');
}

export function stagingDir(layout: Layout, version: string): string {
  return join(layout.releases, `.staging-${basename(releaseDir(layout, version))}`);
}

/** The version `current` points at, or undefined when no version is active. */
export function activeVersion(layout: Layout): string | undefined {
  const target = linkTarget(layout.current);
  if (target === undefined) return undefined;
  const version = basename(target);
  if (target !== `releases/${version}` || !existsSync(join(releaseDir(layout, version), 'wozka'))) {
    throw new Error(`${layout.current} points at ${target}, which is not an installed release`);
  }
  return version;
}

/** Makes an installed release the active one, or none when `version` is undefined. */
export function activate(layout: Layout, version: string | undefined): void {
  if (version === undefined) rmSync(layout.current, { force: true });
  else replaceLink(layout.current, `releases/${basename(releaseDir(layout, version))}`);
}
