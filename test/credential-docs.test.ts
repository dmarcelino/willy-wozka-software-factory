// docs/credentials.md says what the code does: its commands, paths, modes and limits.
import { expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { FILE_MODE, FOLDER_MODE } from '../src/credentials/file.ts';
import { KEYRING_TIMEOUT_MS } from '../src/credentials/keyring.ts';
import { SECRET } from '../src/credentials/secrets.ts';
import { credentialCommand, credentialStore } from '../src/credentials/store.ts';
import { KINDS } from '../src/cli/credential.ts';
import { appKeyCommand, storeAppKey } from '../src/github/app-key.ts';
import { GITHUB_TOKEN } from '../src/github/token.ts';
import { JIRA_TOKEN } from '../src/jira/token.ts';
import { layoutOf, resolveHome } from '../src/layout.ts';
import { tempDir } from './helpers.ts';
import { standInKeyring } from './stand-in-keyring.ts';

const docs = join(import.meta.dir, '..', 'docs');
const doc = readFileSync(join(docs, 'credentials.md'), 'utf8');
/** An example of each kind, as the docs have it. */
const EXAMPLES = [[GITHUB_TOKEN, 'github.com/acme/webshop'], [JIRA_TOKEN, 'acme.atlassian.net'], [SECRET, 'npm-token']] as const;

test('every command in it is one of the code, and every kind has its own', () => {
  for (const [kind, name] of EXAMPLES) expect(doc).toContain(`${credentialCommand(kind, name)}\n`);
  expect(EXAMPLES.map(([{ kind }]) => kind)).toEqual(KINDS.map(({ kind }) => kind as never));
  expect(doc).toContain(`${credentialCommand(GITHUB_TOKEN, 'github.com/acme/webshop').replace(' set ', ' remove ')}\n`);
  expect(doc).toContain(appKeyCommand(123456).split(' ').slice(0, 3).join(' '));
  for (const [, kind, name] of doc.matchAll(/wozka credential (?:set|remove) (\S+) (\S+)$/gm)) expect(KINDS.find(one => one.kind === kind)!.account(name!)).toBe(name);
});

test('the paths, and their modes, are those that the code writes', async () => {
  const { env, place } = standInKeyring('no bus');
  const layout = layoutOf(tempDir());
  const store = credentialStore(layout, env, { os: 'linux', ...place });
  for (const [kind, name] of EXAMPLES) await store.store(kind.service, kind.account(name)!, 'made-up', 'made-up thing');
  await storeAppKey(store, 123456, 'AAAA');
  const paths = [...doc.matchAll(/\| `~\/\.wozka\/(credentials\/[^`]+)` \|/g)].map(([, path]) => join(layout.home, path!));
  expect(paths).toHaveLength(4);
  for (const path of paths) expect([path, existsSync(path) && (statSync(path).mode & 0o777)]).toEqual([path, FILE_MODE]);
  expect(resolveHome({ HOME: homedir() }, '/elsewhere/wozka')).toBe(join(homedir(), '.wozka'));
  expect(doc).toContain(`The folders have the mode ${FOLDER_MODE.toString(8)} and the files ${FILE_MODE.toString(8)}`);
  expect(doc).toContain(`\nchmod ${FILE_MODE.toString(8)} ~/.wozka/credentials/wozka-github/github.com%2Facme%2Fwebshop\nchmod ${FOLDER_MODE.toString(8)} ~/.wozka/credentials\n`);
});

test('it says how long the keyring is waited for, what the files do not protect from, and what was not tried', () => {
  expect(doc).toContain(`nothing within ${KEYRING_TIMEOUT_MS / 1000} seconds`);
  expect(doc).toContain('**They do not protect from** a program that runs as you');
  expect(doc.split('## What was not tried')[1]!.match(/^- \*\*\(unverified\)\*\*/gm)).toHaveLength(3);
});

test('the docs of each credential show its command', () => {
  for (const [file, kind, name] of [['github.md', ...EXAMPLES[0]], ['jira.md', ...EXAMPLES[1]], ['sandboxes.md', ...EXAMPLES[2]]] as const) {
    const text = readFileSync(join(docs, file), 'utf8');
    expect(text).toContain(`\n${credentialCommand(kind, name)}\n`);
    expect(text).toContain('(credentials.md)');
    expect(text).not.toContain('security add-generic-password');
  }
});
