import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { isVersion } from './version-number.ts';

export const REPOSITORY = 'https://github.com/dmarcelino/willy-wozka-software-factory';

/** The names of the files in a release. The installer script uses the same names. */
export const FACTORY_FILE = 'wozka-darwin-arm64';
export const ARCHON_PACKAGE_FILE = 'archon-package-darwin-arm64.tar.gz';
export const VERSION_FILE = 'version.txt';
export const CHECKSUMS_FILE = 'checksums.txt';

const TEXT_TIMEOUT_MS = 30_000;
const FILE_TIMEOUT_MS = 30 * 60_000;

/** Where releases come from. Nothing read here is trusted before its hash was checked. */
export interface ReleaseSource {
  /** The version of the latest published release. */
  latest(): Promise<string>;
  /** Copies one file of the release `version` to `target`. */
  fetch(version: string, file: string, target: string): Promise<void>;
  readText(version: string, file: string): Promise<string>;
}

/** The published releases on GitHub, or the single release in the folder or at the URL `from`. */
export function releaseSource(from: string | undefined): ReleaseSource {
  if (from === undefined) {
    return urlSource(`${REPOSITORY}/releases/latest/download`, version => `${REPOSITORY}/releases/download/v${version}`);
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(from)) {
    const base = from.replace(/\/+$/, '');
    assertSafeUrl(base);
    return urlSource(base, () => base);
  }
  return folderSource(isAbsolute(from) ? from : resolve(from));
}

function urlSource(latestBase: string, baseOf: (version: string) => string): ReleaseSource {
  const readText = async (url: string) => (await request(url, TEXT_TIMEOUT_MS)).text();
  return {
    latest: async () => parseVersionFile(await readText(`${latestBase}/${VERSION_FILE}`)),
    readText: (version, file) => readText(`${baseOf(version)}/${file}`),
    fetch: async (version, file, target) => {
      const response = await request(`${baseOf(version)}/${file}`, FILE_TIMEOUT_MS);
      if (response.body === null) throw new Error(`${file} could not be downloaded: the answer was empty`);
      await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(target, { mode: 0o600 }));
    },
  };
}

function folderSource(folder: string): ReleaseSource {
  const pathOf = (file: string) => {
    const path = join(folder, file);
    if (!existsSync(path)) throw new Error(`${path} does not exist`);
    return path;
  };
  return {
    latest: async () => parseVersionFile(readFileSync(pathOf(VERSION_FILE), 'utf8')),
    readText: async (_version, file) => readFileSync(pathOf(file), 'utf8'),
    fetch: async (_version, file, target) => copyFileSync(pathOf(file), target),
  };
}

async function request(url: string, timeoutMs: number): Promise<Response> {
  assertSafeUrl(url);
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new Error(`${url} could not be reached: ${(error as Error).message}`);
  }
  assertSafeUrl(response.url || url);
  if (!response.ok) throw new Error(`${url} answered with status ${response.status}`);
  return response;
}

/** HTTPS only, except for a server on this machine. */
function assertSafeUrl(text: string): void {
  const url = new URL(text);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error(`${text} is not an https address`);
  }
}

function parseVersionFile(text: string): string {
  const version = text.trim();
  if (!isVersion(version)) throw new Error(`${VERSION_FILE} does not hold a version like 1.2.3`);
  return version;
}

/** Reads lines of `<sha256>  <file>`, the form `shasum -a 256` writes. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const match = /^([0-9a-f]{64}) [ *]([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(line);
    if (!match?.[1] || !match[2] || sums.has(match[2])) throw new Error(`${CHECKSUMS_FILE} has a malformed line`);
    sums.set(match[2], match[1]);
  }
  return sums;
}

export async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/** Throws unless the file has the expected hash. Names both values. */
export async function verify(path: string, name: string, expected: string): Promise<void> {
  const actual = await sha256(path);
  if (actual !== expected) {
    throw new Error(`${name} is damaged or not the expected file.\n  expected SHA-256 ${expected}\n  actual SHA-256   ${actual}`);
  }
}

/** Downloads one file and checks it against the release's checksums. */
export async function fetchVerified(
  source: ReleaseSource,
  version: string,
  file: string,
  checksums: Map<string, string>,
  target: string
): Promise<void> {
  const expected = checksums.get(file);
  if (expected === undefined) throw new Error(`The release has no checksum for ${file}, so it was not used`);
  await source.fetch(version, file, target);
  await verify(target, file, expected);
  chmodSync(target, 0o600);
}
