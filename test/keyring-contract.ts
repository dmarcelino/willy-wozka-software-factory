// What the factory takes for granted about `busctl`, `secret-tool` and the keyring behind them, for every state that the
// change linux-trial found. test/keyring.test.ts runs it with the stand-ins, and in CI on Linux with the real ones.
import { expect, test } from 'bun:test';
import { Keyring, KEYRING_TIMEOUT_MS, MAX_VALUE_BYTES } from '../src/credentials/keyring.ts';
import { exec } from '../src/exec.ts';
import type { KeyringIs, KeyringUnderTest } from './stand-in-keyring.ts';

const [SERVICE, WHAT] = ['wozka-test', 'made-up token'];
const VALUE = 'made-up "value" with spaces, $signs and ü';
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

/** `make` gives a keyring in this state. A locked one holds an item for the account `there`. */
export function keyringContract(make: (state: KeyringIs) => Promise<KeyringUnderTest>): void {
  const keyringOf = async (state: KeyringIs) => {
    const { env, place } = await make(state);
    return { env, place, keyring: new Keyring(env, place) };
  };

  test.each(['no bus', 'no program', 'no keyring'] as const)('%s: there is no keyring to reach', async state => {
    const { keyring } = await keyringOf(state);
    expect(await keyring.state()).toEqual({ is: 'none' });
    expect(await keyring.find(SERVICE, 'there')).toEqual({ is: 'none' });
  });

  test('locked: nothing can be stored, and an item that is there is told from one that can be read', async () => {
    const { keyring } = await keyringOf('locked');
    expect(await keyring.state()).toEqual({ is: 'locked' });
    expect(await keyring.find(SERVICE, 'there')).toEqual({ is: 'locked' });
    expect(await keyring.find(SERVICE, 'not-there')).toEqual({ is: 'locked' });
  });

  test('open: a value is stored, found, read as it was, replaced and removed', async () => {
    const { keyring } = await keyringOf('open');
    expect(await keyring.state()).toEqual({ is: 'open' });
    const account = 'github.com/acme/webshop';
    expect(await keyring.find(SERVICE, account)).toEqual({ is: 'open' });
    await keyring.store(SERVICE, account, VALUE, WHAT);
    expect(await keyring.find(SERVICE, account)).toEqual({ is: 'there' });
    expect(await keyring.lookup(SERVICE, account, WHAT)).toBe(VALUE);
    // Neither the account nor the service alone leads to it.
    expect(await keyring.find(SERVICE, 'github.com/acme/api')).toEqual({ is: 'open' });
    expect(await keyring.find('wozka', account)).toEqual({ is: 'open' });
    await keyring.store(SERVICE, account, 'another', WHAT);
    expect(await keyring.lookup(SERVICE, account, WHAT)).toBe('another');
    await keyring.clear(SERVICE, account, WHAT);
    expect(await keyring.find(SERVICE, account)).toEqual({ is: 'open' });
  });

  test('the longest value that is taken comes back whole, and a longer one is refused before the call', async () => {
    const { env, place, keyring } = await keyringOf('open');
    const long = 'x'.repeat(MAX_VALUE_BYTES);
    await keyring.store(SERVICE, 'long', long, WHAT);
    expect(await keyring.lookup(SERVICE, 'long', WHAT)).toBe(long);
    expect(await messageOf(keyring.store(SERVICE, 'longer', `${long}x`, WHAT))).toContain('is longer than the 8000 bytes');
    expect(await keyring.find(SERVICE, 'longer')).toEqual({ is: 'open' });
    // Why: secret-tool cuts it and ends with 0.
    const tool = place.secretTool ?? '/usr/bin/secret-tool';
    const cut = Bun.spawn([tool, 'store', '--label=made up', 'service', SERVICE, 'account', 'cut'], { env: { PATH: '/usr/bin:/bin', ...env }, stdin: new Blob(['x'.repeat(9_000)]), stdout: 'ignore', stderr: 'ignore' });
    expect(await cut.exited).toBe(0);
    const { stdout } = await exec(tool, ['lookup', 'service', SERVICE, 'account', 'cut'], { cwd: '/', env: { PATH: '/usr/bin:/bin', ...env }, timeoutMs: KEYRING_TIMEOUT_MS });
    // 8,191 bytes in the trial of the change linux-trial, and 8,192 in the first run in CI. What counts is that a value
    // that the factory takes is never cut, and that a longer one would be, without a word.
    expect(stdout.length).toBeGreaterThan(MAX_VALUE_BYTES);
    expect(stdout.length).toBeLessThan(9_000);
  });

  test('no answer: it is given up after 10 seconds, and the state is not known', async () => {
    const { keyring } = await keyringOf('hangs');
    const started = performance.now();
    expect(await keyring.state()).toEqual({ is: 'not known', why: 'the keyring did not answer within 10 seconds, so its state is not known' });
    const took = performance.now() - started;
    expect(took).toBeGreaterThanOrEqual(KEYRING_TIMEOUT_MS - 50);
    expect(took).toBeLessThan(KEYRING_TIMEOUT_MS + 4_000);
  }, 30_000);
}
