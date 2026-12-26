import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Archon, shorten } from './archon.ts';
import { restoreBackup } from './backup.ts';
import { checkSandboxName, removeLeftSandbox } from './check-sandbox.ts';
import { exec, NO_PATH, SYSTEM_PATH } from './exec.ts';
import { findGitLfs } from './git.ts';
import { clearJournal, type Journal, readJournal, writeJournal } from './journal.ts';
import { activate, activeVersion, archonProgram, claudeProgram, type Layout, releaseDir, stagingDir } from './layout.ts';
import { type Manifest, parseManifest } from './manifest.ts';
import { factoryFile, sessionOf } from './platform.ts';
import { CHECKSUMS_FILE, fetchVerified, parseChecksums, type ReleaseSource, verify } from './release.ts';
import { findSbx } from './sbx.ts';
import type { SmokeReport } from './smoke-test.ts';
import { SandboxLocks } from './sandbox/locks.ts';
import { runningRuns } from './state/runs.ts';
import { copyStore, openStore, type Store, StoreUnusable } from './state/store.ts';

/** How the factory recognizes its own hold, also after a crash. Keep it stable between versions. */
export const HOLD_REASON = 'wozka update in progress (lifted by wozka update)';

/** More than the limits of all checks together, and of making and removing a sandbox. A newer version, with more checks, is held to it too. */
export const SMOKE_TEST_TIMEOUT_MS = 60 * 60_000;

/** The points at which a test can interrupt the sequence. */
export type Step =
  | 'recorded' | 'fetched' | 'held' | 'quiet' | 'backed up' | 'testing' | 'tested' | 'release in place' | 'switching'
  | 'switched' | 'confirmed' | 'hold lifted' | 'cleaned up' | 'returning' | 'data restored' | 'switched back';

export interface TransitionOptions {
  layout: Layout;
  source: ReleaseSource;
  /** The user's environment. */
  env: Record<string, string | undefined>;
  /** Progress, one line at a time. */
  log: (line: string) => void;
  warn: (line: string) => void;
  /** Aborted when the user asks to stop. Honoured until the switch, ignored after it. */
  stop?: AbortSignal | undefined;
  onStep?: ((step: Step) => void) | undefined;
}

/** The Archon of the active release, with the factory's data. */
export function liveArchon(layout: Layout): Archon {
  return new Archon({
    program: archonProgram(layout.current),
    home: layout.archonHome,
    launch: layout.launch,
    tmp: layout.tmp,
    claude: claudeProgram(layout),
  });
}

/**
 * Brings the release `to` into use, replacing `from`, or as the first one when `from` is null.
 * Expects the lock to be held and no journal to be left over. When it throws, the previous release
 * is active with the data it had, unless the message says otherwise.
 */
export async function transition(
  options: TransitionOptions,
  from: string | null,
  to: string,
  /** The program to install, when it is already here. Downloaded otherwise. */
  program?: string
): Promise<{ manifest: Manifest }> {
  const { layout } = options;
  // Before the journal is written: with it, the store would not be brought to this version's form. A store this
  // version cannot open, newer or damaged, holds no run of this version, and the new version's test looks at it.
  let store: Store | undefined;
  try {
    store = from !== null && existsSync(layout.state) ? openStore(layout) : undefined;
  } catch (error) {
    // Any other error, such as a store that another process keeps busy, could hide a run.
    if (!(error instanceof StoreUnusable)) {
      throw new Error(`Cannot find out whether a run is active, so nothing was updated. ${(error as Error).message}`);
    }
    store = undefined;
  }
  try {
    return await transitionWith(options, from, to, program, store);
  } finally {
    store?.close();
  }
}

