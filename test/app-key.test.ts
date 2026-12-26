// The private key of a GitHub App: read from its file, kept in the credential store (here with stand-ins), and the command
// `wozka app-key`. Escape tests are marked: each has its control.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { appKeyCommandFor } from '../src/cli/app-key.ts';
import { readKeyFile, storeAppKey, storedAppKeys } from '../src/github/app-key.ts';
import { storedSecrets } from '../src/credentials/secrets.ts';
import { credentialStore } from '../src/credentials/store.ts';
import { layoutOf } from '../src/layout.ts';
import { emptyStore, PLACES } from './credential-stores.ts';
import { tempDir } from './helpers.ts';
import { madeUpKey, type StandInApp, type StandInGitHub, standInGitHub } from './stand-in-github.ts';
import { type StandInSecurity, standInSecurity } from './stand-in-security.ts';

setDefaultTimeout(60_000);

const messageOf = async (call: () => unknown) => {
  try {
    await call();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('It was not refused');
};
const storedForm = (pem: string) => createPrivateKey(pem).export({ type: 'pkcs1', format: 'der' }).toString('base64');
/** A file with this content. */
const file = (content: string | Uint8Array, name = 'acme-wozka.pem') => {
  const path = join(tempDir(), name);
  writeFileSync(path, content);
  return path;
};
/** Whether any 24 characters in a row of the key are in a text. */
const holdsPart = (text: string, pem: string) => {
  const key = pem.replace(/-----[^-]*-----/g, '').replace(/\s/g, '');
  for (let at = 0; at + 24 <= key.length; at += 8) if (text.includes(key.slice(at, at + 24))) return true;
  return false;
};

/** Files that hold no key of an app, by what the message says of each. */
const WRONG: [string, () => string | Uint8Array, string][] = [
  ['a text', () => 'made-up-content', 'holds no private key'],
  ['a certificate', () => '-----BEGIN CERTIFICATE-----\nbWFkZS11cC1jb250ZW50\n-----END CERTIFICATE-----\n', 'holds no private key'],
  ['a public key', () => generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }), 'holds no private key'],
  ['a key of another kind', () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), 'of another kind than RSA'],
  ['a short key', () => generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs1', format: 'pem' }), 'a key of 1024 bits'],
  ['a key with a passphrase', () => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'made-up' }), 'a key with a passphrase'],
  ['more than 16 KB', () => `${madeUpKey().pem}${'x'.repeat(16_384)}`, 'is larger than 16 KB'],
];

describe('reading the file', () => {
  test('PKCS#1, as GitHub gives it, and PKCS#8 give the same form', () => {
    const { pem } = madeUpKey();
    const pkcs8 = createPrivateKey(pem).export({ type: 'pkcs8', format: 'pem' }) as string;
    expect(readKeyFile(file(pem))).toBe(storedForm(pem));
    expect(readKeyFile(file(pkcs8))).toBe(storedForm(pem));
    expect(readKeyFile(file(pem))).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  });

  test.each(WRONG)('%s is refused, without its content', async (_, content, says) => {
    const made = content();
    const message = await messageOf(() => readKeyFile(file(made)));
    expect(message).toContain(says);
    expect(message).toContain('Nothing was stored or sent');
    expect(message).not.toContain('made-up');
    expect(holdsPart(message, String(made))).toBe(false);
  });

  test('a folder and a file that is not there are refused', async () => {
    expect(await messageOf(() => readKeyFile(tempDir()))).toContain('is not a file');
    expect(await messageOf(() => readKeyFile(join(tempDir(), 'none.pem')))).toContain('does not exist');
  });
});

const key = () => storedForm(madeUpKey().pem);

