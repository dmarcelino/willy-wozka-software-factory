// Where the developer's credentials are, and what happens when that place is not sure: src/credentials/store.ts. The
// platform is a parameter, so that this runs for Linux on macOS too. Escape tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type CredentialPlace, credentialStore, placeText } from '../src/credentials/store.ts';
import { SECRET, storedSecrets } from '../src/credentials/secrets.ts';
import { exec } from '../src/exec.ts';
import { layoutOf } from '../src/layout.ts';
import { emptyStore, PLACES } from './credential-stores.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { standInKeyring } from './stand-in-keyring.ts';
import { standInSecurity } from './stand-in-security.ts';

setDefaultTimeout(60_000);

const [SERVICE, ACCOUNT, WHAT, VALUE] = ['wozka-github', 'github.com/acme/webshop', 'made-up token', 'made-up-value'] as const;
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

/** Every file under a folder that holds this text. */
const holding = (dir: string, text: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).filter(path => readFileSync(path, 'utf8').includes(text)) : [];

function linux(state: Parameters<typeof standInKeyring>[0], { place, ...options }: { instead?: string; place?: CredentialPlace } = {}) {
  const keyring = standInKeyring(state, options);
  const layout = layoutOf(tempDir());
  const store = credentialStore(layout, keyring.env, { os: 'linux', ...keyring.place, ...place });
  const file = join(layout.credentials, SERVICE, encodeURIComponent(ACCOUNT));
  return {
    keyring, layout, store, file,
    read: () => store.read(SERVICE, ACCOUNT, WHAT), write: (value: string = VALUE) => store.store(SERVICE, ACCOUNT, value, WHAT), remove: () => store.remove(SERVICE, ACCOUNT, WHAT),
    /** Puts a value in the private file without the factory. */
    before(value: string) {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, value, { mode: 0o600 });
    },
  };
}

describe('the place follows the machine', () => {
  test('a desktop with an open keyring: it is there, and in no file', async () => {
    const at = linux('open');
    const place = await at.write();
    expect([place, placeText(place)]).toEqual([{ in: 'keyring' }, 'in the keyring']);
    expect(at.keyring.value(SERVICE, ACCOUNT)).toBe(VALUE);
    expect(existsSync(at.layout.credentials)).toBe(false);
    expect(await at.read()).toBe(VALUE);
  });

  test.each(['no bus', 'no program', 'no keyring'] as const)('%s: it is in a private file, which is named as not encrypted', async state => {
    const at = linux(state);
    const place = await at.write();
    expect(place).toEqual({ in: 'file', path: at.file });
    expect(placeText(place)).toStartWith(`in the file ${at.file}. It is not encrypted`);
    expect(at.keyring.items()).toEqual([]);
    expect(await at.read()).toBe(VALUE);
  });

  test('macOS: a keychain that refuses is an error, and no file holds it', async () => {
    const layout = layoutOf(tempDir());
    const { DBUS_SESSION_BUS_ADDRESS } = standInKeyring('open').env;
    const store = credentialStore(layout, { DBUS_SESSION_BUS_ADDRESS }, { os: 'darwin', security: standInSecurity({ fails: true }).program });
    expect(await messageOf(store.store(SERVICE, ACCOUNT, VALUE, WHAT))).toContain('could not be stored in the keychain');
    expect(existsSync(layout.credentials)).toBe(false);
  });

  test('without another platform, it is the one this runs on', () => {
    const linuxHere = credentialStore(layoutOf(tempDir()), {}, {}).constructor.name === 'LinuxStore';
    expect(linuxHere).toBe(process.platform === 'linux');
  });
});

describe('never to a file instead of a keyring that is there', () => {
  test('escape: a locked keyring; control: without a keyring the same call writes the file', async () => {
    const at = linux('locked');
    const message = await messageOf(at.write());
    expect(message).toContain('The made-up token was not stored, because the keyring is locked. Unlock it: sign in to the desktop, or open "Passwords and Keys"');
    expect(message).not.toContain(VALUE);
    expect(holding(at.layout.home, VALUE)).toEqual([]);
    expect(at.keyring.input()).toBe('');
    at.keyring.become('no program');
    await at.write();
    expect(holding(at.layout.home, VALUE)).toEqual([at.file]);
  });

  test('no answer within the time limit', async () => {
    const at = linux('hangs', { place: { timeoutMs: 300 } });
    expect(await messageOf(at.write())).toContain('was not stored, because the keyring did not answer within 0.3 seconds, so its state is not known.');
    expect(existsSync(at.layout.credentials)).toBe(false);
  });

  test.each([
    ['secretTool', 'Install the package libsecret-tools'],
    ['busctl', 'Install the package systemd'],
  ] as const)('%s is missing: its package is named', async (program, says) => {
    const at = linux('open', { place: { [program]: '/not/there' } });
    expect(await messageOf(at.write())).toContain(says);
    expect(existsSync(at.layout.credentials)).toBe(false);
  });
});

