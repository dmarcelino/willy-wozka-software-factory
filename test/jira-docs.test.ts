import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectAt, readMachineConfig } from '../src/config/machine.ts';
import { CLAIM_WAIT_MS } from '../src/jira/required.ts';
import { jiraTokenCommand, replaceJiraCommand, SCOPES } from '../src/jira/token.ts';
import { tempDir } from './helpers.ts';
import { writeConfig } from './ticket-at-jira.ts';

const root = join(import.meta.dir, '..');
const doc = readFileSync(join(root, 'docs', 'jira.md'), 'utf8');

test('the command for a token is the one of the code', () => {
  expect(doc).toContain(`\`\`\`bash\n${jiraTokenCommand('acme.atlassian.net')}\n\`\`\``);
  // Anything behind `-w` would be taken for the token.
  expect(replaceJiraCommand('acme.atlassian.net')).toBe(jiraTokenCommand('acme.atlassian.net').replace(' -w', ' -U -w'));
});

test('it names the scopes of the code, and no other', () => {
  expect([...doc.matchAll(/^ {3}- `((?:read|write)[^`]*)`/gm)].map(([, scope]) => scope!).sort()).toEqual([...SCOPES].sort());
  expect(new Set(doc.match(/\b(?:read|write|manage|delete):[a-z-]+/g))).toEqual(new Set(SCOPES));
});

test('the example is a valid configuration, with two repos and required tickets', () => {
  const file = join(tempDir(), 'config.yaml');
  writeConfig(file, /```yaml\n([\s\S]*?)```/.exec(doc)![1]!);
  const project = projectAt(readMachineConfig(file), { site: 'acme.atlassian.net', project: 'SHOP' })!;
  expect(project).toMatchObject({ repos: ['github.com/acme/api', 'github.com/acme/app'], people: [{ github: 'rui-acme', email: 'rui@acme.example' }], inform: ['Analysts'], tickets: { required: true, type: 'Task' } });
});

test('it says how long a lost issue is looked for, and what was not tried', () => {
  expect(doc).toContain(`only after ${CLAIM_WAIT_MS / 60_000} minutes without finding it`);
  expect(doc).toContain('Nothing was tried yet with a token and a real project');
});

test('each test file it names exists', () => {
  const named = new Set(doc.match(/test\/[a-z-]+\.test\.ts/g));
  expect(named.size).toBeGreaterThan(5);
  for (const name of named) expect(readFileSync(join(root, name), 'utf8')).toContain('test(');
});