describe.each(PLACES)('the key is kept in the credential store only, in the %s', name => {
  test('it is stored and read, and another for the same app takes its place', async () => {
    const { store, items } = emptyStore(name);
    await storeAppKey(store, 123456, key());
    expect(await storedAppKeys(store)(123456)).toBe(key());
    expect(items()).toEqual(['wozka-github-app 123456']);
    const other = storedForm(madeUpKey(true).pem);
    await storeAppKey(store, 123456, other);
    expect(await storedAppKeys(store)(123456)).toBe(other);
    expect(await storedAppKeys(store)(123457)).toBeUndefined();
    expect(items()).toHaveLength(1);
  });

  test('escape: no name of a secret for a sandbox leads to the key; control: a secret stored for sandboxes is found by its name', async () => {
    const { store, set } = emptyStore(name);
    await storeAppKey(store, 123456, key());
    set('wozka', 'npm-token', 'made-up-value');
    const secret = storedSecrets(store);
    for (const name of ['123456', 'wozka-github-app', 'github-app', 'wozka-github-app 123456', '-s', '123456 -s wozka-github-app', '../wozka-github-app/123456']) {
      expect(await secret(name).then(() => 'found', () => 'refused')).toBe('refused');
    }
    expect(await secret('npm-token')).toBe('made-up-value');
  });
});

describe('the key in the keychain of macOS', () => {
  const storeOf = (security: StandInSecurity) => credentialStore(layoutOf(tempDir()), {}, { os: 'darwin', security: security.program });

  test('it goes to the program on standard input, and is in no argument', async () => {
    const security = standInSecurity();
    await storeAppKey(storeOf(security), 123456, key());
    expect(await storedAppKeys(storeOf(security))(123456)).toBe(key());
    expect(security.args()).toBe('-i\nfind-generic-password -g -s wozka-github-app -a 123456\nfind-generic-password -g -s wozka-github-app -a 123456\n');
    expect(security.input()).toContain(key());
  });

  test('a stored value that comes back different, or not at all, is an error without the key, although the program ended with 0', async () => {
    for (const security of [standInSecurity({ instead: 'AAAA' }), standInSecurity({ fails: true })]) {
      const message = await messageOf(() => storeAppKey(storeOf(security), 123456, key()));
      expect(message).toContain('key of the GitHub App 123456 could not be stored');
      expect(holdsPart(message, madeUpKey().pem)).toBe(false);
    }
  });

  test('an id that is none is not stored', async () => {
    const security = standInSecurity();
    for (const id of [0, -1, 1.5, NaN]) await messageOf(() => storeAppKey(storeOf(security), id, 'AAAA'));
    expect(security.args()).toBe('');
  });
});

