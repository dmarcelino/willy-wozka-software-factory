import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { createPrivateKey, type KeyObject } from 'node:crypto';
import { readKeychain, writeKeychain } from '../keychain.ts';
import { Told } from '../told.ts';
import { visible } from '../visible.ts';

// The private key of a GitHub App: read from the file that GitHub gives, and kept in the keychain. docs/github-app.md.

/** Under this service the keys are in the keychain, by the app's id. Not under the one for secrets of sandboxes: no name of such a secret leads to a key. */
const SERVICE = 'wozka-github-app';
/** A key of 4,096 bits takes a fifth of it. */
export const MAX_KEY_FILE = 16_384;
/** Fewer bits than GitHub makes are no key of an app. */
export const MIN_KEY_BITS = 2_048;

/** The key of an app by its id, as PKCS#1 in base64, or undefined when the developer stored none. Read again for each step. */
export type AppKeys = (id: number) => Promise<string | undefined>;

/** The keys in the keychain of macOS. Only tests take another program. */
export const keychainAppKeys = (program?: string): AppKeys => async id => await readKeychain(SERVICE, accountOf(id), nameOf(id), program);

const nameOf = (id: number): string => `key of the GitHub App ${id}`;

function accountOf(id: number): string {
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('This is not the id of a GitHub App');
  return String(id);
}

/** How the developer stores a key. */
export const appKeyCommand = (id: number): string => `wozka app-key ${id} <file>`;

export const noAppKey = (id: number): Told =>
  new Told(`The keychain has no key of the GitHub App ${id}, so nothing was sent. Make a private key on the page of the app on GitHub, and store it with: ${appKeyCommand(id)}`);

/** The stored form as a key to sign with. */
export function signingKey(id: number, value: string): KeyObject {
  try {
    return createPrivateKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'pkcs1' });
  } catch {
    throw new Told(`The ${nameOf(id)} in the keychain cannot be read, so nothing was sent. Store it again with: ${appKeyCommand(id)}`);
  }
}

/** Stores a key in the place of another for the same app. The key goes to `security` on standard input: arguments can be read by every program of the user. */
export async function storeAppKey(id: number, value: string, program?: string): Promise<void> {
  await writeKeychain(SERVICE, accountOf(id), value, nameOf(id), program);
}

/**
 * Reads the private key that GitHub gave as a file, and returns the form in which it is stored. Takes an RSA key without a
 * passphrase only. Says what is expected, and never shows anything of the file.
 */
export function readKeyFile(path: string): string {
  const shown = visible(path);
  const refuse = (why: string) => new Told(`${shown} ${why}. Expected is the file with the private key that GitHub gives on the page of the app, which ends in .pem. Nothing was stored or sent.`);
  let file: number;
  try {
    // Not waiting: a pipe that nobody writes to would hold the command.
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    throw refuse((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'does not exist' : 'cannot be read');
  }
  let text: string;
  try {
    const found = fstatSync(file);
    if (!found.isFile()) throw refuse('is not a file');
    if (found.size > MAX_KEY_FILE) throw refuse(`is larger than ${MAX_KEY_FILE / 1024} KB`);
    const bytes = Buffer.alloc(MAX_KEY_FILE);
    text = bytes.subarray(0, readSync(file, bytes, 0, MAX_KEY_FILE, 0)).toString('latin1');
  } finally {
    closeSync(file);
  }
  if (/BEGIN ENCRYPTED PRIVATE KEY|Proc-Type: 4,ENCRYPTED/.test(text)) throw refuse('holds a key with a passphrase, which GitHub does not give');
  let key: KeyObject;
  try {
    key = createPrivateKey(text);
  } catch {
    throw refuse('holds no private key');
  }
  if (key.asymmetricKeyType !== 'rsa') throw refuse('holds a private key of another kind than RSA');
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < MIN_KEY_BITS) throw refuse(`holds a key of ${bits} bits, and the key of an app has at least ${MIN_KEY_BITS}`);
  return key.export({ type: 'pkcs1', format: 'der' }).toString('base64');
}
