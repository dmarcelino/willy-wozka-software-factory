// Usage: bun run build:release --archon-package <file> --out <folder> [--version <x.y.z>]
// Builds the factory around an Archon package and fills a release folder.
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import packageJson from '../package.json';
import type { Manifest } from '../src/manifest.ts';
import { ARCHON_PACKAGE_FILE, CHECKSUMS_FILE, FACTORY_FILE, sha256, VERSION_FILE } from '../src/release.ts';
import { buildFactory } from './build-factory.ts';
import { PINS, ROOT } from './pins.ts';

export interface ReleaseOptions {
  archonPackage: string;
  out: string;
  version: string;
  archon?: { version: string; commit: string };
}

export async function buildRelease({ archonPackage, out, version, archon = PINS.archon }: ReleaseOptions): Promise<Manifest> {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  copyFileSync(archonPackage, join(out, ARCHON_PACKAGE_FILE));
  const manifest: Manifest = {
    factory: version,
    archon: {
      version: archon.version,
      commit: archon.commit,
      package: { file: ARCHON_PACKAGE_FILE, sha256: await sha256(join(out, ARCHON_PACKAGE_FILE)) },
    },
    sbxTested: PINS.sbxTested,
  };
  await buildFactory(manifest, join(out, FACTORY_FILE));
  copyFileSync(join(ROOT, 'install.sh'), join(out, 'install.sh'));
  writeFileSync(join(out, VERSION_FILE), `${version}\n`);
  await writeChecksums(out);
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
  const { values } = parseArgs({
    options: { 'archon-package': { type: 'string' }, out: { type: 'string' }, version: { type: 'string' } },
    strict: true,
  });
  if (!values['archon-package'] || !values.out) throw new Error('--archon-package and --out are needed');
  const version = values.version ?? packageJson.version;
  await buildRelease({ archonPackage: resolve(values['archon-package']), out: resolve(values.out), version });
  console.log(`Release ${version} is in ${resolve(values.out)}`);
}