describe('a stored credential is the one that is read', () => {
  test('stored again after a desktop was installed: the new one is in the keyring, and the file is gone', async () => {
    const at = linux('open');
    at.before('the-old-one');
    expect(await at.read()).toBe('the-old-one');
    expect(await at.write()).toEqual({ in: 'keyring' });
    expect(existsSync(at.file)).toBe(false);
    expect(await at.read()).toBe(VALUE);
  });

  test('the old copy cannot be deleted: the call fails and names the file, which still counts', async () => {
    const at = linux('open');
    at.before('the-old-one');
    chmodSync(dirname(at.file), 0o500);
    try {
      const message = await messageOf(at.write());
      expect(message).toContain('but the old one still counts');
      expect(message).toEndWith(`rm ${at.file}`);
      expect(await at.read()).toBe('the-old-one');
      expect(await messageOf(at.remove())).toContain('is still there, because the file with it could not be deleted (EACCES)');
    } finally {
      chmodSync(dirname(at.file), 0o700);
    }
  });

  test('too long for the keyring, or cut by it: an error, and nothing cut stays', async () => {
    const at = linux('open');
    expect(await messageOf(at.write('x'.repeat(8_001)))).toContain('is longer than the 8000 bytes that the keyring takes');
    const cutting = linux('open', { instead: 'made' });
    expect(await messageOf(cutting.write())).toContain('gave back something else, which was removed again');
    for (const { keyring, layout } of [at, cutting]) expect([keyring.items(), existsSync(layout.credentials)]).toEqual([[], false]);
  });

  test('more than one line, or nothing, is no credential', async () => {
    for (const name of PLACES) {
      const { store, items } = emptyStore(name);
      for (const value of ['', 'made\nup', 'made\0up']) expect(await messageOf(store.store(SERVICE, ACCOUNT, value, WHAT))).toContain('is empty or has a line break');
      expect(items()).toEqual([]);
    }
  });
});

describe('reading never waits for a person', () => {
  test('locked during a run: the read fails at once and says how to unlock it, and nothing that could ask is started', async () => {
    const at = linux('open');
    await at.write();
    at.keyring.become('locked');
    const calls = at.keyring.args().length;
    const message = await messageOf(at.read());
    expect(message).toContain('The made-up token could not be read, because the keyring is locked. Unlock it:');
    expect(message).toContain('Over SSH it usually stays locked');
    expect(at.keyring.args().slice(calls)).not.toContain('secret-tool');
    // Control: opened again, it is read, by that program.
    at.keyring.become('open');
    expect(await at.read()).toBe(VALUE);
    expect(at.keyring.args().slice(calls)).toContain('secret-tool lookup');
  });

  test('what is in a file is read while the keyring is locked', async () => {
    const at = linux('locked');
    at.before(VALUE);
    expect(await at.read()).toBe(VALUE);
  });

  test('not found: without a keyring to reach the message says so, and with an open one it does not', async () => {
    const [without, open] = [linux('no bus'), linux('open')];
    expect([await without.read(), await open.read()]).toEqual([undefined, undefined]);
    expect(without.store.note()).toBe(' No keyring could be reached from here, so this says nothing about one.');
    expect(open.store.note()).toBe('');
  });
});

describe.each(PLACES)('a secret for builds and tests, in the %s', name => {
  test('a missing one is named with its command, and a new value is used by the next step', async () => {
    const { store } = emptyStore(name);
    const secrets = storedSecrets(store);
    const message = await messageOf(secrets('npm-token'));
    expect(message).toStartWith('There is no secret npm-token.');
    expect(message).toEndWith('wozka credential set secret npm-token');
    expect(message.includes('No keyring could be reached')).toBe(name === 'file');
    for (const value of [VALUE, 'another']) {
      await store.store(SECRET.service, 'npm-token', value, SECRET.what('npm-token'));
      expect(await secrets('npm-token')).toBe(value);
    }
  });
});

describe('removing', () => {
  test('it is in neither the keyring nor a file', async () => {
    const at = linux('open');
    await at.write();
    at.before('the-old-one');
    await at.remove();
    expect([at.keyring.items(), existsSync(at.file), await at.read()]).toEqual([[], false, undefined]);
    await at.remove();
  });

  test('while the keyring is locked, the call fails and says that it may still be there', async () => {
    const at = linux('locked');
    at.before(VALUE);
    expect(await messageOf(at.remove())).toContain('it may still be in the keyring, because the keyring is locked');
    expect(existsSync(at.file)).toBe(false);
  });

  test.each(['no bus', 'no program', 'no keyring'] as const)('%s: only a file that was there is removed, and it does not count as gone everywhere', async state => {
    const at = linux(state);
    at.before(VALUE);
    expect(await at.remove()).toBe(false);
    expect(existsSync(at.file)).toBe(false);
    expect(await messageOf(at.remove())).toContain('is in no file, and no keyring could be reached from here, so nothing was removed');
    // Control: with a keyring to look in, it is gone everywhere.
    const open = linux('open');
    open.before(VALUE);
    expect(await open.remove()).toBe(true);
  });
});

