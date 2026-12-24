import pins from '../../pins.json';
import { shorten } from '../archon.ts';
import type { SandboxDriver } from './driver.ts';
import { type Download, fetchGradle, gradleArchive, wrapperPlace } from './gradle.ts';
import script from './install-tool.py' with { type: 'text' };
import type { GradleArchive, Needs, Tool, ToolVersion } from './presets.ts';
import type { Site } from './sites.ts';

/** The home folder of the user that agents have in a sandbox. */
export const BOX_HOME = '/home/agent';
/** Claude Code in a sandbox. By its full path: an agent can put another `claude` in front of it in the `PATH`. */
export const CLAUDE = `${BOX_HOME}/.local/bin/claude`;

/** Codex in a sandbox that was made with it, by its full path for the same reason. Not in the `PATH`: nobody else starts it. */
export const CODEX = `${BOX_HOME}/.wozka/codex/bin/codex`;

/** Part of the fingerprint of a sandbox. Raise the number when sandboxes have to be made again for a change in this file. */
export const RECIPE = { number: 2, image: pins.claude.image, mise: pins.mise.version };

const MISE = ['mise.jdx.dev', 'mise-versions.jdx.dev'];
const NPM = ['registry.npmjs.org'];
/** Where each tool comes from. No site of GitHub: sbx would add the developer's token to those requests. */
const SOURCES: Readonly<Record<Tool, readonly string[]>> = {
  node: [...MISE, 'nodejs.org'],
  pnpm: NPM,
  yarn: NPM,
  bun: NPM,
  uv: ['pypi.org', 'files.pythonhosted.org'],
  python: ['releases.astral.sh'],
  java: [...MISE, 'mise-java.jdx.dev', 'cdn.azul.com', 'corretto.aws'],
  maven: [...MISE, 'archive.apache.org'],
  gradle: [],
  openspec: NPM,
};

/** Part of the fingerprint of a sandbox with Codex only, so that the others stay when its version changes. */
export const codexRecipe = () => ['codex', pins.codex.version] as const;
/** Where Codex comes from: a package that holds the whole program. */
export const CODEX_INSTALL_SITES: readonly Site[] = NPM.map(host => ({ host, port: 443, access: 'read' }));

/** Every site that is ever open for installing. */
export const INSTALL_HOSTS: readonly string[] = [...new Set(Object.values(SOURCES).flat())];

/** The sites to install these tools from, for reading. They are closed again before anything else runs. */
export function installSites(tools: readonly ToolVersion[]): Site[] {
  return [...new Set(tools.flatMap(({ tool }) => SOURCES[tool]))].map(host => ({ host, port: 443, access: 'read' }));
}

/**
 * What a program needs to know to find the tools, besides its `PATH`. The OpenSpec CLI does not try to send telemetry:
 * every site is blocked anyway, and the variable keeps it from trying one.
 */
export function toolVariables(tools: readonly ToolVersion[]): Record<string, string> {
  return {
    ...(tools.some(({ tool }) => tool === 'java') && { JAVA_HOME: `${BOX_HOME}/.wozka/java` }),
    ...(tools.some(({ tool }) => tool === 'openspec') && { OPENSPEC_TELEMETRY: '0' }),
  };
}

export interface ToolchainOptions {
  driver: Pick<SandboxDriver, 'exec'>;
  /** A folder on this machine for what is downloaded here. */
  downloads: string;
  download?: Download | undefined;
  /** Only tests take another mise. */
  mise?: { version: string; sha256: { arm64: string; x64: string } } | undefined;
  signal?: AbortSignal | undefined;
}

const LIMIT_MS = 10 * 60_000;

/** Installs Codex in a sandbox in which nothing of an agent has run, when it is the one that the factory's release names. */
export async function installCodex(box: string, { driver, codex = pins.codex, signal }: Pick<ToolchainOptions, 'driver' | 'signal'> & { codex?: typeof pins.codex | undefined }): Promise<void> {
  const { version, sha512 } = codex;
  const { code, stdout, stderr, timedOut } = await driver.exec(box, ['/usr/bin/python3', '-I', '-c', script, 'codex', version, `sha512-${sha512.arm64}`, `sha512-${sha512.x64}`], { folder: BOX_HOME, timeoutMs: LIMIT_MS, signal });
  if (code === 0 && !timedOut) return;
  const why = !timedOut ? shorten(stderr || stdout, 1500) : signal?.aborted ? 'It was stopped.' : `It took longer than ${LIMIT_MS / 60_000} minutes.`;
  throw new Error(`Codex ${version} (the version of the factory's release) could not be installed in the sandbox. ${why}`);
}

/** Installs the tools in a sandbox in which nothing of an agent has run. Throws with the tool, its version and where that came from. */
export async function installTools(box: string, { tools, wrappers }: Pick<Needs, 'tools' | 'wrappers'>, options: ToolchainOptions): Promise<void> {
  const { driver, downloads, download, mise = pins.mise, signal } = options;
  // Never in the worktree: the files there are the repo's.
  const place = { folder: BOX_HOME, timeoutMs: LIMIT_MS, signal };
  const run = async (what: string, ...args: string[]) => {
    const { code, stdout, stderr, timedOut } = await driver.exec(box, ['/usr/bin/python3', '-I', '-c', script, what, ...args], place);
    if (timedOut) throw new Error(signal?.aborted ? 'It was stopped.' : `It took longer than ${LIMIT_MS / 60_000} minutes.`);
    if (code !== 0) throw new Error(shorten(stderr || stdout, 1500));
  };
  const passIn = async (archive: GradleArchive, to: string) => {
    const file = await fetchGradle(downloads, archive, download, signal);
    const { code, stderr } = await driver.exec(box, ['sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'sh', to], { ...place, input: Bun.file(file).stream() });
    if (code !== 0) throw new Error(`Gradle ${archive.version} could not be put into the sandbox: ${shorten(stderr, 500)}`);
  };

  if (tools.some(({ tool }) => SOURCES[tool].includes(MISE[0]!))) {
    await run('mise', mise.version, mise.sha256.arm64, mise.sha256.x64).catch((error: Error) => {
      throw new Error(`mise ${mise.version}, which installs the tools, could not be set up in the sandbox. ${error.message}`);
    });
  }
  for (const { tool, version, from } of tools) {
    try {
      if (tool === 'gradle') {
        const archive = `${BOX_HOME}/.wozka/gradle.zip`;
        await passIn(gradleArchive(version), archive);
        await run(tool, version, archive);
      } else {
        await run(tool, version);
      }
    } catch (error) {
      throw new Error(`${tool} ${version} (${from}) could not be installed in the sandbox. ${(error as Error).message}`);
    }
  }
  for (const archive of wrappers) await passIn(archive, `${BOX_HOME}/${wrapperPlace(archive)}`);
}
