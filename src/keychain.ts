import { exec, SYSTEM_PATH } from './exec.ts';

/** Under this service the secrets for sandboxes are in the keychain. */
const SERVICE = 'wozka';
const PROGRAM = '/usr/bin/security';

/** Reads a secret by its name. Throws with the name, and never with a value. */
export type Keychain = (name: string) => Promise<string>;

/** The keychain of macOS. The factory only reads it. Only tests take another program. */
export function macKeychain(program = PROGRAM): Keychain {
  return async name => {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(name)) throw new Error(`${JSON.stringify(name.slice(0, 100))} cannot be the name of a secret in the keychain`);
    const value = await readKeychain(SERVICE, name, `secret ${name}`, program);
    if (value === undefined) {
      throw new Error(`The keychain has no secret ${name}. Add it, and type the value when asked: ${addCommand(SERVICE, name)}`);
    }
    return value;
  };
}

/** What the developer runs to add a value. It asks for the value, so that no history of commands holds it. */
export const addCommand = (service: string, account: string): string => `security add-generic-password -s ${service} -a ${account} -w`;

/** One value of the keychain, or undefined when it is not there. `what` is how an error calls it. */
export async function readKeychain(service: string, account: string, what: string, program = PROGRAM): Promise<string | undefined> {
  // -g and not -w: that one shows a value with unusual characters in another form, without saying so.
  const { code, stderr, timedOut } = await exec(program, ['find-generic-password', '-g', '-s', service, '-a', account], {
    cwd: '/',
    env: { PATH: SYSTEM_PATH, HOME: process.env.HOME ?? '/' },
    // macOS can ask the developer whether this is allowed.
    timeoutMs: 120_000,
  });
  if (timedOut) throw new Error(`The keychain did not answer in time when asked for the ${what}`);
  if (code === 44) return undefined;
  const [, hex, text] = /^password: (?:0x([0-9A-F]+)(?: .*)?|"(.*)")$/m.exec(stderr) ?? [];
  const value = hex === undefined ? text : Buffer.from(hex, 'hex').toString();
  // What the program said is left out, because it can hold the value.
  if (code !== 0 || value === undefined) throw new Error(`The ${what} could not be read from the keychain (exit code ${code})`);
  if (value === '' || /[\0\r\n]/.test(value)) throw new Error(`The ${what} in the keychain is empty or has a line break, so it cannot be used`);
  return value;
}
