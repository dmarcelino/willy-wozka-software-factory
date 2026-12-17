import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { GradleArchive } from './presets.ts';

const SITE = 'https://services.gradle.org/distributions/';
const LIMIT_MS = 10 * 60_000;

/** Gets a page or file. Only tests take another than `fetch`. */
export type Download = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

/** The address of a Gradle that no wrapper asks for. */
export function gradleArchive(version: string): GradleArchive {
  return { version, kind: 'bin', url: `${SITE}gradle-${version}-bin.zip` };
}

/**
 * Downloads a Gradle on this machine, because its own site sends a download on to GitHub, and no sandbox may
 * reach that. It is never opened here: only its SHA-256 is compared with the one on Gradle's site. Returns the file.
 */
export async function fetchGradle(folder: string, { version, kind, url }: GradleArchive, download: Download = fetch, signal?: AbortSignal): Promise<string> {
  if (!url.startsWith(SITE)) throw new Error(`${url} is not an address of Gradle`);
  const limit = AbortSignal.any([AbortSignal.timeout(LIMIT_MS), ...(signal === undefined ? [] : [signal])]);
  const get = async (from: string) => {
    const answer = await download(from, { signal: limit });
    if (!answer.ok) throw new Error(`${from} answered ${answer.status}`);
    return answer;
  };
  const name = `gradle-${version}-${kind}.zip`;
  try {
    const wanted = (await (await get(`${url}.sha256`)).text()).trim();
    if (!/^[0-9a-f]{64}$/.test(wanted)) throw new Error(`${url}.sha256 holds no SHA-256`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, name);
    if (existsSync(file) && (await sha256(file)) === wanted) return file;
    const next = join(folder, `.${randomUUID()}`);
    try {
      const { body } = await get(url);
      if (body === null) throw new Error(`${url} gave nothing`);
      await pipeline(Readable.fromWeb(body as never), createWriteStream(next, { mode: 0o600 }));
      const found = await sha256(next);
      if (found !== wanted) throw new Error(`The download has the SHA-256 ${found}, and ${SITE} says ${wanted}`);
      renameSync(next, file);
      return file;
    } finally {
      rmSync(next, { force: true });
    }
  } catch (error) {
    throw new Error(`Gradle ${version} could not be downloaded: ${(error as Error).message}`);
  }
}

async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** Where a wrapper looks for the archive, relative to the home folder: the MD5 of the address, in base 36. */
export function wrapperPlace({ version, kind, url }: GradleArchive): string {
  const name = `gradle-${version}-${kind}`;
  const hash = BigInt(`0x${createHash('md5').update(url).digest('hex')}`).toString(36);
  return `.gradle/wrapper/dists/${name}/${hash}/${name}.zip`;
}
