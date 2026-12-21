import { describe, expect, test } from 'bun:test';
import pins from '../pins.json';
import { describeExtras, EXTRAS_FILE, parseExtras, readExtras } from '../src/sandbox/extras.ts';
import { fingerprintOf, needsOf, registriesOf, type ToolVersion, withFactoryTools } from '../src/sandbox/presets.ts';
import { layoutOf } from '../src/layout.ts';
import { Clone, type FileKind, type RepoFiles } from '../src/worktree/clone.ts';
import { commit, commitRaw, newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';

/** A commit with these files. One that starts with `-> ` is a link. */
function repo(files: Record<string, string>): RepoFiles {
  const names = new Map(Object.entries(files).map(([name, text]): [string, FileKind] => [name, text.startsWith('-> ') ? 'link' : 'file']));
  return { names, read: async name => files[name]! };
}
const needs = (files: Record<string, string>, asked?: ToolVersion[]) => needsOf(repo(files), asked);
const versions = async (...args: Parameters<typeof needs>) => Object.fromEntries((await needs(...args)).tools.map(({ tool, version }) => [tool, version]));
const hosts = async (files: Record<string, string>) => registriesOf((await needs(files)).presets).map(({ host }) => host);

describe('presets', () => {
  test('Node', async () => {
    expect(await needs({ 'package.json': '{}' })).toEqual({
      presets: ['node'], tools: [{ tool: 'node', version: pins.tools.node, from: 'the version the factory uses by default' }], wrappers: [],
    });
    expect(await hosts({ 'package.json': '{}' })).toEqual(['registry.npmjs.org', 'registry.yarnpkg.com']);
  });

  test('two stacks, one of them in a subfolder', async () => {
    const files = { 'pom.xml': '<project/>', 'web/package.json': '{}' };
    expect((await needs(files)).presets).toEqual(['node', 'java']);
    expect(Object.keys(await versions(files))).toEqual(['node', 'java', 'maven']);
    expect(await hosts(files)).toEqual(expect.arrayContaining(['registry.npmjs.org', 'repo.maven.apache.org']));
  });

  test('none is recognised', async () => {
    expect(await needs({ 'README.md': 'x', 'src/package.json.txt': '' })).toEqual({ presets: [], tools: [], wrappers: [] });
    expect(registriesOf([])).toEqual([]);
  });

  test('files of packages do not count, and neither does a link', async () => {
    for (const name of ['node_modules/a/package.json', 'x/vendor/y/pom.xml', 'vendor/pyproject.toml']) expect((await needs({ [name]: '' })).presets).toEqual([]);
    expect((await needs({ 'package.json': '-> /etc/passwd' })).presets).toEqual([]);
  });

  test.each([
    ['pnpm-lock.yaml', 'pnpm', pins.tools.pnpm], ['yarn.lock', 'yarn', pins.tools.yarn], ['bun.lock', 'bun', pins.tools.bun], ['bun.lockb', 'bun', pins.tools.bun],
  ])('%s asks for %s', async (file, tool, version) => {
    expect(await versions({ 'package.json': '{}', [file]: '' })).toEqual({ node: pins.tools.node, [tool]: version });
  });

  test('Yarn with the settings of its later versions is one of those', async () => {
    expect(await versions({ 'package.json': '{}', 'yarn.lock': '', '.yarnrc.yml': '' })).toMatchObject({ yarn: pins.tools.yarnBerry });
  });

  test.each(['pyproject.toml', 'requirements.txt', 'uv.lock'])('Python by %s', async file => {
    expect(await versions({ [file]: '' })).toEqual({ python: pins.tools.python, uv: pins.tools.uv });
  });

  test.each(['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'])('Java by %s', async file => {
    expect(await versions({ [file]: '' })).toEqual({ java: `${pins.tools.java}`, gradle: pins.tools.gradle });
  });

  test('a wrapper brings its own Maven or Gradle', async () => {
    const properties = (url: string) => `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${url}\n`;
    expect(await versions({ 'pom.xml': '', mvnw: '' })).toEqual({ java: pins.tools.java });
    const { tools, wrappers } = await needs({
      'build.gradle': '', gradlew: '',
      'gradle/wrapper/gradle-wrapper.properties': properties('https\\://services.gradle.org/distributions/gradle-8.5-bin.zip'),
      'b/gradle/wrapper/gradle-wrapper.properties': properties('https\\://services.gradle.org/distributions/gradle-9.0.0-all.zip'),
      'c/gradle/wrapper/gradle-wrapper.properties': properties('https\\://gradle.acme.example/gradle-8.5-bin.zip'),
      'd/gradle/wrapper/gradle-wrapper.properties': properties('https\\://services.gradle.org/distributions/../x/gradle-8.5-bin.zip'),
    });
    expect(tools.map(({ tool }) => tool)).toEqual(['java']);
    expect(wrappers).toEqual([
      { version: '8.5', kind: 'bin', url: 'https://services.gradle.org/distributions/gradle-8.5-bin.zip' },
      { version: '9.0.0', kind: 'all', url: 'https://services.gradle.org/distributions/gradle-9.0.0-all.zip' },
    ]);
  });
});

describe('versions', () => {
  const pom = (text: string) => `<project>${text}</project>`;
  const engine = (node: string) => ({ 'package.json': JSON.stringify({ engines: { node } }) });
  const python = (range: string) => ({ 'pyproject.toml': `[project]\nrequires-python = "${range}"\n` });
  test.each([
    ['node', { '.nvmrc': '20' }, '20'],
    ['node', { '.nvmrc': '# ours\nv20.11.1 # and why\n' }, '20.11.1'],
    ['node', { '.nvmrc': 'lts/*' }, 'lts'],
    ['node', { '.nvmrc': 'lts/Iron\n' }, 'lts-iron'],
    ['node', { '.nvmrc': 'node' }, 'latest'],
    ['node', { '.node-version': '22.1' }, '22.1'],
    ['node', { '.tool-versions': 'java temurin-21\nnodejs 18.1.0 system # x\n' }, '18.1.0'],
    ['node', engine('20.x'), '20'],
    ['node', engine('^20.1.0'), '20'],
    ['node', engine('>=18 <21'), '20'],
    ['node', engine('20.11.1'), '20.11.1'],
    ['node', engine('~20.11'), '20.11'],
    ['node', engine('>=18'), pins.tools.node],
    ['node', engine('*'), pins.tools.node],
    ['node', engine('whatever'), pins.tools.node],
    ['node', engine('$(touch x)'), pins.tools.node],
    ['node', { 'package.json': 'not json' }, pins.tools.node],
    // The order between them.
    ['node', { '.nvmrc': '20', '.node-version': '21', '.tool-versions': 'node 22', ...engine('18.x') }, '20'],
    ['node', { '.node-version': '21', '.tool-versions': 'node 22', ...engine('18.x') }, '21'],
    ['node', { '.tool-versions': 'node 22', ...engine('18.x') }, '22'],
    ['pnpm', { 'package.json': '{"packageManager":"pnpm@9.1.0+sha512.abc"}' }, '9.1.0'],
    ['yarn', { 'package.json': '{"packageManager":"yarn@4.2.2"}' }, '4.2.2'],
    ['bun', { 'package.json': '{"packageManager":"bun@1.2.3"}', 'bun.lock': '' }, '1.2.3'],
    ['bun', { 'package.json': '{"packageManager":"bun@1.2.3"}', 'bun.lock': '', '.bun-version': '1.3.0' }, '1.3.0'],
    ['python', { '.python-version': '3.12\n3.11\n', 'uv.lock': '' }, '3.12'],
    ['python', { '.tool-versions': 'python 3.11.4', 'uv.lock': '' }, '3.11.4'],
    ['python', python('>=3.10'), pins.tools.python],
    ['python', python('>=3.10,<3.13'), '3.12'],
    ['python', python('~=3.10'), pins.tools.python],
    ['python', python('~=3.10.2'), '3.10'],
    ['python', python('==3.11.*'), '3.11'],
    ['python', python('==3.11.4'), '3.11.4'],
    ['python', python('!=3.14.*'), '3.13'],
    ['python', python('something'), pins.tools.python],
    ['java', { '.java-version': '17', 'pom.xml': '' }, 'zulu-17'],
    ['java', { '.java-version': '1.8', 'pom.xml': '' }, 'zulu-8'],
    ['java', { '.java-version': 'openjdk64-11.0.2', 'pom.xml': '' }, 'zulu-11.0.2'],
    ['java', { '.sdkmanrc': '# x\njava=21.0.2-tem\n', 'pom.xml': '' }, 'zulu-21.0.2'],
    ['java', { '.sdkmanrc': 'java=21.0.2-amzn', 'pom.xml': '' }, 'corretto-21.0.2'],
    ['java', { '.tool-versions': 'java temurin-21.0.2+13.0.LTS', 'pom.xml': '' }, 'zulu-21.0.2'],
    ['maven', { '.sdkmanrc': 'maven=3.9.6', 'pom.xml': '' }, '3.9.6'],
    ['gradle', { '.tool-versions': 'gradle 8.5', 'build.gradle': '' }, '8.5'],
    ['java', { 'pom.xml': pom('<maven.compiler.release>21</maven.compiler.release><java.version>17</java.version>') }, 'zulu-21'],
    ['java', { 'pom.xml': pom('<java.version>17</java.version>') }, 'zulu-17'],
    ['java', { 'pom.xml': pom('<maven.compiler.source>1.8</maven.compiler.source>') }, 'zulu-8'],
    ['java', { 'pom.xml': pom('<plugin><artifactId>maven-compiler-plugin</artifactId><configuration><release>17</release></configuration></plugin>') }, 'zulu-17'],
    ['java', { 'pom.xml': pom('<!-- <java.version>8</java.version> --><release>5</release><java.version>${x}</java.version>') }, pins.tools.java],
    ['java', { '.java-version': '21', 'pom.xml': pom('<java.version>17</java.version>') }, 'zulu-21'],
  ] as [string, Record<string, string>, string][])('%s from %j is %s', async (tool, files, version) => {
    expect((await versions({ 'package.json': '{}', ...files }))[tool]).toBe(version);
  });

  test.each([
    ['.nvmrc', '20; touch /tmp/x'], ['.nvmrc', '--help'], ['.nvmrc', '../../x'], ['.nvmrc', ''], ['.nvmrc', 'lts/$(id)'], ['.node-version', 'system'],
    ['.tool-versions', 'node ref:main'], ['.tool-versions', 'node path:/tmp'], ['.python-version', 'pypy3.10'], ['.python-version', '2.7'],
    ['.java-version', 'graalvm-21'], ['.java-version', '-21'], ['.sdkmanrc', 'java=21.0.2-graal'], ['.sdkmanrc', 'maven=--version'], ['.bun-version', 'canary'],
  ])('%s with %j is refused, and named', async (file, text) => {
    const refused = needs({ 'package.json': '{}', 'bun.lock': '', 'pom.xml': '', 'uv.lock': '', [file]: text });
    await expect(refused).rejects.toThrow(`${file} on the base branch should hold a version`);
  });

  test('"packageManager" that is none is refused', async () => {
    for (const packageManager of ['pnpm@latest; id', 'other@1.0.0', 'pnpm', 5]) await expect(needs({ 'package.json': JSON.stringify({ packageManager }) })).rejects.toThrow('packageManager');
    expect(await versions({ 'package.json': '{"packageManager":"npm@10.1.0"}' })).toEqual({ node: pins.tools.node });
  });

  test('a version file that is a link is refused', async () => {
    await expect(needs({ 'package.json': '{}', '.nvmrc': '-> /etc/passwd' })).rejects.toThrow('.nvmrc on the base branch is a link');
  });

  test('only files in the root count', async () => {
    expect(await versions({ 'package.json': '{}', 'web/.nvmrc': '18' })).toEqual({ node: pins.tools.node });
  });

  test('what the approved file asks for wins, and can add a stack', async () => {
    const asked: ToolVersion[] = [{ tool: 'node', version: '22', from: EXTRAS_FILE }, { tool: 'maven', version: '3.8.8', from: EXTRAS_FILE }];
    const { presets, tools } = await needs({ 'package.json': '{}', '.nvmrc': '20' }, asked);
    expect(presets).toEqual(['node', 'java']);
    expect(tools.map(({ tool, version }) => `${tool} ${version}`)).toEqual(['node 22', `java ${pins.tools.java}`, 'maven 3.8.8']);
  });

  test('the fingerprint changes with a tool, a version, a wrapper and the recipe, and with nothing else', async () => {
    const of = async (files: Record<string, string>, recipe = 'a') => fingerprintOf(await needs(files), recipe);
    const base = await of({ 'package.json': '{}' });
    expect(await of({ 'package.json': '{}', 'README.md': 'x', '.node-version': pins.tools.node })).toBe(base);
    const others = [await of({ 'package.json': '{}', '.nvmrc': '20' }), await of({ 'package.json': '{}', 'bun.lock': '' }), await of({ 'package.json': '{}' }, 'b')];
    expect(new Set([base, ...others]).size).toBe(4);
  });
});

describe("the factory's tools", () => {
  const listed = async (files: Record<string, string>) => withFactoryTools(await needs(files)).tools.map(({ tool, version }) => `${tool} ${version}`);

  test('a Java repo gets the OpenSpec CLI last, with Node, and no registry for the agents', async () => {
    expect(await listed({ 'pom.xml': '' })).toEqual([`java ${pins.tools.java}`, `maven ${pins.tools.maven}`, `node ${pins.tools.node}`, `openspec ${pins.tools.openspec}`]);
    expect(withFactoryTools(await needs({ 'pom.xml': '' })).presets).toEqual(['java']);
  });

  test("a Node repo's own version is kept, and Node is not installed twice", async () => {
    expect(await listed({ 'package.json': '{}', '.nvmrc': '20' })).toEqual(['node 20', `openspec ${pins.tools.openspec}`]);
  });

  test('a repo with nothing gets them too', async () => {
    expect(await listed({ 'README.md': 'x' })).toEqual([`node ${pins.tools.node}`, `openspec ${pins.tools.openspec}`]);
  });

  test('another version of the CLI changes the fingerprint', async () => {
    const of = async () => fingerprintOf(withFactoryTools(await needs({ 'pom.xml': '' })), 'a');
    const before = await of();
    const pinned = pins.tools.openspec;
    pins.tools.openspec = '99.0.1';
    try {
      expect(await of()).not.toBe(before);
    } finally {
      pins.tools.openspec = pinned;
    }
  });

  test('.wozka/sandbox.yaml cannot ask for the CLI', () => {
    expect(() => parseExtras('tools:\n  openspec: "1.0.0"\n')).toThrow('"openspec" is not a tool the factory can install');
  });
});

describe('.wozka/sandbox.yaml', () => {
  test('sites and tools', () => {
    expect(parseExtras(`
sites:
  - npm.acme.example
  - host: API.staging.acme.example
    access: full
  - host: maven.acme.example:8443
    internal: true
tools:
  node: "22"
  java: 21
`)).toEqual({
      sites: [
        { host: 'npm.acme.example', port: 443, access: 'read' },
        { host: 'api.staging.acme.example', port: 443, access: 'full' },
        { host: 'maven.acme.example', port: 8443, access: 'read', internal: true },
      ],
      tools: [{ tool: 'node', version: '22', from: EXTRAS_FILE }, { tool: 'java', version: 'zulu-21', from: EXTRAS_FILE }],
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(parseExtras('')).toMatchObject({ sites: [], tools: [] });
  });

  test('sites with full access are shown first', () => {
    const text = describeExtras(parseExtras('sites: [a.acme.example, {host: b.acme.example, access: full}]\ntools: {node: "22"}'));
    expect(text).toBe('Sites:\n  b.acme.example: FULL ACCESS. An agent can send code and data there\n  a.acme.example: for reading\nTools:\n  node 22');
  });

  test.each([
    ['secrets:\n  - NPM_TOKEN', '"secrets" is not a setting (line 1)'],
    ['sites:\n  - a.acme.example\n  - "*.acme.example"', '"*.acme.example" is not the full name of one site. Patterns and addresses are not possible (line 3)'],
    ['sites: ["**"]', 'is not the full name'],
    ['sites: [10.0.0.1]', 'is not the full name'],
    ['sites: ["[::1]"]', 'is not the full name'],
    ['sites: ["https://a.acme.example/"]', 'is not the full name'],
    ['sites: ["a.acme.example,b.acme.example"]', 'is not the full name'],
    ['sites: ["a.acme.example:0"]', 'is not a port'],
    ['sites: ["a.acme.example:70000"]', 'is not a port'],
    ['sites: ["a.acme.example\\n"]', 'is not the full name'],
    ['sites: [intranet]', 'is not the full name'],
    ['sites: [app.localhost]', 'is this machine'],
    ['sites: [host.docker.internal]', 'is this machine'],
    ['sites: [mcp-proxy.anthropic.com]', 'belongs to Claude'],
    ['sites: [{host: a.acme.example, methods: [PUT]}]', '"methods" is not a setting of a site'],
    ['sites: [{host: a.acme.example, access: write}]', '"read" or "full"'],
    ['sites: [{host: a.acme.example, internal: "no"}]', 'true or false'],
    ['sites: [{access: full}]', 'have a "host"'],
    ['sites: a.acme.example', 'has to be a list'],
    ['sites: [5]', 'has to hold settings'],
    ['sites: []\nsites: [a.acme.example]', '"sites" is there twice'],
    [`sites: [${Array(51).fill('a.acme.example').join(', ')}]`, 'more than 50'],
    ['tools: {ruby: "3"}', '"ruby" is not a tool'],
    ['tools: {node: 1.20}', 'in quotes'],
    ['tools: {node: "20 && id"}', 'is not a version of node'],
    ['tools: [node]', 'has to hold settings'],
    ['- a.acme.example', 'has to hold settings'],
    ['sites: [', 'cannot be used'],
  ])('%j is refused', (text, message) => {
    expect(() => parseExtras(text)).toThrow(message);
    expect(() => parseExtras(text)).toThrow(EXTRAS_FILE);
  });

  test('anchors that would grow very large are refused at once', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]', ...Array.from({ length: 12 }, (_, i) => `a${i + 1}: &a${i + 1} [${Array(10).fill(`*a${i}`).join(', ')}]`), 'sites: *a12'];
    const started = performance.now();
    expect(() => parseExtras(lines.join('\n'))).toThrow(EXTRAS_FILE);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('is read as a file of the commit: no link, no other writing of its name, and no large one', async () => {
    const upstream = await newUpstream({ 'README.md': 'x', [EXTRAS_FILE]: 'sites: [a.acme.example]\n' });
    const layout = layoutOf(tempDir());
    const at = async () => {
      const options = { remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/', protocol: 'file' as const }) };
      return await Clone.use(layout, 'github.com/acme/webshop', options, async clone => {
        await clone.fetch('main');
        return await Clone.reader(layout, 'github.com/acme/webshop').files(await clone.fetched('main'));
      });
    };
    const extras = (await readExtras(await at()))!;
    expect(extras.sites).toEqual([{ host: 'a.acme.example', port: 443, access: 'read' }]);
    expect(extras.sha256).toBe(new Bun.CryptoHasher('sha256').update('sites: [a.acme.example]\n').digest('hex'));
    await commit(upstream.dir, { [EXTRAS_FILE]: `# ${'x'.repeat(70_000)}\n` });
    await expect(at().then(readExtras)).rejects.toThrow('larger than 64 kB');
    await commitRaw(upstream.dir, { '.Wozka/Sandbox.yaml': 'sites: []\n' });
    await expect(at().then(readExtras)).rejects.toThrow('.Wozka/Sandbox.yaml');
    expect(await readExtras(repo({ 'README.md': 'x' }))).toBeUndefined();
    await expect(readExtras(repo({ [EXTRAS_FILE]: '-> /etc/hosts' }))).rejects.toThrow('a link');
  });
});