describe('wozka app-key', () => {
  let gitHub: StandInGitHub;
  let app: StandInApp;
  let security: StandInSecurity;
  let home: string;
  beforeEach(async () => {
    gitHub = await standInGitHub();
    app = gitHub.app({ id: 123456 });
    security = standInSecurity();
    home = tempDir();
  });
  afterEach(() => gitHub.stop());
  const run = async (...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli(['app-key', ...args], { manifest: undefined, env: { WOZKA_HOME: home }, out: line => out.push(line), err: line => err.push(line) }, [appKeyCommandFor({ address: gitHub.address, os: 'darwin', security: security.program })]);
    // Whatever happened, no part of a key is said.
    for (const pem of [app.pem, madeUpKey().pem]) expect(holdsPart([...out, ...err].join('\n'), pem)).toBe(false);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const configured = (apps: string) => writeFileSync(join(home, 'config.yaml'), `projects:\n  - repo: github.com/acme/webshop\n${apps}`, { mode: 0o600 });

  test('stored: the app, the command that names it in the configuration and the file to remove; the file stays as it is', async () => {
    const path = file(app.pem);
    const { code, out, err } = await run('123456', path);
    expect([code, err]).toEqual([0, '']);
    expect(out).toContain('The key of the GitHub App "acme-wozka" (123456), which belongs to acme, is in the keychain.');
    expect(out).toContain("\nwozka config set apps.acme '{ id: 123456 }'\n");
    expect(out).toContain('under `apps` in config.yaml: acme: { id: 123456 }\n');
    expect(out).toContain(`Now remove the file ${path}`);
    expect(out).not.toContain('The factory does not use the app yet');
    expect(security.value('wozka-github-app', '123456')).toBe(storedForm(app.pem));
    expect(readFileSync(path, 'utf8')).toBe(app.pem);
    // Once the file names the app, it is not said again.
    configured('apps: { acme: { id: 123456 } }\n');
    expect((await run('123456', path)).out).not.toContain('wozka config set');
    configured('apps: { acme: { id: 7 } }\n');
    expect((await run('123456', path)).out).toContain('wozka config set');
  });

  test('the rights that are missing and those that are too much are said, and the key is stored', async () => {
    app.permissions = { issues: 'write', metadata: 'read', contents: 'write' };
    const { code, out } = await run('123456', file(app.pem));
    expect(code).toBe(0);
    expect(out).toContain('The factory does not use the app yet. It still needs "Pull requests: write". It may do more than it needs: take away "Contents: write".');
  });

  test('a config.yaml with a mistake is said, and the key is stored', async () => {
    configured('unheard: 1\n');
    const { code, err } = await run('123456', file(app.pem));
    expect([code, err]).toEqual([0, expect.stringContaining('`unheard`')]);
    expect(security.items()).toHaveLength(1);
  });

  test('the key of another app: nothing is stored, and the message says so', async () => {
    // As GitHub does it: it looks for the key among those of the app that the call names, and does not say whose it is.
    gitHub.app({ id: 777, pem: madeUpKey(true).pem });
    const { code, err } = await run('777', file(app.pem));
    expect(code).toBe(1);
    expect(err).toContain('GitHub does not take the key for the app 777. It may be the key of another app');
    // Should GitHub ever name another app, both ids are said.
    gitHub.intercept = request => (request.url.endsWith('/app') ? Response.json({ id: 777, name: 'Other', owner: { login: 'acme' }, permissions: app.permissions }) : undefined);
    expect(await run('123456', file(app.pem))).toMatchObject({ code: 1, err: expect.stringContaining('The key belongs to the app 777 and not to the app 123456, so nothing was stored') });
    gitHub.intercept = undefined;
    expect((await run('999', file(app.pem))).err).toContain('GitHub knows no app with the id 999');
    expect(security.args()).toBe('');
  });

  test.each(WRONG)('%s: nothing is stored or sent', async (_, content, says) => {
    const { code, err } = await run('123456', file(content()));
    expect([code, err]).toEqual([1, expect.stringContaining(says)]);
    expect(err).not.toContain('made-up');
    expect(security.args()).toBe('');
    expect(gitHub.requests).toEqual([]);
  });

  test('another key for the same app takes the place of the first', async () => {
    await run('123456', file(app.pem));
    const next = madeUpKey(true);
    app.keys.push(next.key);
    expect((await run('123456', file(next.pem))).code).toBe(0);
    expect(security.value('wozka-github-app', '123456')).toBe(storedForm(next.pem));
    expect(security.items()).toHaveLength(1);
  });

  test('a wrong id is a wrong use, and is not repeated', async () => {
    for (const id of ['0', '-1', 'acme', '1.5', '12e3', '99999999999999999999']) {
      const { code, err } = await run('--', id, file(app.pem));
      expect([code, err]).toEqual([2, expect.stringContaining('The id has to be the App ID')]);
      expect(err).not.toContain(id === '0' || id === '-1' ? 'none' : id);
    }
  });

  test('a link to the file works, and a path that could mislead is shown safely', async () => {
    const dir = join(tempDir(), 'a\u202eb');
    mkdirSync(dir);
    symlinkSync(file(app.pem), join(dir, 'key.pem'));
    const { code, out } = await run('123456', join(dir, 'key.pem'));
    expect(code).toBe(0);
    expect(out).toContain('a\\u{202e}b');
  });
});