async function transitionWith(options: TransitionOptions, from: string | null, to: string, program: string | undefined, store: Store | undefined): Promise<{ manifest: Manifest }> {
  const { layout, log, onStep, stop } = options;
  const journal: Journal = { step: 'preparing', from, to };
  const checkpoint = (step: Step) => {
    onStep?.(step);
    if (stop?.aborted) throw new Error('Stopped on request');
  };
  let manifest: Manifest;
  // Before anything is begun: undoing would need the Archon that cannot be started.
  liveArchon(layout).checkSettings();
  try {
    writeJournal(layout.journal, journal);
    checkpoint('recorded');
    log(`Getting version ${to}`);
    manifest = await stage(options, to, program);
    checkpoint('fetched');

    if (from !== null) {
      const archon = liveArchon(layout);
      await archon.setHold(HOLD_REASON);
      checkpoint('held');
      await assertNoActiveRuns(archon);
      if (store !== undefined) await assertNoHeldRuns(layout, store);
      checkpoint('quiet');
      log("Copying Archon's data");
      journal.backup = await archon.backup(layout.backups);
      writeJournal(layout.journal, journal);
      checkpoint('backed up');
    }

    log(`Testing version ${to}`);
    await smokeTest(options, stagingDir(layout, to), journal);
    checkpoint('tested');

    removeRelease(layout, to);
    renameSync(stagingDir(layout, to), releaseDir(layout, to));
    // Everything has to be on disk before `current` can name it.
    await exec('/bin/sync', [], { cwd: layout.home, env: {}, timeoutMs: 120_000 });
    checkpoint('release in place');
  } catch (error) {
    await undoAfter(error as Error, () => undoPreparation(options, journal));
    throw error;
  }

  writeJournal(layout.journal, { ...journal, step: 'switching' });
  onStep?.('switching');
  activate(layout, to);
  onStep?.('switched');
  await confirmOrReturn(options, journal);
  await finish(options, journal);
  return { manifest };
}

/** Finishes or undoes what an interrupted installation or update left. Expects the lock to be held. */
export async function recover(options: TransitionOptions): Promise<void> {
  const { layout, log } = options;
  const journal = readJournal(layout.journal);
  if (journal === undefined) return;
  // Otherwise Archon's refusal to start would count as a new version that cannot open the data.
  liveArchon(layout).checkSettings();
  const what = journal.from === null ? `installation of ${journal.to}` : `update from ${journal.from} to ${journal.to}`;
  const active = activeVersion(layout) ?? null;

  if (journal.step === 'preparing' || (journal.step === 'switching' && active === journal.from)) {
    log(`Undoing the interrupted ${what}`);
    await undoPreparation(options, journal);
  } else if (journal.step === 'switching') {
    log(`Finishing the interrupted ${what}`);
    await confirmOrReturn(options, journal);
    await finish(options, journal);
  } else if (journal.step === 'returning') {
    log(`Undoing the interrupted ${what}`);
    await returnToPrevious(options, journal);
  } else {
    log(`Finishing the interrupted ${what}`);
    await finish(options, journal);
  }
}

/** Downloads and checks a release in the staging folder. Returns the manifest in its program. */
async function stage({ layout, source }: TransitionOptions, version: string, program?: string): Promise<Manifest> {
  const staging = stagingDir(layout, version);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { mode: 0o700 });

  const checksums = parseChecksums(await source.readText(version, CHECKSUMS_FILE));
  const factory = join(staging, 'wozka');
  const file = factoryFile();
  if (program === undefined) {
    await fetchVerified(source, version, file, checksums, factory);
  } else {
    const expected = checksums.get(file);
    if (expected === undefined) throw new Error(`The release has no checksum for ${file}, so it was not used`);
    copyFileSync(program, factory);
    await verify(factory, file, expected);
  }
  chmodSync(factory, 0o700);

  const answer = await exec(factory, ['version', '--json'], {
    cwd: layout.tmp,
    env: { PATH: NO_PATH, HOME: layout.tmp },
    timeoutMs: 60_000,
  });
  if (answer.code !== 0) throw new Error(`The program of version ${version} does not start: ${shorten(answer.stderr)}`);
  const manifest = parseManifest((JSON.parse(answer.stdout) as { manifest?: unknown }).manifest);
  if (manifest.factory !== version) throw new Error(`The release ${version} holds a program of version ${manifest.factory}`);

  const { file: pack, sha256 } = manifest.archon.package;
  const archive = join(staging, 'archon-package.tar.gz');
  await fetchVerified(source, version, pack, checksums, archive);
  await verify(archive, pack, sha256);
  const unpacked = await exec('/usr/bin/tar', ['-xzf', archive, '-C', staging], {
    cwd: staging,
    env: { PATH: SYSTEM_PATH },
    timeoutMs: 5 * 60_000,
  });
  if (unpacked.code !== 0) throw new Error(`${pack} could not be unpacked: ${shorten(unpacked.stderr)}`);
  rmSync(archive);
  return manifest;
}

