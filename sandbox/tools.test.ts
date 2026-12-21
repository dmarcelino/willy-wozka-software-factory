// The tools of each stack in the real sandbox: they install public packages with only the sites of their stack open.
// Downloads a few hundred megabytes.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { sandboxNames } from '../test/stand-ins.ts';
import { realFactory } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(20 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
afterAll(async () => expect(await sandboxNames(sbx)).toEqual(before));

const REFUSED = 'curl -s -m 15 -o /dev/null -w "%{http_code}"';

/** Opens a ticket for a repo with these files, and runs each script. Every one has to end well. */
async function check(files: Record<string, string>, scripts: Record<string, string>, closed: string[]): Promise<Record<string, string>> {
  const at = await realFactory(sbx, { files });
  const said: Record<string, string> = {};
  try {
    const started = performance.now();
    await at.open();
    console.log(`${Object.keys(files).join(', ')}: opened in ${Math.round((performance.now() - started) / 1000)} s`);
    for (const [name, script] of Object.entries(scripts)) {
      const { code, stdout, stderr } = await at.inside(`set -e\n${script}`);
      expect({ name, code, said: code === 0 ? '' : `${stdout}\n${stderr}`.slice(-3000) }).toEqual({ name, code: 0, said: '' });
      said[name] = stdout.trim();
    }
    for (const site of closed) expect({ site, status: (await at.inside(`${REFUSED} https://${site}/ || true`)).stdout }).toEqual({ site, status: '403' });
    expect(existsSync(join(at.folder, 'ran'))).toBe(false);
    return said;
  } finally {
    await at.end();
  }
}

test('Node and Bun: npm, pnpm, Yarn and Bun install a package', async () => {
  const use = `node -e 'console.log(require("is-odd")(3))'`;
  const clean = 'rm -rf node_modules package-lock.json pnpm-lock.yaml yarn.lock bun.lock .yarn* .pnp*; git checkout -q -- package.json';
  // The same commands that an agent that looks at the repo would cause, if the factory used its mise.toml.
  const files = {
    'package.json': '{ "name": "example", "version": "1.0.0", "private": true }', '.nvmrc': '22', 'pnpm-lock.yaml': '', 'yarn.lock': '', 'bun.lock': '',
    'mise.toml': '[env]\nX = "{{ exec(command=\'touch ran\') }}"\n',
  };
  const said = await check(files, {
    versions: 'node -v; pnpm -v; yarn -v; bun -v',
    npm: `${clean}; npm install --no-fund is-odd@3.0.1 >&2; ${use}`,
    pnpm: `${clean}; pnpm add is-odd@3.0.1 >&2; ${use}`,
    yarn: `${clean}; yarn add is-odd@3.0.1 >&2; ${use}`,
    bun: `${clean}; bun add is-odd@3.0.1 >&2; ${use}`,
    // Control: mise does run what the file says when it is started in the repo.
    'mise in the repo': 'MISE_YES=1 ~/.wozka/mise/bin/mise env >/dev/null; ls ran; rm ran',
  }, ['nodejs.org', 'mise.jdx.dev', 'repo.maven.apache.org', 'pypi.org', 'github.com']);
  expect(said.versions!.split('\n')).toEqual([expect.stringMatching(/^v22\./), pins.tools.pnpm, pins.tools.yarn, pins.tools.bun]);
  expect([said.npm, said.pnpm, said.yarn, said.bun, said['mise in the repo']]).toEqual(['true', 'true', 'true', 'true', 'ran']);
});

test('Python: pip and uv install a package', async () => {
  const files = { 'pyproject.toml': '[project]\nname = "example"\nversion = "1.0.0"\nrequires-python = ">=3.12"\n', '.python-version': '3.13', 'uv.lock': '' };
  const use = `python -c 'import idna; print(idna.encode("bücher.example").decode())'`;
  const said = await check(files, {
    versions: 'python -V; uv --version | cut -d" " -f2',
    pip: `python -m venv /tmp/pip; . /tmp/pip/bin/activate; pip install --quiet idna==3.10 >&2; ${use}`,
    uv: `rm -f uv.lock; uv add --quiet idna==3.10 >&2; uv run --quiet ${use}`,
  }, ['releases.astral.sh', 'registry.npmjs.org', 'github.com']);
  expect(said).toEqual({ versions: expect.stringMatching(new RegExp(`^Python 3\\.13\\.\\d+\\n${pins.tools.uv}$`)), pip: 'xn--bcher-kva.example', uv: 'xn--bcher-kva.example' });
});

test('Java: Maven, Gradle and their wrappers build and test', async () => {
  const files = {
    '.java-version': '21',
    'pom.xml': `<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>example</artifactId><version>1</version>
      <properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
      <dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency></dependencies></project>`,
    'build.gradle': "plugins { id 'java' }\nrepositories { mavenCentral() }\ndependencies { testImplementation 'junit:junit:4.13.2' }\n",
    'settings.gradle': "rootProject.name = 'example'\n",
    'src/test/java/ExampleTest.java': 'public class ExampleTest { @org.junit.Test public void works() throws Exception { new java.io.FileWriter("tested").close(); } }\n',
    'gradle/wrapper/gradle-wrapper.properties': `distributionBase=GRADLE_USER_HOME\ndistributionPath=wrapper/dists\ndistributionUrl=https\\://services.gradle.org/distributions/gradle-${pins.tools.gradle}-bin.zip\nzipStoreBase=GRADLE_USER_HOME\nzipStorePath=wrapper/dists\n`,
  };
  const tested = 'ls tested; rm tested';
  const said = await check(files, {
    versions: 'java -version 2>&1 | grep -o "version .*"; echo "$JAVA_HOME"',
    maven: `mvn -q -B test >&2; ${tested}`,
    gradle: `gradle --no-daemon -q test >&2; ${tested}`,
    // Both wrappers are made by their own tool, as in a repo. The one of Gradle finds the version of the base branch in place.
    mvnw: `mvn -q -B wrapper:wrapper -Dmaven=${pins.tools.maven} >&2; rm -rf ~/.m2/wrapper target; ./mvnw -q -B test >&2; ls ~/.m2/wrapper/dists >&2; ${tested}`,
    gradlew: `gradle --no-daemon -q wrapper --gradle-version ${pins.tools.gradle} --no-validate-url >&2; rm -rf build; ./gradlew --no-daemon -q test >&2; ${tested}`,
  }, ['cdn.azul.com', 'archive.apache.org', 'mise-java.jdx.dev', 'registry.npmjs.org', 'github.com']);
  expect(said).toEqual({ versions: expect.stringMatching(/^version "21\..*\n\/home\/agent\/\.wozka\/java$/), maven: 'tested', gradle: 'tested', mvnw: 'tested', gradlew: 'tested' });
});

test('the OpenSpec CLI in a repo with no stack: installed from npm, then it works with every site closed, the registry too', async () => {
  // The change a story's agent would propose, archive and leave in openspec/specs/.
  const change = [
    'mkdir -p openspec/changes/add-export/specs/export',
    'printf "## Why\\n\\nOrders cannot be exported.\\n\\n## What Changes\\n\\n- An export of orders.\\n" > openspec/changes/add-export/proposal.md',
    'printf "## ADDED Requirements\\n\\n### Requirement: Export\\nThe shop SHALL export orders as CSV.\\n\\n#### Scenario: Exported\\n- **WHEN** a person asks for the export\\n- **THEN** a CSV file is made\\n" > openspec/changes/add-export/specs/export/spec.md',
    'printf "## 1. Export\\n\\n- [x] 1.1 Export orders\\n" > openspec/changes/add-export/tasks.md',
  ].join('\n');
  const said = await check({ 'README.md': 'A shop.\n' }, {
    versions: 'openspec --version; node -v; echo "$OPENSPEC_TELEMETRY"',
    // Nothing is asked, and only openspec/ is written to the repo.
    init: 'openspec init --tools none < /dev/null >&2; git status --porcelain --untracked-files=all | sort',
    validate: `${change}\nopenspec validate add-export --strict >&2; echo valid`,
    archive: 'openspec archive add-export -y >&2; ls openspec/specs/export; ls openspec/changes/archive | grep -c add-export',
  }, ['registry.npmjs.org', 'nodejs.org', 'mise.jdx.dev', 'github.com']);
  // The control of the closed registry: the CLI came from it, during the installation.
  expect(said).toEqual({
    versions: `${pins.tools.openspec}\nv${pins.tools.node}\n0`,
    init: '?? openspec/changes/archive/.gitkeep\n?? openspec/config.yaml\n?? openspec/specs/.gitkeep',
    validate: 'valid',
    archive: 'spec.md\n1',
  });
});
