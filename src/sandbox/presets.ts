import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import pins from '../../pins.json';
import type { RepoFiles } from '../worktree/clone.ts';
import type { Site } from './sites.ts';

/** The stacks the factory knows, with the registries to read packages from. */
const REGISTRIES = {
  node: ['registry.npmjs.org', 'registry.yarnpkg.com'],
  bun: ['registry.npmjs.org', 'registry.yarnpkg.com'],
  python: ['pypi.org', 'files.pythonhosted.org'],
  java: ['repo.maven.apache.org', 'repo1.maven.org', 'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'services.gradle.org'],
} as const;
export type Preset = keyof typeof REGISTRIES;
export const PRESETS = Object.keys(REGISTRIES) as Preset[];

/** The sites of every preset. No credential that a developer can store in sbx is for one of them. */
export const REGISTRY_HOSTS: readonly string[] = [...new Set(Object.values(REGISTRIES).flat())];

/** What can be installed, in the order in which it is. Each belongs to a stack. */
const STACK_OF = {
  node: 'node', pnpm: 'node', yarn: 'node', bun: 'bun', uv: 'python', python: 'python', java: 'java', maven: 'java', gradle: 'java',
} as const satisfies Record<string, Preset>;
export type StackTool = keyof typeof STACK_OF;
/** The tools of a repo's stack, which `.wozka/sandbox.yaml` can ask for. */
export const TOOLS = Object.keys(STACK_OF) as StackTool[];
/** The factory's own tools, in every sandbox for work in the version of its release: the OpenSpec CLI, for stories. */
export const FACTORY_TOOLS = ['openspec'] as const;
export type Tool = StackTool | (typeof FACTORY_TOOLS)[number];

export interface ToolVersion {
  tool: Tool;
  version: string;
  /** The file that asks for it, for messages. */
  from: string;
}

/** A Gradle that a wrapper in the repo looks for. */
export interface GradleArchive {
  version: string;
  kind: 'bin' | 'all';
  /** As the wrapper has it. The place it looks in depends on this text. */
  url: string;
}

export interface Needs {
  presets: Preset[];
  tools: ToolVersion[];
  wrappers: GradleArchive[];
}

/** Where the version of a tool comes from when no file of the repo names one. */
export const DEFAULT_FROM = 'the version the factory uses by default';
const FILE_LIMIT = 1_000_000;

/** What a repo needs, from the files of its base branch. `asked` comes from the approved `.wozka/sandbox.yaml` and wins. */
export async function needsOf(files: RepoFiles, asked: readonly ToolVersion[] = []): Promise<Needs> {
  const found = [...files.names].filter(([name, kind]) => kind === 'file' && !/(^|\/)(node_modules|vendor)\//.test(name)).map(([name]) => name);
  const has = (...names: string[]) => found.some(name => names.includes(posix.basename(name)));
  const root = new Root(files);

  const presets = new Set<Preset>(asked.flatMap(({ tool }) => (tool in STACK_OF ? [STACK_OF[tool as StackTool]] : [])));
  if (has('package.json')) presets.add('node');
  if (has('bun.lock', 'bun.lockb')) presets.add('bun');
  if (has('pyproject.toml', 'requirements.txt', 'uv.lock')) presets.add('python');
  const gradle = has('build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts');
  if (has('pom.xml') || gradle) presets.add('java');
  // These three come from npm.
  if (presets.has('bun')) presets.add('node');

  const tools = new Map<Tool, ToolVersion>();
  const add = (tool: Tool, version: Found | undefined, fallback: string = pins.tools[tool]) =>
    tools.set(tool, { tool, ...(version ?? { version: fallback, from: DEFAULT_FROM }) });

  const manager = presets.has('node') ? await root.packageManager() : undefined;
  if (presets.has('node')) {
    add('node', await root.named('node'));
    if (manager?.tool === 'pnpm' || has('pnpm-lock.yaml')) add('pnpm', await root.named('pnpm'));
    if (manager?.tool === 'yarn' || has('yarn.lock')) add('yarn', await root.named('yarn'), has('.yarnrc.yml') ? pins.tools.yarnBerry : pins.tools.yarn);
  }
  if (presets.has('bun')) add('bun', await root.named('bun'));
  if (presets.has('python')) {
    add('python', await root.named('python'));
    add('uv', await root.named('uv'));
  }
  if (presets.has('java')) {
    add('java', await root.named('java'));
    if (has('pom.xml') && !has('mvnw')) add('maven', await root.named('maven'));
    if (gradle && !has('gradlew')) add('gradle', await root.named('gradle'));
  }
  for (const wish of asked) tools.set(wish.tool, wish);

  return {
    presets: PRESETS.filter(preset => presets.has(preset)),
    tools: TOOLS.flatMap(tool => tools.get(tool) ?? []),
    wrappers: presets.has('java') ? await wrappersOf(files, found) : [],
  };
}

/** The version of a tool that the files in the root of a repo name, also when the repo itself does not use that tool. */
export async function namedVersion(files: RepoFiles, tool: StackTool): Promise<Omit<ToolVersion, 'tool'> | undefined> {
  return await new Root(files).named(tool);
}

/**
 * What every sandbox for work needs besides the repo's stack: the factory's tools, last, with Node when the stack brings
 * none. They open no registry for the agents: only their sites for installing are open, during the installation.
 */
export function withFactoryTools(needs: Needs): Needs {
  const node: ToolVersion[] = needs.tools.some(({ tool }) => tool === 'node') ? [] : [{ tool: 'node', version: pins.tools.node, from: 'the OpenSpec CLI of the factory' }];
  return { ...needs, tools: [...needs.tools, ...node, ...FACTORY_TOOLS.map(tool => ({ tool, version: pins.tools[tool], from: "the factory's release" }))] };
}

export function registriesOf(presets: readonly Preset[]): Site[] {
  return [...new Set(presets.flatMap(preset => [...REGISTRIES[preset]]))].map(host => ({ host, port: 443, access: 'read' }));
}

/** Changes whenever a sandbox has to be made again for other tools. `recipe` is what else it is made from. */
export function fingerprintOf({ tools, wrappers }: Needs, recipe: unknown): string {
  const parts = [recipe, tools.map(({ tool, version }) => [tool, version]), wrappers.map(({ url }) => url)];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** A version as the tool's own installer takes it, or undefined for text that is none. */
type Reader = (text: string) => string | undefined;
type Found = Omit<ToolVersion, 'tool'>;

const DIGITS = /^\d{1,9}(\.\d{1,9}){0,3}$/;
const plainVersion: Reader = text => (/^\d{1,9}(\.\d{1,9}){0,3}(-[0-9A-Za-z]{1,20}(\.[0-9A-Za-z]{1,20})*)?$/.test(text) || text === 'latest' ? text : undefined);
const nodeVersion: Reader = text => {
  if (['node', 'stable', 'current', 'latest'].includes(text)) return 'latest';
  if (text === 'lts/*' || text === 'lts') return 'lts';
  const name = /^lts[/-]([A-Za-z]{1,20})$/.exec(text)?.[1];
  if (name !== undefined) return `lts-${name.toLowerCase()}`;
  const number = text.replace(/^v/, '');
  return DIGITS.test(number) ? number : undefined;
};
const pythonVersion: Reader = text => {
  const number = text.replace(/^(cpython|python)[-@]/, '');
  return DIGITS.test(number) && number.startsWith('3') ? number : undefined;
};

/** Builds of OpenJDK. Most of their makers publish them only on GitHub, so another build of the same version is taken. */
const OPENJDK = ['temurin', 'adoptopenjdk', 'adopt', 'openjdk', 'openjdk64', 'zulu', 'liberica', 'microsoft', 'oracle', 'sapmachine', 'java'];
/** The same makers in the files of SDKMAN. */
const SDKMAN: Readonly<Record<string, string>> = {
  tem: 'temurin', zulu: 'zulu', open: 'openjdk', librca: 'liberica', ms: 'microsoft', oracle: 'oracle', sapmchn: 'sapmachine', amzn: 'corretto',
};
const javaVersion: Reader = text => {
  const [, maker = 'openjdk', number] = /^(?:([a-z]+\d*)-)?(\d{1,4}(?:\.\d{1,9}){0,5})(?:[+_][0-9A-Za-z.+_-]{1,40})?$/.exec(text) ?? [];
  if (number === undefined || (maker !== 'corretto' && !OPENJDK.includes(maker))) return undefined;
  return `${maker === 'corretto' ? 'corretto' : 'zulu'}-${number.replace(/^1\.(?=\d)/, '')}`;
};

/** The version of a tool in the form the rest takes it, for what `.wozka/sandbox.yaml` asks for. */
export function checkedVersion(tool: Tool, text: string): string | undefined {
  const own: Partial<Record<Tool, Reader>> = { node: nodeVersion, python: pythonVersion, java: javaVersion };
  return (own[tool] ?? plainVersion)(text);
}

/** Reads the files in the root of a repo that say which version it wants. */
class Root {
  constructor(private readonly files: RepoFiles) {}

  private async text(name: string): Promise<string | undefined> {
    const kind = this.files.names.get(name);
    if (kind === undefined) return undefined;
    if (kind !== 'file') throw new Error(`${name} on the base branch is a ${kind}, so the version in it was not read`);
    return await this.files.read(name, FILE_LIMIT);
  }

  async named(tool: StackTool): Promise<Found | undefined> {
    const managed = async (): Promise<Found | undefined> => {
      const manager = await this.packageManager();
      return manager?.tool === tool ? { version: manager.version, from: manager.from } : undefined;
    };
    switch (tool) {
      case 'node':
        return (await this.first([['.nvmrc', nodeVersion], ['.node-version', nodeVersion]], 'node', nodeVersion)) ?? (await this.nodeEngine());
      case 'pnpm':
      case 'yarn':
        return (await managed()) ?? (await this.tool(tool, plainVersion));
      case 'bun':
        return (await this.first([['.bun-version', plainVersion]], 'bun', plainVersion)) ?? (await managed());
      case 'python':
        return (await this.first([['.python-version', pythonVersion]], 'python', pythonVersion)) ?? (await this.requiredPython());
      case 'java':
        return (await this.first([['.java-version', javaVersion]], 'java', javaVersion)) ?? (await this.compilerRelease());
      default:
        return await this.tool(tool, plainVersion);
    }
  }

  /** The version in the first of these files, and then in those that hold several tools. */
  async first(own: readonly [string, Reader][], tool: StackTool, reader: Reader): Promise<Found | undefined> {
    for (const [name, read] of own) {
      const text = await this.text(name);
      if (text === undefined) continue;
      const lines = text.split('\n').map(line => line.replace(/#.*/, '').trim()).filter(line => line !== '');
      return versionIn(name, lines[0] ?? '', read);
    }
    return await this.tool(tool, reader);
  }

  /** From `.sdkmanrc` for the tools of Java, and from `.tool-versions`. */
  async tool(tool: StackTool, reader: Reader): Promise<Found | undefined> {
    if (STACK_OF[tool] === 'java') {
      const value = new RegExp(`^\\s*${tool}\\s*=\\s*(\\S+)`, 'm').exec((await this.text('.sdkmanrc')) ?? '')?.[1];
      if (value !== undefined) return versionIn('.sdkmanrc', tool === 'java' ? fromSdkman(value) : value, reader);
    }
    const names = tool === 'node' ? ['node', 'nodejs'] : [tool];
    for (const line of ((await this.text('.tool-versions')) ?? '').split('\n')) {
      const [name = '', value = ''] = line.replace(/#.*/, '').trim().split(/\s+/);
      if (names.includes(name)) return versionIn('.tool-versions', value, reader);
    }
    return undefined;
  }

  /** The content of `package.json`. One that cannot be read can be what the ticket is about, so it is no error. */
  private async packageJson(): Promise<Record<string, unknown>> {
    if (this.files.names.get('package.json') !== 'file') return {};
    try {
      const content: unknown = JSON.parse((await this.text('package.json')) ?? '{}');
      return typeof content === 'object' && content !== null ? (content as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  async packageManager(): Promise<ToolVersion | undefined> {
    const { packageManager } = await this.packageJson();
    if (packageManager === undefined) return undefined;
    const from = '"packageManager" in package.json';
    const [, name, version = ''] = /^(npm|pnpm|yarn|bun)@([^+]*)(?:\+.*)?$/s.exec(String(packageManager)) ?? [];
    if (name === undefined) throw notAVersion(from, String(packageManager));
    // npm comes with Node.
    return name === 'npm' ? undefined : { tool: name as Tool, ...versionIn(from, version, plainVersion) };
  }

  /** The default version when it fits, else the latest major that does, else the one version that is named. */
  async nodeEngine(): Promise<Found | undefined> {
    const { engines } = await this.packageJson();
    const range = typeof engines === 'object' && engines !== null ? (engines as Record<string, unknown>).node : undefined;
    if (typeof range !== 'string' || range.length > 100) return undefined;
    const from = '"engines" in package.json';
    const fits = (version: string) => Bun.semver.satisfies(version, range);
    const major = Number(pins.tools.node.split('.')[0]);
    if (fits(pins.tools.node)) return undefined;
    for (let candidate = major; candidate >= 10; candidate--) if (fits(`${candidate}.999.999`)) return { version: String(candidate), from };
    const one = /^[~=^v\s]*(\d{1,9}(?:\.\d{1,9}){0,2})(?:\.[x*])?$/.exec(range.trim())?.[1];
    return one === undefined ? undefined : { version: one, from };
  }

  async requiredPython(): Promise<Found | undefined> {
    if (this.files.names.get('pyproject.toml') !== 'file') return undefined;
    let range: unknown;
    try {
      const { project } = Bun.TOML.parse((await this.text('pyproject.toml')) ?? '') as { project?: Record<string, unknown> };
      range = project?.['requires-python'];
    } catch {
      return undefined;
    }
    if (typeof range !== 'string' || range.length > 100) return undefined;
    const from = '"requires-python" in pyproject.toml';
    const exact = /^\s*={2,3}\s*(\d{1,9}(?:\.\d{1,9}){1,2})\s*$/.exec(range)?.[1];
    if (exact !== undefined) return { version: exact, from };
    const [major, minor] = pins.tools.python.split('.').map(Number) as [number, number];
    for (let candidate = minor; candidate >= 8; candidate--) {
      const fits = fitsPython([major, candidate, 999], range);
      if (fits === undefined) return undefined;
      if (fits) return candidate === minor ? undefined : { version: `${major}.${candidate}`, from };
    }
    return undefined;
  }

  async compilerRelease(): Promise<Found | undefined> {
    if (this.files.names.get('pom.xml') !== 'file') return undefined;
    const text = ((await this.text('pom.xml')) ?? '').replace(/<!--[\s\S]*?-->/g, '');
    const plugin = /<artifactId>\s*maven-compiler-plugin\s*<\/artifactId>([\s\S]*?)<\/plugin>/.exec(text)?.[1] ?? '';
    const number = (name: string, within = text) => new RegExp(`<${name}>\\s*(?:1\\.)?(\\d{1,2})\\s*</${name}>`).exec(within)?.[1];
    const found = number('maven\\.compiler\\.release') ?? number('release', plugin) ?? number('java\\.version') ?? number('maven\\.compiler\\.source') ?? number('source', plugin);
    return found === undefined ? undefined : versionIn('pom.xml', found, javaVersion);
  }
}

function versionIn(from: string, text: string, reader: Reader): Found {
  const version = reader(text);
  if (version === undefined) throw notAVersion(from, text);
  return { version, from };
}

function notAVersion(from: string, text: string): Error {
  return new Error(`${from} on the base branch should hold a version the factory can install, and holds ${JSON.stringify(text.slice(0, 60))}. No sandbox was made.`);
}

/** `21.0.2-tem` as `temurin-21.0.2`. */
function fromSdkman(value: string): string {
  const [, number, maker] = /^([0-9.]+)-([a-z]+)$/.exec(value) ?? [];
  if (number === undefined) return value;
  return `${SDKMAN[maker!] ?? maker}-${number}`;
}

/** Whether a version of Python is in a range such as `>=3.10,<3.13`. Undefined when the range has another form. */
function fitsPython(version: readonly number[], range: string): boolean | undefined {
  let fits = true;
  for (const part of range.split(',')) {
    const [, operator, number, any] = /^\s*(>=|<=|==|!=|~=|>|<)\s*(\d{1,9}(?:\.\d{1,9}){0,2})(\.\*)?\s*$/.exec(part) ?? [];
    if (operator === undefined) return undefined;
    const wanted = number!.split('.').map(Number);
    const compare = (length = 3) => {
      for (let i = 0; i < length; i++) if ((version[i] ?? 0) !== (wanted[i] ?? 0)) return (version[i] ?? 0) - (wanted[i] ?? 0);
      return 0;
    };
    const same = compare(any === undefined ? 3 : wanted.length) === 0;
    fits &&= {
      '>=': compare() >= 0, '<=': compare() <= 0, '>': compare() > 0, '<': compare() < 0,
      '==': same, '!=': !same, '~=': compare() >= 0 && compare(wanted.length - 1) === 0,
    }[operator]!;
  }
  return fits;
}

const WRAPPER = 'gradle/wrapper/gradle-wrapper.properties';

async function wrappersOf(files: RepoFiles, found: readonly string[]): Promise<GradleArchive[]> {
  const archives = new Map<string, GradleArchive>();
  for (const name of found.filter(name => name === WRAPPER || name.endsWith(`/${WRAPPER}`)).slice(0, 20)) {
    const line = /^\s*distributionUrl\s*[=:]\s*(\S+)/m.exec(await files.read(name, FILE_LIMIT))?.[1] ?? '';
    const url = line.replace(/\\(.)/g, '$1');
    // Another address is not Gradle's own. The wrapper can use that one only when its site is approved.
    const [, version, kind] = /^https:\/\/services\.gradle\.org\/distributions\/gradle-(\d{1,4}(?:\.\d{1,4}){1,3}(?:-(?:rc|milestone)-\d{1,3})?)-(bin|all)\.zip$/.exec(url) ?? [];
    if (version !== undefined) archives.set(url, { version, kind: kind as 'bin' | 'all', url });
  }
  return [...archives.values()].sort((a, b) => (a.url < b.url ? -1 : 1));
}