async function assertNoActiveRuns(archon: Archon): Promise<void> {
  let runs;
  try {
    runs = await archon.activeRuns();
  } catch (error) {
    throw new Error(`Cannot find out whether a run is active, so nothing was updated. ${(error as Error).message}`);
  }
  if (runs.length > 0) {
    const list = runs.map(run => `  ${run.id}  ${run.workflow}  ${run.status}`).join('\n');
    throw new Error(`These runs are active. Update when they have ended:\n${list}`);
  }
}

/**
 * Refuses while a run of the engine is held by a process, also one that has not reached Archon yet, such as while its
 * sandbox is made. A run recorded as running whose lock nobody holds was left behind: the next start ends it.
 */
async function assertNoHeldRuns(layout: Layout, store: Store): Promise<void> {
  const held = [];
  for (const run of runningRuns(store)) if (await new SandboxLocks(layout, run.ticket, 'work').isActive()) held.push(run);
  if (held.length > 0) {
    const list = held.map(run => `  ${run.ticket.tracker}/${run.ticket.key}  ${run.workflow}  ${run.engineId ?? 'starting'}`).join('\n');
    throw new Error(`These runs are active. Update when they have ended:\n${list}`);
  }
}

/** Lets the release in `release` test itself, on scratch folders. */
async function smokeTest({ layout, env, warn, onStep }: TransitionOptions, release: string, journal: Journal): Promise<void> {
  const scratch = mkdtempSync(join(layout.tmp, 'smoke-'));
  // Next to the scratch folder, because that has to be empty.
  const state = `${scratch}-state.db`;
  try {
    // Looked up here, because the test itself gets a PATH without the user's programs.
    const sbx = findSbx(env.PATH);
    const args = ['smoke-test', '--scratch', scratch];
    if (journal.backup !== undefined) args.push('--backup', journal.backup);
    if (existsSync(layout.state)) {
      copyStore(layout.state, state);
      args.push('--state', state);
    }
    if (sbx !== undefined) {
      journal.sandbox = checkSandboxName();
      writeJournal(layout.journal, journal);
      args.push('--sbx', sbx, '--sandbox-name', journal.sandbox);
    }
    const gitLfs = findGitLfs(env.PATH);
    if (gitLfs !== undefined) args.push('--git-lfs', gitLfs);
    onStep?.('testing');
    const result = await exec(join(release, 'wozka'), args, {
      cwd: scratch,
      env: { ...sessionOf(env), PATH: SYSTEM_PATH, HOME: process.env.HOME ?? scratch },
      timeoutMs: SMOKE_TEST_TIMEOUT_MS,
    });
    if (result.timedOut) throw new Error('The smoke test did not end in time');
    let report: SmokeReport;
    try {
      report = JSON.parse(result.stdout) as SmokeReport;
      if (typeof report.ok !== 'boolean' || !Array.isArray(report.checks)) throw new Error();
    } catch {
      throw new Error(`The smoke test gave an answer that cannot be read: ${shorten(result.stdout || result.stderr)}`);
    }
    // The test ended by itself, so it removed its sandbox or says that it could not.
    delete journal.sandbox;
    if (result.code !== 0 || !report.ok) {
      const failed = report.checks.filter(check => !check.ok);
      const details = failed.map(check => `Check "${check.name}" failed: ${check.output ?? 'no output'}`);
      throw new Error(`The new version did not pass its smoke test.\n${details.join('\n') || shorten(result.stderr)}`);
    }
    for (const { name, skipped } of report.checks) {
      if (skipped !== undefined) warn(`Warning: the check "${name}" did not run. ${skipped}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(state, { force: true });
  }
}

/** Before the switch: nothing in use has changed, apart from the hold. */
async function undoPreparation({ layout, env, warn }: TransitionOptions, { from, to, backup, sandbox }: Journal): Promise<void> {
  if (sandbox !== undefined) {
    const left = await removeLeftSandbox(findSbx(env.PATH), sandbox);
    if (left !== undefined) warn(`Warning: ${left}`);
  }
  if (from !== null) await liftOwnHold(layout);
  rmSync(stagingDir(layout, to), { recursive: true, force: true });
  removeRelease(layout, to);
  if (backup !== undefined) rmSync(backup, { recursive: true, force: true });
  clearJournal(layout.journal);
}

/** Opens the live data with the new Archon. This is what changes the data. */
async function confirmOrReturn(options: TransitionOptions, journal: Journal): Promise<void> {
  try {
    await liveArchon(options.layout).openData();
  } catch (error) {
    await undoAfter(error as Error, () => returnToPrevious(options, journal));
    const result =
      journal.from === null
        ? 'It was removed again.'
        : `Version ${journal.from} is active again with its data as it was before the update.`;
    throw new Error(`Version ${journal.to} could not open the factory's data. ${result}\n${(error as Error).message}`);
  }
  options.onStep?.('confirmed');
}

async function returnToPrevious(options: TransitionOptions, journal: Journal): Promise<void> {
  const { layout, onStep } = options;
  writeJournal(layout.journal, { ...journal, step: 'returning' });
  onStep?.('returning');
  if (journal.backup !== undefined) restoreBackup(journal.backup, layout.archonHome);
  onStep?.('data restored');
  activate(layout, journal.from ?? undefined);
  // From here on the data may change again, so it must not be restored a second time.
  writeJournal(layout.journal, { ...journal, step: 'preparing' });
  onStep?.('switched back');
  await undoPreparation(options, journal);
}

/** Undoes after `error`. When that fails too, the user gets to see both. */
async function undoAfter(error: Error, undo: () => Promise<void>): Promise<void> {
  try {
    await undo();
  } catch (second) {
    throw new Error(`${error.message}
The change could not be undone completely. ${(second as Error).message}`);
  }
}

/** The new release works. What is left can be repeated and never goes back. */
async function finish({ layout, onStep }: TransitionOptions, journal: Journal): Promise<void> {
  writeJournal(layout.journal, { ...journal, step: 'finishing' });
  if (journal.from !== null) await liftOwnHold(layout);
  onStep?.('hold lifted');

  const keep = [journal.from, journal.to];
  for (const name of readdirSync(layout.releases)) {
    if (!keep.includes(name)) rmSync(join(layout.releases, name), { recursive: true, force: true });
  }
  if (journal.backup !== undefined) {
    for (const name of readdirSync(layout.backups)) {
      const path = join(layout.backups, name);
      if (path !== journal.backup) rmSync(path, { recursive: true, force: true });
    }
  }
  for (const name of readdirSync(layout.tmp)) rmSync(join(layout.tmp, name), { recursive: true, force: true });
  onStep?.('cleaned up');
  clearJournal(layout.journal);
}

/** Lifts the hold when an update set it. A hold somebody else set stays. */
async function liftOwnHold(layout: Layout): Promise<void> {
  const archon = liveArchon(layout);
  try {
    if ((await archon.installHold())?.reason === HOLD_REASON) await archon.liftHold();
  } catch (error) {
    throw new Error(
      `The hold on new runs could not be lifted. Run \`wozka update\` again to lift it. ${(error as Error).message}`
    );
  }
}

function removeRelease(layout: Layout, version: string): void {
  if (activeVersion(layout) === version) throw new Error(`Version ${version} is active and was not removed`);
  rmSync(releaseDir(layout, version), { recursive: true, force: true });
}
