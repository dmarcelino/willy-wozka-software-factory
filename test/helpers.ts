import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Manifest } from '../src/manifest.ts';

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
      package: { file: 'archon-package-darwin-arm64.tar.gz', sha256: 'b'.repeat(64) },
    },
    sbxTested: ['0.56.0'],
  };
}
