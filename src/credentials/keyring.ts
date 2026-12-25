import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { exec, type ExecResult, flow, SYSTEM_PATH } from '../exec.ts';
import { sessionOf } from '../platform.ts';
import { assertUsable } from './store.ts';

// The keyring of a Linux desktop, over the Secret Service. `busctl` says which state it is in, and `secret-tool` reads and
// stores: alone it answers the same for "not there", "locked" and "no keyring", and it can wait for a password. The only
// file that starts either. `secret-tool search` is never used, because it prints values.

const BUSCTL = '/usr/bin/busctl';
const SECRET_TOOL = '/usr/bin/secret-tool';
/** For each call. A keyring whose program hangs, or one that waits for a password, must not hold a step. */
export const KEYRING_TIMEOUT_MS = 10_000;
/** `secret-tool` cuts what is longer than 8,191 bytes, and ends with 0. */
export const MAX_VALUE_BYTES = 8_000;

const NAME = 'org.freedesktop.secrets';
const ROOT = '/org/freedesktop/secrets';
const SERVICE = 'org.freedesktop.Secret.Service';
/** A keyring that lasts only as long as the session. A credential in it would be gone after the next sign-in. */
const SESSION_KEYRING = `${ROOT}/collection/session`;

export const UNLOCK = 'Unlock it: sign in to the desktop, or open "Passwords and Keys" there and unlock the keyring. Over SSH it usually stays locked.';

/** What only tests give in the place of the system's. */
export interface KeyringPlace {
  busctl?: string | undefined;
  secretTool?: string | undefined;
  /** Where systemd has the bus of the user's session. */
  socket?: string | undefined;
  timeoutMs?: number | undefined;
}

/** `none`: there is no keyring to reach. `why` goes on after "because". */
export type KeyringState = { is: 'none' } | { is: 'open' } | { is: 'locked' } | { is: 'not known'; why: string };
/** The same for one item: `there` is one that can be read, and `open` means that it is not there. */
export type FoundPlace = KeyringState | { is: 'there' };

class NotKnown extends Error {}

export class Keyring {
  private readonly busctl: string;
  private readonly secretTool: string;
  private readonly timeoutMs: number;
  /** The address of the session's bus, or undefined when there is none. */
  private readonly bus: string | undefined;
  private readonly env: Record<string, string>;

  constructor(env: Readonly<Record<string, string | undefined>>, { busctl = BUSCTL, secretTool = SECRET_TOOL, socket = `/run/user/${process.getuid?.()}/bus`, timeoutMs = KEYRING_TIMEOUT_MS }: KeyringPlace = {}) {
    this.busctl = busctl;
    this.secretTool = secretTool;
    this.timeoutMs = timeoutMs;
    const { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: named } = sessionOf(env, 'linux');
    this.bus = named ?? (env.DBUS_SESSION_BUS_ADDRESS ? env.DBUS_SESSION_BUS_ADDRESS : addressOf([...(runtime === undefined ? [] : [join(runtime, 'bus')]), socket]));
    this.env = {
      PATH: SYSTEM_PATH, HOME: env.HOME ?? '/', LC_ALL: 'C.UTF-8',
      ...(runtime !== undefined && { XDG_RUNTIME_DIR: runtime }), ...(this.bus !== undefined && { DBUS_SESSION_BUS_ADDRESS: this.bus }),
    };
  }

  /** The state of the keyring in which a new credential would be stored. */
  state(): Promise<KeyringState> {
    return known(async () => ((await this.isProvided()) ? await this.default() : { is: 'none' }));
  }

  /** Whether an item can be read. */
  find(service: string, account: string): Promise<FoundPlace> {
    return known(async (): Promise<FoundPlace> => {
      if (!(await this.isProvided())) return { is: 'none' };
      const [open, locked] = await this.items(service, account);
      if (open.length > 0) return { is: 'there' };
      return locked.length > 0 ? { is: 'locked' } : await this.default();
    });
  }

  /** The value of an item that `find` found. */
  async lookup(service: string, account: string, what: string): Promise<string> {
    const { code, stdout } = await this.start(['lookup', ...attributes(service, account)], `when asked for the ${what}`);
    // What the program said is left out, because it can hold the value.
    if (code !== 0) throw new Error(`The ${what} could not be read from the keyring (exit code ${code})`);
    assertUsable(stdout, `The ${what} in the keyring`);
    return stdout;
  }

  /** Stores a value in an open keyring and reads it back. The value goes to the program on standard input. */
  async store(service: string, account: string, value: string, what: string): Promise<void> {
    if (Buffer.byteLength(value) > MAX_VALUE_BYTES) throw new Error(`The ${what} is longer than the ${MAX_VALUE_BYTES} bytes that the keyring takes in one piece, so it was not stored`);
    const { code } = await this.start(['store', `--label=Willy Wozka: ${what}`, ...attributes(service, account)], `when given the ${what}. It may not be stored`, value);
    if (code !== 0) throw new Error(`The ${what} could not be stored in the keyring (exit code ${code})`);
    const found = await this.find(service, account);
    if (found.is === 'there' && (await this.lookup(service, account, what).catch(() => undefined)) === value) return;
    if (found.is === 'there') await this.clear(service, account, what);
    throw new Error(`The ${what} could not be stored in the keyring: it gave back something else${found.is === 'there' ? ', which was removed again' : ''}`);
  }

