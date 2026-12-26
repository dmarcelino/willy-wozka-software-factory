// The keyring of Linux: src/credentials/keyring.ts. With stand-ins for its programs, and with WOZKA_TEST_KEYRING=1 with the
// real ones: docs/testing.md. Then only the contract runs, which is what both have in common.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Keyring } from '../src/credentials/keyring.ts';
import { tempDir } from './helpers.ts';
import { keyringContract } from './keyring-contract.ts';
import { assertOwnBus, endKeyrings, realKeyring } from './real-keyring.ts';
import { type KeyringIs, standInKeyring } from './stand-in-keyring.ts';

setDefaultTimeout(60_000);

const real = process.env.WOZKA_TEST_KEYRING === '1';
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

describe(`the keyring, with ${real ? 'the real programs' : 'stand-ins'}`, () => {
  afterEach(endKeyrings);
  keyringContract(real ? realKeyring : async (state: KeyringIs) => {
    const made = standInKeyring(state);
    if (state === 'locked') made.set('wozka-test', 'there', 'made-up-value');
    return made;
  });
});

test('the tests with the real programs refuse a bus that they did not start', () => {
  const own = join(tempDir());
  expect(() => assertOwnBus({ HOME: own, DBUS_SESSION_BUS_ADDRESS: `unix:path=${own}/bus` })).not.toThrow();
  for (const address of [undefined, 'unix:path=/run/user/1000/bus', `unix:path=${own}/other/bus`, 'unix:abstract=/tmp/x']) {
    expect(() => assertOwnBus({ HOME: own, DBUS_SESSION_BUS_ADDRESS: address })).toThrow('only on a bus that they started themselves');
  }
  expect(() => assertOwnBus({ HOME: '/home/ana', DBUS_SESSION_BUS_ADDRESS: `unix:path=${own}/bus` })).toThrow();
});

describe.if(!real)('what is not known is never taken for "no keyring"', () => {
  test.each([
    ['no default', 'none of them is the default one'],
    ['other answer', 'in a form that the factory does not know'],
  ] as const)('%s', async (state, says) => {
    const made = standInKeyring('open');
    made.become(state);
    expect(await new Keyring(made.env, made.place).state()).toEqual({ is: 'not known', why: expect.stringContaining(says) });
  });

  test('a bus that does not answer, or one that is not on this machine', async () => {
    const made = standInKeyring('open');
    made.become('no bus');
    expect(await new Keyring(made.env, made.place).state()).toEqual({ is: 'not known', why: expect.stringContaining('exit code 1') });
    expect(await new Keyring({ DBUS_SESSION_BUS_ADDRESS: 'tcp:host=127.0.0.1' }, made.place).state()).toEqual({ is: 'not known', why: expect.stringContaining('is not the address of a socket on this machine') });
  });

  test('busctl is missing: that is said with its package, and only when there is a bus', async () => {
    const made = standInKeyring('open');
    const place = { ...made.place, busctl: '/not/there/busctl' };
    expect(await new Keyring(made.env, place).state()).toEqual({ is: 'not known', why: expect.stringContaining('Install the package systemd') });
    expect(await new Keyring({}, place).state()).toEqual({ is: 'none' });
  });

  test('secret-tool is missing: that is said with its package', async () => {
    const made = standInKeyring('open');
    const keyring = new Keyring(made.env, { ...made.place, secretTool: '/not/there/secret-tool' });
    expect(await messageOf(keyring.store('wozka', 'a', 'b', 'secret a'))).toContain('sudo apt install libsecret-tools');
  });

  test("without a variable, the session's bus is found where systemd has it", async () => {
    const made = standInKeyring('open');
    const runtime = tempDir();
    const server = Bun.listen({ unix: join(runtime, 'bus'), socket: { data() {} } });
    mkdirSync(join(runtime, 'empty'));
    try {
      expect(await new Keyring({}, { ...made.place, socket: join(runtime, 'bus') }).state()).toEqual({ is: 'open' });
      expect(await new Keyring({ XDG_RUNTIME_DIR: runtime }, made.place).state()).toEqual({ is: 'open' });
      expect(await new Keyring({ XDG_RUNTIME_DIR: join(runtime, 'empty') }, made.place).state()).toEqual({ is: 'none' });
    } finally {
      server.stop(true);
    }
  });

  test('a value that comes back different is an error, and does not stay', async () => {
    const made = standInKeyring('open', { instead: 'cut' });
    const message = await messageOf(new Keyring(made.env, made.place).store('wozka', 'a', 'made-up-value', 'secret a'));
    expect(message).toContain('gave back something else, which was removed again');
    expect(message).not.toContain('made-up-value');
    expect(made.items()).toEqual([]);
  });
});
