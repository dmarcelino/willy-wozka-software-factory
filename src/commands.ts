import { realpathSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { sbxProblem } from './check-sandbox.ts';
import { activeVersion, claimHome, type Layout, prepareHome, releaseDir } from './layout.ts';
import { exec, SYSTEM_PATH } from './exec.ts';
import { takeLock } from './lock.ts';
import { type Manifest, parseManifest } from './manifest.ts';
import { defaultsWarnings, readMachineDefaults } from './sandbox-defaults.ts';
import { checkSbx, findSbx, sbxWarning } from './sbx.ts';
import { recover, transition, type TransitionOptions } from './transition.ts';
import { compareVersions } from './version-number.ts';

export type CommandOptions = TransitionOptions;

/** Installs the running program together with its Archon. */
export async function install(options: CommandOptions, self: { program: string; manifest: Manifest }): Promise<void> {
  const { layout, log } = options;
  claimHome(layout);
  const unlock = takeLock(layout.lock);
  try {
    await prepareHome(layout);
    await recover(options);
    const active = activeVersion(layout);
    if (active !== undefined) {
      log(`wozka ${active} is already installed in ${layout.home}. Nothing was changed. To update it, run: wozka update`);
      return;
    }
    const version = self.manifest.factory;
    await warnAboutSbx(options, self.manifest);
    await transition(options, null, version, self.program);
    log(`Installed wozka ${version} with Archon ${self.manifest.archon.version} in ${layout.home}`);
    const hint = pathHint(layout, options.env.PATH);
    if (hint !== undefined) log(hint);
  } finally {
    unlock();
  }
}

/** Moves the factory and its Archon to the latest release. */
export async function update(options: CommandOptions): Promise<void> {
  const { layout, log, source } = options;
  if (activeVersion(layout) === undefined) {
    throw new Error(`No working factory is installed in ${layout.home}. Run the installer.`);
  }
  claimHome(layout);
  const unlock = takeLock(layout.lock);
  try {
    await prepareHome(layout);
    await recover(options);
    const from = activeVersion(layout);
    if (from === undefined) throw new Error(`No working factory is left in ${layout.home}. Run the installer.`);
    const to = await source.latest();
    const difference = compareVersions(to, from);
    if (difference === 0) {
      log(`wozka ${from} is the latest version. Nothing was changed.`);
      return;
    }
    if (difference < 0) {
      throw new Error(
        `Version ${to} is older than the installed ${from}. Archon cannot read data that a newer version has changed, so nothing was changed.`
      );
    }
    const before = await installedManifest(layout, from);
    const { manifest } = await transition(options, from, to);
    await warnAboutSbx(options, manifest);
    log(`Updated wozka ${from} to ${to}`);
    log(`Updated Archon ${before.archon.version} to ${manifest.archon.version}`);
  } finally {
    unlock();
  }
}

async function installedManifest(layout: Layout, version: string): Promise<Manifest> {
  const answer = await exec(join(releaseDir(layout, version), 'wozka'), ['version', '--json'], {
    cwd: layout.tmp,
    env: { PATH: SYSTEM_PATH, HOME: layout.tmp },
    timeoutMs: 60_000,
  });
  return parseManifest((JSON.parse(answer.stdout) as { manifest?: unknown }).manifest);
}

async function warnAboutSbx({ env, warn }: CommandOptions, { sbxTested }: Manifest): Promise<void> {
  const warning = sbxWarning(await checkSbx(sbxTested, env), sbxTested);
  if (warning !== undefined) warn(warning);
  // Reading its rules and settings would start a service that is stopped.
  const program = findSbx(env.PATH);
  if (program === undefined || (await sbxProblem(program)) !== undefined) return;
  for (const line of defaultsWarnings(await readMachineDefaults(program))) warn(line);
}

/** The line that puts the factory on the PATH, or undefined when it is there. */
function pathHint(layout: Layout, path = ''): string | undefined {
  const bin = realpathSync(layout.bin);
  const onPath = path.split(delimiter).some(entry => {
    try {
      return entry !== '' && realpathSync(entry) === bin;
    } catch {
      return false;
    }
  });
  if (onPath) return undefined;
  return `To use the wozka command, add this line to your shell's settings:\n  export PATH="${layout.bin}:$PATH"`;
}
