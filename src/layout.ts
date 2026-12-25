import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { initRepo } from './git.ts';
import { isVersion } from './version-number.ts';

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
  /** The factory's clones, and the worktree of each ticket: docs/worktrees.md. */
  repos: string;
  worktrees: string;
  /** For the sandboxes of tickets: docs/sandboxes.md. */
  sandboxes: string;
  /** The developer's own settings: docs/configuration.md. */
  config: string;
  /** Held while the file is written, what it held before the last change, and what was changed when. */
  configLock: string;
  configPrevious: string;
  configLog: string;
  /** What a session asked for and waits for the developer, a file each: docs/mcp.md. */
  requests: string;
  requestsLock: string;
  /** A folder per ticket, with the thread as it was vouched for: docs/poller.md. */
  tickets: string;
  /** Held while `wozka watch` runs. */
  watchLock: string;
  /** Held for the moment in which somebody looks whether `watchLock` is held. */
  watchLookLock: string;
  /** On Linux without a keyring, the developer's credentials: docs/credentials.md. */
  credentials: string;
  /** The developer's own workflows and commands: docs/engine.md. */
  workflows: string;
  commands: string;
  /** The developer's own instructions for agents: docs/wozka-md.md. */
  instructions: string;
  /** A folder per active run, with the workflows it uses. */
  runs: string;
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
    repos: join(home, 'repos'),
    worktrees: join(home, 'worktrees'),
    sandboxes: join(home, 'sandboxes'),
    config: join(home, 'config.yaml'),
    configLock: join(home, 'config.lock'),
    configPrevious: join(home, 'config.yaml.previous'),
    configLog: join(home, 'config-changes.jsonl'),
    requests: join(home, 'requests'),
    requestsLock: join(home, 'requests.lock'),
    tickets: join(home, 'tickets'),
    watchLock: join(home, 'watch.lock'),
    watchLookLock: join(home, 'watch-look.lock'),
    credentials: join(home, 'credentials'),
    workflows: join(home, 'workflows'),
    commands: join(home, 'commands'),
    instructions: join(home, 'WOZKA.md'),
    runs: join(home, 'runs'),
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
    // A credential can be stored before the factory is installed.
    const entries = readdirSync(layout.home).filter(name => name !== '.DS_Store' && name !== basename(layout.credentials));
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
  writeAgents(layout);
  if (!existsSync(join(layout.launch, '.git'))) await initRepo(layout.launch);
}

/** What Archon starts in the place of Claude Code. */
export const claudeProgram = (layout: Pick<Layout, 'bin'>): string => join(layout.bin, 'claude');

/** What Archon starts in the place of Codex. */
export const codexProgram = (layout: Pick<Layout, 'bin'>): string => join(layout.bin, 'codex');

/** Writes both. They lead to the active release, and take the factory's folder from where they are themselves. */
export function writeAgents(layout: Pick<Layout, 'bin' | 'tmp'>): void {
  for (const dir of [layout.bin, layout.tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const write = (path: string, script: string) => {
    const next = join(layout.tmp, `${basename(path)}-${process.pid}`);
    writeFileSync(next, script, { mode: 0o755 });
    renameSync(next, path);
  };
  write(claudeProgram(layout), '#!/bin/sh\nexec "${0%/*}/../current/wozka" agent-step --home "${0%/*}/.." -- "$@"\n');
  write(codexProgram(layout), '#!/bin/sh\nexec "${0%/*}/../current/wozka" agent-step --agent codex --home "${0%/*}/.." -- "$@"\n');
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
