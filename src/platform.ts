import { isAbsolute } from 'node:path';

// Which platforms the factory runs on, and what the user's session gives its programs there. No other file of the
// program lists the platforms. install.sh cannot read this one, so a test compares the two.

interface PlatformFacts {
  os: 'darwin' | 'linux';
  arch: 'arm64' | 'x64';
  /** What `uname -s` and `uname -m` print there. */
  uname: readonly [system: string, machine: string];
  /** What Bun calls it as a build target. */
  target: string;
  /** For people. */
  label: string;
}

export const PLATFORMS = {
  'darwin-arm64': { os: 'darwin', arch: 'arm64', uname: ['Darwin', 'arm64'], target: 'bun-darwin-arm64', label: 'macOS on Apple silicon' },
  'linux-x64': { os: 'linux', arch: 'x64', uname: ['Linux', 'x86_64'], target: 'bun-linux-x64', label: 'Linux on x64' },
  'linux-arm64': { os: 'linux', arch: 'arm64', uname: ['Linux', 'aarch64'], target: 'bun-linux-arm64', label: 'Linux on arm64' },
} as const satisfies Record<string, PlatformFacts>;

export type Platform = keyof typeof PLATFORMS;
export const PLATFORM_NAMES = Object.keys(PLATFORMS) as Platform[];

/** The platform with this system and processor, as Node names them. Throws with the supported ones for any other. */
export function platformOf(os: string, arch: string): Platform {
  const found = PLATFORM_NAMES.find(name => PLATFORMS[name].os === os && PLATFORMS[name].arch === arch);
  if (found !== undefined) return found;
  throw new Error(`The factory does not run on ${os} on ${arch}. It runs on ${PLATFORM_NAMES.map(name => PLATFORMS[name].label).join(', ')}.`);
}

/** The platform of this machine. */
export const thisPlatform = (): Platform => platformOf(process.platform, process.arch);

/** The factory's program in a release. */
export const factoryFile = (platform = thisPlatform()): string => `wozka-${platform}`;
/** The Archon package in a release. */
export const archonPackageFile = (platform = thisPlatform()): string => `archon-package-${platform}.tar.gz`;

type Env = Readonly<Record<string, string | undefined>>;

const BUS = 'DBUS_SESSION_BUS_ADDRESS';
const FOLDERS = ['XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME'] as const;
/** The variables of the user's session with which sbx and the keyring are found on Linux. */
export const SESSION_VARIABLES: readonly string[] = [...FOLDERS, BUS];

/**
 * Those that this environment sets, for the programs the factory starts. Nothing on macOS. A folder counts only with its
 * full path, and the bus only with the address of a socket on this machine.
 */
export function sessionOf(env: Env, os: string = process.platform): Record<string, string> {
  if (os !== 'linux') return {};
  const given = FOLDERS.flatMap(name => (isAbsolute(env[name] ?? '') ? [[name, env[name]!]] : []));
  if (env[BUS]?.startsWith('unix:')) given.push([BUS, env[BUS]]);
  return Object.fromEntries(given);
}
