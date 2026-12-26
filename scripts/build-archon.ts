// Usage: bun run build:archon --work <folder> --out <file.tar.gz>
// Builds Archon at the pinned commit with its own build script and packs it with its providers for Claude and Codex.
// The work folder keeps the checkout and the programs. It can be used again for the same pin.
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Agent, AGENTS } from '../src/agents.ts';
import type { Manifest } from '../src/manifest.ts';
import { PLATFORMS, thisPlatform } from '../src/platform.ts';
import { runSmokeTest, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { PINS, ROOT, step } from './pins.ts';

/** What Archon's build script calls its programs, by the name of the first. */
export const archonFile = (): string => `archon-${thisPlatform()}`;
export const providerFile = (agent: Agent): string => `archon-provider-${agent}-${thisPlatform()}`;
export const serverFile = (): string => `archon-server-${thisPlatform()}`;

/** The build runs install scripts of Archon's dependencies, so it gets no more than it needs. */
function buildEnv(work: string, extra: Record<string, string> = {}): Record<string, string> {
  const home = join(work, 'home');
  mkdirSync(home, { recursive: true });
  return {
    HOME: home,
    USER: process.env.USER ?? 'build',
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    DO_NOT_TRACK: '1',
    ARCHON_TELEMETRY_DISABLED: '1',
    ARCHON_HOME: join(work, 'archon-home'),
    ...extra,
  };
}

/** Builds the programs and returns where they are. */
export async function buildArchon(work: string): Promise<{ checkout: string; programs: string }> {
  const { repository, commit, version } = PINS.archon;
  const checkout = join(work, 'archon');
  const programs = join(work, 'programs');
  const env = buildEnv(work);
  if (!existsSync(join(checkout, '.git'))) {
    mkdirSync(checkout, { recursive: true });
    await step(['git', 'init', '--quiet', checkout], { env });
  }
  // The full commit id is what pins the source: git checks the content against it.
  await step(['git', 'fetch', '--quiet', '--depth=1', repository, commit], { cwd: checkout, env });
  await step(['git', 'checkout', '--quiet', '--force', '--detach', commit], { cwd: checkout, env });

  rmSync(programs, { recursive: true, force: true });
  mkdirSync(programs, { recursive: true });
  await step(['bun', 'install', '--frozen-lockfile'], { cwd: checkout, env });
  // Archon's script refuses a release build without the packaged web UI. It does not go into our package.
  await step(['bun', '--filter', '@archon/web', 'build'], { cwd: checkout, env });
  await step(['tar', '-czf', 'archon-web.tar.gz', '-C', 'packages/web/dist', '.'], { cwd: checkout, env });
  await step(['bash', 'scripts/build-binaries.sh'], {
    cwd: checkout,
    env: buildEnv(work, {
      VERSION: version,
      GIT_COMMIT: commit.slice(0, 8),
      TARGET: PLATFORMS[thisPlatform()].target,
      OUTFILE: join(programs, archonFile()),
    }),
  });
  return { checkout, programs };
}

/** Packs the programs. Fails when the packed Archon does not accept a provider or cannot run a step. */
export async function packArchon(options: {
  work: string;
  checkout: string;
  programs: string;
  out: string;
  archon?: { version: string; commit: string };
}): Promise<void> {
  const { work, checkout, programs, out, archon = PINS.archon } = options;
  const pack = mkdtempSync(join(work, 'package-'));
  const scratch = mkdtempSync(join(tmpdir(), 'wozka-package-'));
  try {
    mkdirSync(join(pack, 'archon', 'plugins'), { recursive: true });
    mkdirSync(join(pack, 'licenses'));
    cpSync(join(programs, archonFile()), join(pack, 'archon', 'archon'));
    for (const agent of AGENTS) {
      await step(
        [
          'bun', '--no-env-file', join(ROOT, 'scripts', 'archon-receipt.ts'), agent,
          join(programs, providerFile(agent)), join(pack, 'archon', 'plugins'), archon.version, archon.commit,
        ],
        { cwd: checkout, env: buildEnv(work) }
      );
    }
    copyFileSync(join(checkout, 'LICENSE'), join(pack, 'licenses', 'archon-LICENSE.txt'));
    copyFileSync(join(ROOT, 'LICENSE'), join(pack, 'licenses', 'wozka-LICENSE.txt'));

    const manifest = { archon } as Manifest;
    const checks = SMOKE_CHECKS.filter(check => check.name !== 'versions');
    const report = await runSmokeTest({ manifest, release: pack, scratch }, checks);
    if (!report.ok) throw new Error(`The packed Archon does not work:\n${JSON.stringify(report.checks, null, 2)}`);
    mkdirSync(dirname(out), { recursive: true });
    // Whoever unpacks it gets files of their own. The tar of macOS and the one of GNU call that otherwise.
    const nobody = process.platform === 'linux' ? ['--owner=0', '--group=0', '--numeric-owner'] : ['--no-xattrs', '--uid', '0', '--gid', '0'];
    await step(['tar', ...nobody, '-czf', out, '-C', pack, 'archon', 'licenses']);
  } finally {
    rmSync(pack, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { work: { type: 'string' }, out: { type: 'string' } }, strict: true });
  if (!values.work || !values.out) throw new Error('--work and --out are needed');
  const work = resolve(values.work);
  mkdirSync(work, { recursive: true });
  await packArchon({ work, ...(await buildArchon(work)), out: resolve(values.out) });
  console.log(`The Archon package is ${resolve(values.out)}`);
}
