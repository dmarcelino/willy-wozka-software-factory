// The files of a release: docs/releasing.md.
//
//   bun run build:release --archon-package <file> --out <folder>            a release for this platform alone, to try it on this machine
//   bun run build:release platform --archon-package <file> --out <folder>   the program and the package of this platform
//   bun run build:release complete --out <folder>                           the rest, when <folder> has those of every platform
//
// Each takes --version <x.y.z> too. Without it, the version is the one in package.json.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import packageJson from '../package.json';
import type { Manifest } from '../src/manifest.ts';
import { archonPackageFile, factoryFile, PLATFORM_NAMES, PLATFORMS, thisPlatform } from '../src/platform.ts';
import { CHECKSUMS_FILE, sha256, VERSION_FILE } from '../src/release.ts';
import { isVersion } from '../src/version-number.ts';
import { buildFactory } from './build-factory.ts';
import { PINS, ROOT } from './pins.ts';

const INSTALLER = 'install.sh';

export interface PlatformBuild {
  archonPackage: string;
  out: string;
  version: string;
  archon?: { version: string; commit: string };
}

/** Adds the program and the package of this platform to `out`. The program names the package and its hash. */
export async function buildPlatform({ archonPackage, out, version, archon = PINS.archon }: PlatformBuild): Promise<Manifest> {
  mkdirSync(out, { recursive: true });
  const pack = archonPackageFile();
  copyFileSync(archonPackage, join(out, pack));
  const manifest: Manifest = {
    factory: version,
    archon: {
      version: archon.version,
      commit: archon.commit,
      package: { file: pack, sha256: await sha256(join(out, pack)) },
    },
    sbxTested: PINS.sbxTested,
  };
  await buildFactory(manifest, join(out, factoryFile()));
  return manifest;
}

/**
 * Makes a release of `out`, which holds the programs and packages of `platforms` and nothing else. Compiles nothing and
 * starts none of them: most are for another platform.
 */
export async function completeRelease(out: string, version: string, platforms = PLATFORM_NAMES): Promise<void> {
  if (!isVersion(version)) throw new Error(`"${version}" is not a version like 1.2.3`);
  const pairs = platforms.map(platform => ({ program: factoryFile(platform), pack: archonPackageFile(platform) }));
  const expected = pairs.flatMap(({ program, pack }) => [program, pack]);
  const missing = expected.filter(file => !existsSync(join(out, file)));
  if (missing.length > 0) throw new Error(`The release is not complete. ${out} has no ${missing.join(', no ')}`);
  const others = readdirSync(out).filter(file => !expected.includes(file));
  if (others.length > 0) throw new Error(`${out} has files that belong to no platform: ${others.join(', ')}`);
  for (const { program, pack } of pairs) {
    // The manifest is text in the program, so the hash can be found without starting it.
    if (!readFileSync(join(out, program)).includes(await sha256(join(out, pack)))) {
      throw new Error(`${program} does not name the ${pack} beside it, so it would refuse that package`);
    }
  }
  copyFileSync(join(ROOT, INSTALLER), join(out, INSTALLER));
  writeFileSync(join(out, VERSION_FILE), `${version}\n`);
  await writeChecksums(out);
}

/** Fills `out` with a release that has the files of this platform only, to try it on this machine. */
export async function buildRelease(build: PlatformBuild): Promise<Manifest> {
  rmSync(build.out, { recursive: true, force: true });
  const manifest = await buildPlatform(build);
  await completeRelease(build.out, build.version, [thisPlatform()]);
  return manifest;
}

/** Covers every file in the folder except the checksum file itself. */
export async function writeChecksums(folder: string): Promise<void> {
  const lines: string[] = [];
  for (const file of readdirSync(folder).sort()) {
    if (file !== CHECKSUMS_FILE) lines.push(`${await sha256(join(folder, file))}  ${file}\n`);
  }
  writeFileSync(join(folder, CHECKSUMS_FILE), lines.join(''));
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { 'archon-package': { type: 'string' }, out: { type: 'string' }, version: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const [part, ...rest] = positionals;
  if (rest.length > 0 || (part !== undefined && part !== 'platform' && part !== 'complete')) throw new Error('The part is "platform", "complete" or nothing');
  if (!values.out) throw new Error('--out is needed');
  const [out, version, label] = [resolve(values.out), values.version ?? packageJson.version, PLATFORMS[thisPlatform()].label];
  if (part === 'complete') {
    if (values['archon-package']) throw new Error('"complete" takes no --archon-package: it uses the packages in --out');
    await completeRelease(out, version);
    console.log(`Release ${version} is in ${out}`);
  } else {
    if (!values['archon-package']) throw new Error('--archon-package is needed');
    const build = { archonPackage: resolve(values['archon-package']), out, version };
    await (part === 'platform' ? buildPlatform(build) : buildRelease(build));
    console.log(part === 'platform' ? `The files of release ${version} for ${label} are in ${out}` : `Release ${version} for ${label} only is in ${out}`);
  }
}
