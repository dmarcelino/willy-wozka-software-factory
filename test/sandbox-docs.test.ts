import { expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { approvals } from '../src/cli/approvals.ts';
import { approve } from '../src/cli/approve.ts';
import { helpOf } from '../src/cli/command.ts';
import { hostStep } from '../src/cli/host-step.ts';
import { revoke } from '../src/cli/revoke.ts';
import { shell } from '../src/cli/shell.ts';
import pins from '../pins.json';
import { INSTRUCTION_FILES } from '../src/pull/instructions.ts';
import { parseExtras } from '../src/sandbox/extras.ts';
import { needsOf, registriesOf, TOOLS } from '../src/sandbox/presets.ts';
import { inTerminal } from './terminal.ts';
import { openSites, REPO, ticketFactory } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const root = join(import.meta.dir, '..');
const doc = readFileSync(join(root, 'docs', 'sandboxes.md'), 'utf8');
const block = (language: string) => new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``).exec(doc)![1]!;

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

test('the example of .wozka/sandbox.yaml gives a sandbox after the command in the doc', async () => {
  const at = await ticketFactory({ files: { '.wozka/sandbox.yaml': block('yaml').replace(/^tools:[\s\S]*/m, '') } });
  await expect(at.open()).rejects.toThrow('npm.acme.example: for reading');
  const command = /```bash\n(wozka approve .*)\n```/.exec(doc)![1]!.split(' ').slice(1);
  const open = inTerminal([process.execPath, '--no-env-file', join(import.meta.dir, 'approve-main.ts'), ...command], '/', {
    HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, WOZKA_TEST_UPSTREAM: at.upstream.url, PATH: '/usr/bin:/bin', TERM: 'dumb',
  });
  await open.until('Do you approve this?');
  open.type('yes');
  expect((await open.ended).code).toBe(0);
  await at.open();
  expect(await openSites(at)).toContain('npm.acme.example');
});

test('the commands for approvals are in the README and the doc as their help has them', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  for (const { name } of [approve, approvals, revoke]) for (const text of [readme, doc]) expect(text).toContain(`\`wozka ${name}`);
  for (const name of Object.keys(approve.options ?? {})) expect(doc).toContain(`\`--${name}\``);
  // The examples in the help are the ones of the docs.
  for (const { arguments: [what] = [] } of [approve, approvals, revoke]) expect(what!.help).toContain(REPO);
});

test('the options of `wozka host-step` are in the table of the steps as its help has them', () => {
  for (const name of Object.keys(hostStep.options ?? {})) expect(doc).toContain(`--${name}`);
  expect(doc).toContain('| `commit --spec`, with either |');
  expect(helpOf(hostStep)).toContain('--spec');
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

test('the instruction files of a pull request in the doc are those of the code', () => {
  const section = doc.slice(doc.indexOf('### Instruction files of a pull request'));
  const listed = section.slice(0, section.indexOf('\n\n', section.indexOf('- `AGENTS.md`')));
  const named = [...listed.matchAll(/`([^`]+)`/g)].map(([, name]) => name);
  expect(named).toEqual([...INSTRUCTION_FILES.anyFolder, ...INSTRUCTION_FILES.root]);
  expect(section).toContain('Not covered:** `wozka shell`');
});
