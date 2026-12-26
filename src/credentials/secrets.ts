import { credentialCommand, type CredentialKind, type CredentialStore } from './store.ts';

// The secrets for builds and tests in a sandbox: docs/sandboxes.md.

/** Reads a secret by its name. Throws with the name, and never with a value. */
export type Secrets = (name: string) => Promise<string>;

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

export const SECRET: CredentialKind = {
  kind: 'secret',
  service: 'wozka',
  names: 'the name of a secret, such as npm-token: letters, digits, "_", "." and "-"',
  account: name => (NAME.test(name) ? name : undefined),
  what: name => `secret ${name}`,
  // As typed: a space at its ends can belong to it.
  from: typed => typed,
  // Any value will do that can be stored.
  check: () => {},
};

/** The secrets that the developer stored. */
export const storedSecrets = (store: CredentialStore): Secrets => async name => {
  if (SECRET.account(name) === undefined) throw new Error(`${JSON.stringify(name.slice(0, 100))} cannot be the name of a secret`);
  const value = await store.read(SECRET.service, name, SECRET.what(name));
  if (value === undefined) throw new Error(`There is no secret ${name}.${store.note()} Store it, and type the value when asked: ${credentialCommand(SECRET, name)}`);
  return value;
};
