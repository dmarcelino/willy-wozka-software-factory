import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from '../src/manifest.ts';
import { archonPackageFile } from '../src/platform.ts';

const created: string[] = [];
/** Called by test/cleanup.ts after the last test file. */
export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** A new folder, removed when the tests end. */
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wozka-test-')));
  created.push(dir);
  return dir;
}

/** Whether the disk of the tests keeps `readme.md` and `README.md` apart, as one of Linux does and that of a Mac usually does not. */
export function keepsCaseApart(): boolean {
  const dir = tempDir();
  writeFileSync(join(dir, 'a'), '');
  return !existsSync(join(dir, 'A'));
}

/** Lists what a process has open. macOS and Linux have it in different places. */
export const LSOF = process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof';

export function writeProgram(path: string, source: string): string {
  writeFileSync(path, source);
  chmodSync(path, 0o755);
  return path;
}

export function exampleManifest(factory = '1.0.0'): Manifest {
  return {
    factory,
    archon: {
      version: '0.20.0-wozka.aaaaaaaaa',
      commit: 'a'.repeat(40),
      package: { file: archonPackageFile(), sha256: 'b'.repeat(64) },
    },
    sbxTested: ['0.56.0'],
  };
}
