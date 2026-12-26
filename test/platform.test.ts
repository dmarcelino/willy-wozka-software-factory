import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { archonPackageFile, factoryFile, PLATFORM_NAMES, platformOf, PLATFORMS, sessionOf } from '../src/platform.ts';

test.each([
  ['darwin', 'arm64', 'darwin-arm64', 'bun-darwin-arm64'],
  ['linux', 'x64', 'linux-x64', 'bun-linux-x64'],
  ['linux', 'arm64', 'linux-arm64', 'bun-linux-arm64'],
] as const)('%s on %s is supported, and the names of its files follow from it', (os, arch, name, target) => {
  expect(platformOf(os, arch)).toBe(name);
  expect(PLATFORMS[name].target).toBe(target);
  expect([factoryFile(name), archonPackageFile(name)]).toEqual([`wozka-${name}`, `archon-package-${name}.tar.gz`]);
});

test('there are three, and any other is refused with the supported ones', () => {
  expect(PLATFORM_NAMES).toHaveLength(3);
  for (const [os, arch] of [['darwin', 'x64'], ['win32', 'x64'], ['linux', 'riscv64']] as const) {
    expect(() => platformOf(os, arch)).toThrow(`does not run on ${os} on ${arch}. It runs on macOS on Apple silicon, Linux on x64, Linux on arm64.`);
  }
});

const SESSION = {
  XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', XDG_CONFIG_HOME: '/home/ana/settings', XDG_STATE_HOME: '/home/ana/state',
};

test("on Linux the session's four variables are passed on, by name", () => {
  expect(sessionOf({ ...SESSION, GITHUB_TOKEN: 'made-up', XDG_DATA_HOME: '/home/ana/data' }, 'linux')).toEqual(SESSION);
  expect(sessionOf({}, 'linux')).toEqual({});
});

test('a folder without its full path and a bus that is no socket on this machine are not passed on', () => {
  for (const folder of ['settings', './settings', '~/settings', '']) {
    expect(sessionOf({ XDG_RUNTIME_DIR: folder, XDG_CONFIG_HOME: folder, XDG_STATE_HOME: folder }, 'linux')).toEqual({});
  }
  for (const address of ['tcp:host=127.0.0.1,port=1', 'autolaunch:', '/run/user/1000/bus', '']) expect(sessionOf({ DBUS_SESSION_BUS_ADDRESS: address }, 'linux')).toEqual({});
});

test('on macOS nothing is passed on', () => {
  expect(sessionOf(SESSION, 'darwin')).toEqual({});
});

test('no other file names a platform', () => {
  const root = join(import.meta.dir, '..');
  // This test, and those that mean exactly that name.
  const allowed = ['src/platform.ts', 'test/platform.test.ts', 'test/release.test.ts'];
  const naming = ['src', 'scripts', 'test', 'e2e', 'sandbox'].flatMap(folder =>
    readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter(name => /\.(ts|sh|py)$/.test(name))
      .map(name => join(folder, name))
      .filter(name => /(darwin|linux)-(arm64|x64)/.test(readFileSync(join(root, name), 'utf8')))
  );
  expect(naming.filter(name => !allowed.includes(name))).toEqual([]);
});
