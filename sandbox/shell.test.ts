// `wozka shell` in the real sbx, with the compiled factory and a terminal. docs/sandboxes.md.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { sessionOf } from '../src/platform.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { inTerminal } from '../test/terminal.ts';
import { installProgram, type RealFactory, realFactory } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(5 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
let at: RealFactory;
let program: string;

beforeAll(async () => {
  at = await realFactory(sbx);
  program = await installProgram(at.layout);
  await at.open();
});
afterAll(async () => {
  await at.end();
  expect(await sandboxNames(sbx)).toEqual(before);
});

const shell = (...args: string[]) =>
  inTerminal([program, 'shell', '12', ...args], '/', { ...sessionOf(process.env), HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, PATH: `${dirname(sbx)}:/usr/bin:/bin`, TERM: 'xterm-256color' });
const READY = 'Leave it with: exit';
const answer = (host: string, port: number) =>
  fetch(`http://${host}:${port}/hello.txt`, { signal: AbortSignal.timeout(3_000) }).then(response => response.text(), () => undefined);

test('an application in a shell answers on localhost only, and no longer after the shell', async () => {
  const others = Object.values(networkInterfaces()).flat().filter(address => address?.family === 'IPv4' && !address.internal).map(address => address!.address);
  if (others.length === 0) throw new Error('This test needs a machine that is connected to a network');
  const open = shell('--port', '3000');
  await open.until(READY);
  const port = Number(/Port 3000: http:\/\/localhost:(\d+)/.exec(open.text())![1]);
  open.type('echo "$(whoami) $(pwd)" > hello.txt; python3 -m http.server 3000 > /dev/null 2>&1 &');
  const deadline = Date.now() + 30_000;
  while ((await answer('localhost', port)) === undefined && Date.now() < deadline) await Bun.sleep(200);
  expect(await answer('localhost', port)).toBe(`agent ${at.folder}\n`);
  for (const address of others) expect({ address, answer: await answer(address, port) }).toEqual({ address, answer: undefined });
  open.type('exit 4');
  expect((await open.ended).code).toBe(4);
  expect(await answer('localhost', port)).toBeUndefined();

  // The next step starts the same sandbox again.
  const listed = await at.inside('sleep 1; echo step');
  expect(listed.stdout).toBe('step\n');
  expect(await answer('localhost', port)).toBeUndefined();
});

test('a step that starts closes the shell, and what was saved stays', async () => {
  const open = shell();
  await open.until(READY);
  open.type('echo kept > saved.txt; sleep 1000');
  while (!existsSync(join(at.folder, 'saved.txt'))) await Bun.sleep(100);
  const step = at.inside('cat saved.txt');
  const { code, text } = await open.ended;
  expect([code, text]).toEqual([1, expect.stringContaining('has started, so the shell was closed')]);
  expect((await step).stdout).toBe('kept\n');
  expect(readFileSync(join(at.folder, 'saved.txt'), 'utf8')).toBe('kept\n');
});
