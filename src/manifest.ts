import { isVersion } from './version-number.ts';

/** What one factory release is made of. Embedded in the program when it is built. */
export interface Manifest {
  factory: string;
  archon: {
    version: string;
    /** The full commit Archon was built from. */
    commit: string;
    /** The Archon package of the same release, and the hash it must have. */
    package: { file: string; sha256: string };
  };
  /** The sbx versions this release was tested with. */
  sbxTested: string[];
}

declare const WOZKA_MANIFEST: unknown;

/** The manifest built into this program, or undefined when it runs from source. */
export function embeddedManifest(): Manifest | undefined {
  return typeof WOZKA_MANIFEST === 'undefined' ? undefined : parseManifest(WOZKA_MANIFEST);
}

/** Checks every field. Unknown fields are allowed, so that an older factory can read a newer one. */
export function parseManifest(value: unknown): Manifest {
  const root = object(value, 'manifest');
  const archon = object(root.archon, 'archon');
  const pack = object(archon.package, 'archon.package');
  const sbxTested = root.sbxTested;
  if (!Array.isArray(sbxTested) || sbxTested.length === 0) {
    throw new Error('Invalid manifest: sbxTested must be a list with at least one version');
  }
  return {
    factory: text(root.factory, 'factory', isVersion),
    archon: {
      version: text(archon.version, 'archon.version', v => /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(v)),
      commit: text(archon.commit, 'archon.commit', v => /^[0-9a-f]{40}$/.test(v)),
      package: {
        file: text(pack.file, 'archon.package.file', v => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)),
        sha256: text(pack.sha256, 'archon.package.sha256', v => /^[0-9a-f]{64}$/.test(v)),
      },
    },
    sbxTested: sbxTested.map((v, i) => text(v, `sbxTested[${i}]`, isVersion)),
  };
}

function object(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid manifest: ${field} is missing or not an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, valid: (text: string) => boolean): string {
  if (typeof value !== 'string' || !valid(value)) {
    throw new Error(`Invalid manifest: ${field} is missing or malformed`);
  }
  return value;
}
