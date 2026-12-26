// The real `busctl`, `secret-tool` and gnome-keyring, each time on a bus and with a keyring of their own in a temporary
// folder. Nothing here can reach the session of the person who runs the tests: the only bus is one that this file started,
// which starts no other program, and the keyring gets another home folder.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { tempDir } from './helpers.ts';
import type { KeyringIs, KeyringUnderTest } from './stand-in-keyring.ts';

const started: Bun.Subprocess[] = [];
const [DBUS, KEYRING, BUSCTL] = ['/usr/bin/dbus-daemon', '/usr/bin/gnome-keyring-daemon', '/usr/bin/busctl'];

/** Ends every program that this file started. */
export async function endKeyrings(): Promise<void> {
  for (const program of started.splice(0)) {
    program.kill('SIGKILL');
    await program.exited;
  }
}

/** Throws unless this is the environment of a bus in a folder of the tests. */
export function assertOwnBus(env: Readonly<Record<string, string | undefined>>): void {
  const at = /^unix:path=(\/.+)\/bus$/.exec(env.DBUS_SESSION_BUS_ADDRESS ?? '')?.[1];
  if (at === undefined || !/\/wozka-test-[^/]+$/.test(at) || env.HOME !== at) throw new Error('The tests of the keyring run only on a bus that they started themselves');
}

export async function realKeyring(state: KeyringIs): Promise<KeyringUnderTest> {
  const missing = [DBUS, KEYRING, BUSCTL, '/usr/bin/secret-tool'].filter(program => !existsSync(program));
  if (missing.length > 0) throw new Error(`The tests with the real keyring need ${missing.join(', ')}`);
  const dir = tempDir();
  const place = { socket: join(dir, 'no-socket') };
  if (state === 'no bus') return { env: { HOME: dir }, place };

  // Without a folder for services: this bus starts nothing by itself.
  writeFileSync(join(dir, 'bus.conf'), `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=${dir}/bus</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
  const env = { HOME: dir, XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${dir}/bus` };
  assertOwnBus(env);
  mkdirSync(join(dir, 'data'));
  const programs = { ...env, XDG_DATA_HOME: join(dir, 'data'), PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' };
  started.push(Bun.spawn([DBUS, `--config-file=${dir}/bus.conf`, '--nofork', '--nopidfile'], { env: programs, stdio: ['ignore', 'ignore', 'inherit'] }));
  const busctl = (...args: string[]) => exec(BUSCTL, ['--user', '--json=short', ...args], { cwd: '/', env: programs, timeoutMs: 5_000 });
  const until = async (what: string, done: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await done()) return;
      await Bun.sleep(100);
    }
    throw new Error(`Within 10 seconds ${what}`);
  };
  const has = async () => (await busctl('call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', 'org.freedesktop.secrets')).stdout;
  await until('the bus did not start', async () => (await has()).includes('false'));
  if (state === 'no program') return { env, place };

  // With --unlock it makes the keyring "login", with the password on its standard input.
  const makes = state !== 'no keyring';
  const daemon = Bun.spawn([KEYRING, '--foreground', '--components=secrets', ...(makes ? ['--unlock'] : [])], { env: programs, stdin: makes ? new Blob(['made-up-password']) : 'ignore', stdout: 'ignore', stderr: 'inherit' });
  started.push(daemon);
  await until('the keyring did not start', async () => (await has()).includes('true'));
  const login = '/org/freedesktop/secrets/collection/login';
  if (makes) await until('no keyring was made', async () => (await busctl('get-property', 'org.freedesktop.secrets', login, 'org.freedesktop.Secret.Collection', 'Locked')).stdout.includes('false'));
  if (state === 'locked') {
    const stored = Bun.spawn(['/usr/bin/secret-tool', 'store', '--label=made up', 'service', 'wozka-test', 'account', 'there'], { env: programs, stdin: new Blob(['made-up-value']), stdout: 'ignore', stderr: 'inherit' });
    if ((await stored.exited) !== 0) throw new Error('secret-tool could not store the item for the test');
    await busctl('call', 'org.freedesktop.secrets', '/org/freedesktop/secrets', 'org.freedesktop.Secret.Service', 'Lock', 'ao', '1', login);
  }
  if (state === 'hangs') daemon.kill('SIGSTOP');
  return { env, place };
}
