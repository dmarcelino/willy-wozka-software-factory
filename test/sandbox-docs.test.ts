import { expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shell } from '../src/cli/shell.ts';
import pins from '../pins.json';
import { parseExtras } from '../src/sandbox/extras.ts';
import { needsOf, registriesOf, TOOLS } from '../src/sandbox/presets.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { TICKET, ticketFactory } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const root = join(import.meta.dir, '..');
const doc = readFileSync(join(root, 'docs', 'sandboxes.md'), 'utf8');
const block = (language: string) => new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``).exec(doc)![1]!;

test('the example of a run works as written', async () => {
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, block('ts').replaceAll('../src/', `${root}/src/`));
  const { runOn } = (await import(file)) as { runOn: (...args: unknown[]) => Promise<boolean> };
  const at = await ticketFactory();
  const calls: string[][] = [];
  let code = 0;
  // In the place of Archon. The end-to-end tests use the real one.
  const archon = { run: async (args: string[]) => (calls.push(args), { code, stdout: '', stderr: 'it broke' }) };
  const example = () => runOn(at.options, archon, TICKET, 'Example', 'build', AUTHOR);
  expect(await example()).toBe(false);
  expect(calls).toEqual([['workflow', 'run', 'build', '--cwd', at.folder(), '--no-worktree']]);
  expect(existsSync(at.folder())).toBe(true);
  writeFileSync(join(at.upstream.dir, 'later.txt'), 'later');
  for (const args of [['add', '.'], ['commit', '-m', 'later']]) {
    Bun.spawnSync(['/usr/bin/git', '-c', 'user.name=Ana', '-c', 'user.email=ana@acme.example', ...args], { cwd: at.upstream.dir });
  }
  expect(await example()).toBe(true);
  code = 1;
  await expect(example()).rejects.toThrow('build failed: it broke');
});

test('the example of .wozka/sandbox.yaml passes the check', () => {
  expect(parseExtras(block('yaml'))).toMatchObject({
    sites: [
      { host: 'npm.acme.example', port: 443, access: 'read' },
      { host: 'api.staging.acme.example', port: 443, access: 'full' },
      { host: 'maven.acme.example', port: 443, access: 'read', internal: true },
    ],
    tools: [{ tool: 'node', version: '22' }, { tool: 'java', version: 'zulu-21' }],
  });
});

test('the registries, tools and version files of the code are in the doc', async () => {
  for (const { host } of registriesOf(['node', 'bun', 'python', 'java'])) expect(doc).toContain(`\`${host}\``);
  for (const tool of TOOLS) expect(doc.toLowerCase()).toContain(tool);
  const named = (files: Record<string, string>) =>
    needsOf({ names: new Map(Object.keys(files).map(name => [name, 'file' as const])), read: async (name: string) => files[name]! } as never).then(({ tools }) => Object.fromEntries(tools.map(({ tool, version }) => [tool, version])));
  expect(await named({ 'package.json': '{"packageManager":"pnpm@9.1.0"}', '.nvmrc': '20', '.node-version': '18' })).toEqual({ node: '20', pnpm: '9.1.0' });
  expect(await named({ 'pom.xml': '<project/>' })).toEqual({ java: pins.tools.java, maven: pins.tools.maven });
});

test('the options of wozka shell are in the doc', () => {
  for (const name of Object.keys(shell.options ?? {})) expect(doc).toContain(`\`--${name}\``);
  expect(shell.options?.port?.help).toContain('0.0.0.0');
});
