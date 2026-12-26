import { exec, flow, SYSTEM_PATH } from '../exec.ts';
import { assertUsable, type CredentialStore } from './store.ts';

// The keychain of macOS. The only file that starts `security`.

const PROGRAM = '/usr/bin/security';
/** macOS can ask the developer whether something is allowed. */
const PATIENCE_MS = 120_000;
/** The exit code for an item that is not there. */
const NOT_FOUND = 44;
/** `security -i` takes 4,096 characters as one command, and what follows as the next one. */
const MAX_COMMAND = 4_000;

const place = () => ({ cwd: '/', env: { PATH: SYSTEM_PATH, HOME: process.env.HOME ?? '/' } });

/** The keychain of the developer. Only tests take another program. */
export const macStore = (program = PROGRAM): CredentialStore => ({
  read: (service, account, what) => readKeychain(service, account, what, program),
  store: async (service, account, value, what) => {
    await writeKeychain(service, account, value, what, program);
    return { in: 'keychain' };
  },
  remove: async (service, account, what) => {
    await removeFromKeychain(service, account, what, program);
    return true;
  },
  note: () => '',
});

/** One value of the keychain, or undefined when it is not there. `what` is how an error calls it. */
async function readKeychain(service: string, account: string, what: string, program: string): Promise<string | undefined> {
  // -g and not -w: that one shows a value with unusual characters in another form, without saying so.
  const { code, stderr, timedOut } = await exec(program, ['find-generic-password', '-g', '-s', service, '-a', account], { ...place(), timeoutMs: PATIENCE_MS });
  if (timedOut) throw new Error(`The keychain did not answer in time when asked for the ${what}`);
  if (code === NOT_FOUND) return undefined;
  const [, hex, text] = /^password: (?:0x([0-9A-F]+)(?: .*)?|"(.*)")$/m.exec(stderr) ?? [];
  const value = hex === undefined ? text : Buffer.from(hex, 'hex').toString();
  // What the program said is left out, because it can hold the value.
  if (code !== 0 || value === undefined) throw new Error(`The ${what} could not be read from the keychain (exit code ${code})`);
  assertUsable(value, `The ${what} in the keychain`);
  return value;
}

/**
 * Stores a value in the place of any other of that name, and reads it back. It goes to the program on standard input,
 * because the arguments of a program can be read by others. The program's own question for a value is not used: it keeps
 * the first 128 characters, and says nothing. What is not base64 goes as hexadecimal, so that nothing needs quotes.
 */
async function writeKeychain(service: string, account: string, value: string, what: string, program: string): Promise<void> {
  assertUsable(value, `The ${what}`);
  if (!/^[a-z0-9-]+$/.test(service) || !/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(account)) throw new Error(`The ${what} has a name that is not stored`);
  const form = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? `-w ${value}` : `-X ${Buffer.from(value).toString('hex')}`;
  const command = `add-generic-password -U -s ${service} -a ${account} ${form}\n`;
  if (command.length > MAX_COMMAND) throw new Error(`The ${what} is longer than the keychain's program takes in one piece, so it was not stored`);
  const security = flow(program, ['-i'], { ...place(), onOutput: () => {} });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    security.signal('SIGKILL');
  }, PATIENCE_MS);
  let code: number | null;
  try {
    await security.write(command);
    security.end();
    code = await security.ended;
  } finally {
    clearTimeout(timer);
  }
  if (timedOut) throw new Error(`The keychain did not answer in time when given the ${what}`);
  // The program can end with 0 after a command that failed, so what counts is what is there now. What it said is left out.
  if (code !== 0 || (await readKeychain(service, account, what, program)) !== value) throw new Error(`The ${what} could not be stored in the keychain (exit code ${code}). What is there now is not that value.`);
}

/** Removes a value. Another keychain of the user can hold one of the same name, so it goes on until none is found. */
async function removeFromKeychain(service: string, account: string, what: string, program: string): Promise<void> {
  for (let time = 0; time < 10; time++) {
    const { code, timedOut } = await exec(program, ['delete-generic-password', '-s', service, '-a', account], { ...place(), timeoutMs: PATIENCE_MS });
    if (timedOut) throw new Error(`The keychain did not answer in time when asked to remove the ${what}. It may still be there`);
    if (code === NOT_FOUND) return;
    if (code !== 0) throw new Error(`The ${what} could not be removed from the keychain (exit code ${code}). It may still be there`);
  }
  throw new Error(`The ${what} is still in the keychain, although it was removed several times`);
}