  /** Removes every item of this name. */
  async clear(service: string, account: string, what: string): Promise<void> {
    const { code } = await this.start(['clear', ...attributes(service, account)], `when asked to remove the ${what}. It may still be there`);
    const [open, locked] = await this.items(service, account);
    if (open.length + locked.length > 0) throw new Error(`The ${what} is still in the keyring (exit code ${code})${locked.length > 0 ? `, in a part that is locked. ${UNLOCK}` : ''}`);
  }

  /** Whether some program of the session has keyrings, or would be started for them. */
  private async isProvided(): Promise<boolean> {
    if (this.bus === undefined) return false;
    if (!this.bus.startsWith('unix:')) throw new NotKnown("the session's DBUS_SESSION_BUS_ADDRESS is not the address of a socket on this machine, so whether there is a keyring is not known");
    // Asked of the bus itself, because busctl prints an error only as a text for people.
    const ask = async (method: string, type: string, ...args: string[]) => (await this.ask(['call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', method, ...args], type) as unknown[])[0];
    if ((await ask('NameHasOwner', 'b', 's', NAME)) === true) return true;
    return strings(await ask('ListActivatableNames', 'as')).includes(NAME);
  }

  /** The state of the keyring that new items go to. */
  private async default(): Promise<KeyringState> {
    const all = strings(await this.ask(['get-property', NAME, ROOT, SERVICE, 'Collections'], 'ao')).filter(path => path !== SESSION_KEYRING);
    if (all.length === 0) return { is: 'none' };
    const path = strings(await this.ask(['call', NAME, ROOT, SERVICE, 'ReadAlias', 's', 'default'], 'o'))[0]!;
    if (!all.includes(path)) throw new NotKnown('there are keyrings, but none of them is the default one. Choose one in "Passwords and Keys"');
    const locked = await this.ask(['get-property', NAME, path, 'org.freedesktop.Secret.Collection', 'Locked'], 'b');
    if (typeof locked !== 'boolean') throw unexpected();
    return { is: locked ? 'locked' : 'open' };
  }

  /** The items of this name, those that can be read and those that are locked. */
  private async items(service: string, account: string): Promise<[open: string[], locked: string[]]> {
    const found = await this.ask(['call', NAME, ROOT, SERVICE, 'SearchItems', 'a{ss}', '2', ...attributes(service, account)], 'aoao');
    return [strings((found as unknown[])[0]), strings((found as unknown[])[1])];
  }

  /** What busctl answers, as `data` has it. Throws `NotKnown` for everything that is no answer in the expected form. */
  private async ask(args: string[], type: string): Promise<unknown> {
    if (!existsSync(this.busctl)) throw new NotKnown(`${this.busctl} is missing, which says whether there is a keyring and whether it is open. Install the package systemd`);
    const { code, stdout, timedOut } = await exec(this.busctl, ['--user', '--json=short', ...args], { cwd: '/', env: this.env, timeoutMs: this.timeoutMs });
    if (timedOut) throw new NotKnown(`the keyring did not answer within ${this.timeoutMs / 1000} seconds, so its state is not known`);
    if (code !== 0) throw new NotKnown(`the session's bus did not say whether there is a keyring (busctl ended with exit code ${code})`);
    try {
      const answer = JSON.parse(stdout) as { type?: unknown; data?: unknown };
      if (answer.type === type && answer.data !== undefined) return answer.data;
    } catch {
      // The same as another form.
    }
    throw unexpected();
  }

  /** Runs secret-tool. `when` says after "The keyring did not answer in time" what it was asked. */
  private async start(args: string[], when: string, input?: string): Promise<Pick<ExecResult, 'code' | 'stdout'>> {
    if (!existsSync(this.secretTool)) throw new Error('There is a keyring, but the program that reads and stores in it, secret-tool, is not installed. Install the package libsecret-tools: sudo apt install libsecret-tools');
    const place = { cwd: '/', env: this.env };
    const late = () => new Error(`The keyring did not answer in time ${when}`);
    if (input === undefined) {
      const result = await exec(this.secretTool, args, { ...place, timeoutMs: this.timeoutMs });
      if (result.timedOut) throw late();
      return result;
    }
    const running = flow(this.secretTool, args, { ...place, onOutput: () => {} });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      running.signal('SIGKILL');
    }, this.timeoutMs);
    try {
      await running.write(input);
      running.end();
      const code = await running.ended;
      if (timedOut) throw late();
      return { code, stdout: '' };
    } finally {
      clearTimeout(timer);
    }
  }
}

const attributes = (service: string, account: string): string[] => ['service', service, 'account', account];
const unexpected = (): NotKnown => new NotKnown('the keyring answered in a form that the factory does not know');

function strings(value: unknown): string[] {
  if (Array.isArray(value) && value.every(entry => typeof entry === 'string')) return value;
  throw unexpected();
}

async function known<T extends FoundPlace>(look: () => Promise<T>): Promise<T | { is: 'not known'; why: string }> {
  try {
    return await look();
  } catch (error) {
    if (error instanceof NotKnown) return { is: 'not known', why: error.message };
    throw error;
  }
}

/** The address of the first of these that is a socket. */
function addressOf(paths: string[]): string | undefined {
  const found = paths.find(path => lstatSync(path, { throwIfNoEntry: false })?.isSocket());
  // As the specification of D-Bus wants it: every other byte as its number.
  return found && `unix:path=${[...Buffer.from(found)].map(byte => (/[-0-9A-Za-z_/.]/.test(String.fromCharCode(byte)) ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, '0')}`)).join('')}`;
}
