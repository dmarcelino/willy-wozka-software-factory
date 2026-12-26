import type { Layout } from '../layout.ts';
import { CredentialFiles } from './file.ts';
import { type FoundPlace, Keyring, type KeyringPlace, UNLOCK } from './keyring.ts';
import { macStore } from './mac.ts';

// Where the developer's credentials are: docs/credentials.md. The rest of the factory sees only `CredentialStore`.

/** Where a credential is. */
export type Place = { in: 'keychain' | 'keyring' } | { in: 'file'; path: string };

/** `service` and `account` say which credential, and `what` is how a message calls it. No message holds a value. */
export interface CredentialStore {
  /** The value, or undefined when it is not stored. Never waits for a person on Linux. */
  read(service: string, account: string, what: string): Promise<string | undefined>;
  /** Stores a value in the place of another, reads it back, and returns where it is now. */
  store(service: string, account: string, value: string, what: string): Promise<Place>;
  /**
   * Removes it from every place. Not being there is fine when every place was looked at. False when no keyring could be
   * reached: then only the file with it is gone. Without a file it throws, because nothing was removed.
   */
  remove(service: string, account: string, what: string): Promise<boolean>;
  /** What to add to a message that a credential is missing: that no keyring could be reached at the last read. Otherwise empty. */
  note(): string;
}

/** A kind of credential that `wozka credential` stores by a name. Defined where it is read. */
export interface CredentialKind {
  /** Its name in the command. */
  kind: string;
  service: string;
  /** What a name has to be, for the help and for a message about a wrong one. */
  names: string;
  /** The account for a name, or undefined when it cannot be one. */
  account(name: string): string | undefined;
  /** How a message calls it. */
  what(account: string): string;
  /** The value in what was typed. */
  from(typed: string): string;
  /** Throws when a step would refuse the value, without showing it. */
  check(account: string, value: string): void;
}

/** What the developer runs to store a credential, also in the place of another. It asks for the value, so that no history of commands holds it. */
export const credentialCommand = ({ kind }: Pick<CredentialKind, 'kind'>, account: string): string => `wozka credential set ${kind} ${account}`;

/** Where it is, for a message. */
export const placeText = (place: Place): string =>
  place.in === 'file'
    ? `in the file ${place.path}. It is not encrypted: every program that you run can read it, and so can whoever gets a copy of that folder`
    : `in the ${place.in}`;

/** Reads a credential by its name, with what to add when it is missing. Only a test leaves that out. */
export type Reader<Name> = ((name: Name) => Promise<string | undefined>) & { note?: () => string };

/** A reader of what a store keeps. */
export const readerOf = <Name>(store: CredentialStore, read: (name: Name) => Promise<string | undefined>): Reader<Name> => Object.assign(read, { note: () => store.note() });

/** What only tests give in the place of the system's. */
export interface CredentialPlace extends KeyringPlace {
  os?: string | undefined;
  /** The program for the keychain of macOS. */
  security?: string | undefined;
}

type Env = Readonly<Record<string, string | undefined>>;

/** The credentials of the developer whose factory this is: in the keychain on macOS, and on Linux in the keyring or in private files. */
export function credentialStore({ credentials }: Pick<Layout, 'credentials'>, env: Env = process.env, { os = process.platform, security, ...keyring }: CredentialPlace = {}): CredentialStore {
  return os === 'darwin' ? macStore(security) : new LinuxStore(new CredentialFiles(credentials), new Keyring(env, keyring));
}

const NO_KEYRING = ' No keyring could be reached from here, so this says nothing about one.';

class LinuxStore implements CredentialStore {
  private withoutKeyring = false;

  constructor(
    private readonly files: CredentialFiles,
    private readonly keyring: Keyring
  ) {}

  note(): string {
    return this.withoutKeyring ? NO_KEYRING : '';
  }

  /** The file first: a locked keyring must not stop what is in a file. Both hold a value only after a `store` that said so. */
  async read(service: string, account: string, what: string): Promise<string | undefined> {
    this.withoutKeyring = false;
    const inFile = this.files.read(service, account, what);
    if (inFile !== undefined) return inFile;
    const found = await this.keyring.find(service, account);
    if (found.is === 'none') this.withoutKeyring = true;
    if (found.is === 'there') return await this.keyring.lookup(service, account, what);
    if (found.is === 'none' || found.is === 'open') return undefined;
    throw new Error(`The ${what} could not be read, because ${reason(found)}`);
  }

  async store(service: string, account: string, value: string, what: string): Promise<Place> {
    assertUsable(value, `The ${what}`);
    const found = await this.keyring.state();
    if (found.is === 'none') {
      const path = this.files.write(service, account, value, what);
      if (this.files.read(service, account, what) !== value) throw new Error(`The ${what} could not be stored: ${path} holds something else now`);
      return { in: 'file', path };
    }
    if (found.is !== 'open') throw new Error(`The ${what} was not stored, because ${reason(found)}`);
    await this.keyring.store(service, account, value, what);
    const left = this.files.remove(service, account);
    if (left !== undefined) throw new Error(`The new ${what} is in the keyring, but the old one still counts, because the file with it could not be deleted (${left.why}). Delete it: rm ${quoted(left.path)}`);
    return { in: 'keyring' };
  }

  async remove(service: string, account: string, what: string): Promise<boolean> {
    const inFile = this.files.has(service, account);
    const left = this.files.remove(service, account);
    if (left !== undefined) throw new Error(`The ${what} is still there, because the file with it could not be deleted (${left.why}). Delete it: rm ${quoted(left.path)}`);
    const found = await this.keyring.find(service, account);
    if (found.is === 'there') await this.keyring.clear(service, account, what);
    else if (found.is === 'none') {
      if (!inFile) throw new Error(`The ${what} is in no file, and no keyring could be reached from here, so nothing was removed. If it is in a keyring, run this again where that can be reached, such as in a terminal of the desktop`);
      return false;
    } else if (found.is !== 'open') throw new Error(`The ${what} is in no file, but it may still be in the keyring, because ${reason(found)}`);
    return true;
  }
}

const reason = (found: Extract<FoundPlace, { is: 'locked' } | { is: 'not known' }>): string => (found.is === 'locked' ? `the keyring is locked. ${UNLOCK}` : `${found.why}.`);

/** Throws for a value that cannot be handed on as one line, and does not show it. */
export function assertUsable(value: string, subject: string): void {
  if (value === '' || /[\0\r\n]/.test(value)) throw new Error(`${subject} is empty or has a line break, so it cannot be used`);
}

/** A path as one word of a shell. */
export const quoted = (path: string): string => (/^[A-Za-z0-9_./:@%+=-]+$/.test(path) ? path : `'${path.replaceAll("'", `'\\''`)}'`);
