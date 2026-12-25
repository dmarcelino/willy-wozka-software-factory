import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type Manifest, parseManifest } from '../src/manifest.ts';
import { PLATFORMS, thisPlatform } from '../src/platform.ts';
import { ROOT, step } from './pins.ts';

/** The files in the working folder that Bun would load settings from. An agent can write there. */
export const AUTOLOAD_OFF = ['--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig'];

/** Compiles the factory into one program that carries `manifest`. */
export async function buildFactory(manifest: Manifest, outfile: string, autoload = AUTOLOAD_OFF): Promise<void> {
  parseManifest(manifest);
  // Bun leaves a large temporary file in the folder it compiles in.
  const cwd = mkdtempSync(join(tmpdir(), 'wozka-build-'));
  const command = [
    process.execPath, 'build', '--compile', '--minify', `--target=${PLATFORMS[thisPlatform()].target}`, ...autoload,
    `--define=WOZKA_MANIFEST=${JSON.stringify(manifest)}`,
    `--outfile=${resolve(outfile)}`, join(ROOT, 'src', 'main.ts'),
  ];
  try {
    await step(command, { cwd });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  chmodSync(outfile, 0o755);
}