describe('the value is in the arguments of no program', () => {
  const programs: Bun.Subprocess[] = [];
  afterEach(() => {
    for (const program of programs.splice(0)) program.kill();
  });

  test.each(PLACES)('escape: during a store and a read in the %s; control: a value given as an argument is found in the same list', async name => {
    const value = `made-up-${crypto.randomUUID()}`;
    const control = `made-up-${crypto.randomUUID()}`;
    const at = emptyStore(name);
    // Each program notes what runs while it does, before it does its work.
    const lists = join(tempDir(), 'lists');
    const listing = (program: string) => writeProgram(join(tempDir(), 'listing'), `#!/bin/sh\n/bin/ps -axww -o args= >> '${lists}'\nexec '${program}' "$@"\n`);
    const { security, busctl, secretTool } = at.place;
    const place = { ...at.place, ...(security && { security: listing(security) }), ...(busctl && { busctl: listing(busctl) }), ...(secretTool && { secretTool: listing(secretTool) }) };
    const store = credentialStore(layoutOf(at.home), at.env, place);
    programs.push(Bun.spawn(['/bin/sh', '-c', 'sleep 60; :', control]));
    await store.store(SERVICE, ACCOUNT, value, WHAT);
    expect(await store.read(SERVICE, ACCOUNT, WHAT)).toBe(value);
    // The file has no program of its own.
    if (name === 'file') writeFileSync(lists, (await exec('/bin/ps', ['-axww', '-o', 'args='], { cwd: '/', env: {}, timeoutMs: 10_000 })).stdout);
    const listed = readFileSync(lists, 'utf8');
    for (const form of [value, Buffer.from(value).toString('hex')]) expect(listed).not.toContain(form);
    expect(listed).toContain(control);
  });
});

/** The programs and the folder of credentials, as a source file could name them. */
const STARTS = /['"`/](security|busctl|secret-tool)['"`]/;
const FOLDER = /\blayout\.credentials\b|['"`]credentials['"`]/;
const MAY_START: Record<string, string> = { 'credentials/mac.ts': 'security', 'credentials/keyring.ts': 'busctl secret-tool' };
/** The layout, which names the folder, and the store, which gives it to the private files. */
const MAY_NAME = ['credentials/store.ts', 'layout.ts'];

/** The files under `root` that reach a credential past the store. */
function outside(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts')).sort().filter(name => {
    const text = readFileSync(join(root, name), 'utf8').split('\n').filter(line => !/^\s*(\/\/|\*|\/\*\*)|^import /.test(line)).join('\n').replace(/Pick<Layout, [^>]*>/g, '');
    const started = [...text.matchAll(new RegExp(STARTS, 'g'))].map(([, program]) => program!);
    return started.some(program => !(MAY_START[name] ?? '').split(' ').includes(program)) || (FOLDER.test(text) && !MAY_NAME.includes(name));
  });
}

test('no message of the factory tells the developer to call the programs themselves', () => {
  const src = join(import.meta.dir, '..', 'src');
  const names = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts') && name !== 'credentials/mac.ts');
  expect(names.filter(name => /generic-password|secret-tool (store|clear|lookup)/.test(readFileSync(join(src, name), 'utf8')))).toEqual([]);
});

test('no other source file starts these programs or names the folder; a planted one is found', () => {
  expect(outside(join(import.meta.dir, '..', 'src'))).toEqual([]);
  const root = tempDir();
  mkdirSync(join(root, 'credentials'));
  for (const [name, text] of Object.entries({
    'a.ts': "exec('/usr/bin/security', []);\n", 'b.ts': "exec('/usr/bin/secret-tool', []);\n", 'c.ts': 'exec("busctl", []);\n', 'd.ts': "readFileSync(join(home, 'credentials', 'x'));\n", 'e.ts': 'readdirSync(layout.credentials);\n',
    'credentials/file.ts': "exec('/usr/bin/security', []);\n", 'fine.ts': "// The keychain's `security`.\nimport { credentialStore } from './credentials/store.ts';\nfunction f(layout: Pick<Layout, 'credentials'>) {}\n",
  })) writeFileSync(join(root, name), text);
  expect(outside(root)).toEqual(['a.ts', 'b.ts', 'c.ts', 'credentials/file.ts', 'd.ts', 'e.ts']);
});
