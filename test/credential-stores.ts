// Each place in which the factory keeps credentials, for the tests that have to hold in all of them. macOS and Linux both,
// on either: the platform is a parameter.
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type CredentialPlace, type CredentialStore, credentialStore } from '../src/credentials/store.ts';
import { layoutOf } from '../src/layout.ts';
import { tempDir } from './helpers.ts';
import { standInKeyring } from './stand-in-keyring.ts';
import { standInSecurity } from './stand-in-security.ts';

export const PLACES = ['keychain', 'keyring', 'file'] as const;
export type PlaceName = (typeof PLACES)[number];

export interface StoreUnderTest {
  store: CredentialStore;
  /** The factory's folder. */
  home: string;
  env: Record<string, string>;
  place: CredentialPlace;
  /** Puts a value there without the factory. */
  set(service: string, account: string, value: string): void;
  value(service: string, account: string): string | undefined;
  /** Each credential there as `<service> <account>`. */
  items(): string[];
  /** From now on it refuses to give anything. */
  refuse(): void;
  /** What a message then says. */
  refused: string;
}

/** An empty store of this kind. */
export function emptyStore(name: PlaceName): StoreUnderTest {
  const home = tempDir();
  const layout = layoutOf(home);
  if (name === 'keychain') {
    const security = standInSecurity();
    const place = { os: 'darwin', security: security.program };
    return { ...security, store: credentialStore(layout, {}, place), home, env: {}, place, refuse: () => void writeFileSync(join(dirname(security.program), 'code'), '128'), refused: 'could not be read from the keychain (exit code 128)' };
  }
  const keyring = standInKeyring(name === 'keyring' ? 'open' : 'no bus');
  const place = { os: 'linux', ...keyring.place };
  const made = { store: credentialStore(layout, keyring.env, place), home, env: keyring.env, place };
  if (name === 'keyring') return { ...keyring, ...made, refuse: () => keyring.become('locked'), refused: 'could not be read, because the keyring is locked' };
  const pathOf = (service: string, account: string) => join(layout.credentials, service, encodeURIComponent(account));
  return {
    ...made,
    set(service, account, value) {
      mkdirSync(join(layout.credentials, service), { recursive: true, mode: 0o700 });
      writeFileSync(pathOf(service, account), value, { mode: 0o600 });
    },
    value(service, account) {
      try {
        return readFileSync(pathOf(service, account), 'utf8');
      } catch {
        return undefined;
      }
    },
    items: () => {
      try {
        return readdirSync(layout.credentials).flatMap(service => readdirSync(join(layout.credentials, service)).map(name => `${service} ${decodeURIComponent(name)}`)).sort();
      } catch {
        return [];
      }
    },
    refuse() {
      mkdirSync(layout.credentials, { recursive: true });
      chmodSync(layout.credentials, 0o755);
    },
    refused: 'can be read or changed by other accounts, so it was not used',
  };
}
