import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { exec, flow } from '../src/exec.ts';
import { tempDir } from './helpers.ts';
import { inTerminal } from './terminal.ts';

const place = { cwd: '/', env: { PATH: '/usr/bin:/bin' } };

describe('a program whose input and output flow', () => {
  test('a large output arrives unchanged, the first part while the program runs', async () => {
    const hash = new Bun.CryptoHasher('sha256');
    let size = 0;
    let whileRunning = false;
    let running = true;
    const lines = 400_000;
    const program = flow('/bin/sh', ['-c', `echo first; read -r go; seq 1 ${lines}`], {
      ...place,
      onOutput: async chunk => {
        if (size === 0) {
          whileRunning = running;
          void program.write('go\n');
        }
        size += chunk.length;
        hash.update(chunk);
        if (size % 7 === 0) await Bun.sleep(0);
      },
    });
    expect(await program.ended).toBe(0);
    running = false;
    expect(whileRunning).toBe(true);
    const expected = `first\n${Array.from({ length: lines }, (_, i) => `${i + 1}\n`).join('')}`;
    expect({ size, hash: hash.digest('hex') }).toEqual({ size: expected.length, hash: new Bun.CryptoHasher('sha256').update(expected).digest('hex') });
  });

  test('the program waits while its output is not handled', async () => {
    let seen = 0;
    const program = flow('/bin/sh', ['-c', 'head -c 3000000 /dev/zero; echo done >&2'], {
      ...place,
      onOutput: async chunk => {
        if (seen === 0) await Bun.sleep(300);
        seen += chunk.length;
      },
      onError: () => expect(seen).toBeGreaterThan(0),
    });
    await program.ended;
    expect(seen).toBe(3_000_000);
  });

  test('input reaches it, and it ends when the input does', async () => {
    let output = '';
    const program = flow('/bin/cat', [], { ...place, onOutput: chunk => void (output += chunk) });
    void program.write('one\n');
    void program.write(Buffer.from('two\n'));
    program.end();
    expect(await program.ended).toBe(0);
    expect(output).toBe('one\ntwo\n');
  });

  test('input for a program that does not read is no error', async () => {
    const program = flow('/usr/bin/true', [], { ...place, onOutput: () => {} });
    expect(await program.ended).toBe(0);
    await program.write('x'.repeat(1_000_000));
    program.end();
    await Bun.sleep(50);
  });

  test('a signal reaches it and what it started', async () => {
    let output = '';
    // The second program says it, because a signal between its start and its first line would be lost on it.
    const script = `trap "echo got it; exit 3" TERM; sh -c 'echo ready; exec sleep 30' & wait`;
    const program = flow('/bin/sh', ['-c', script], {
      ...place,
      onOutput: chunk => {
        output += chunk;
        if (String(chunk).includes('ready')) program.signal('SIGTERM');
      },
    });
    const started = performance.now();
    expect(await program.ended).toBe(3);
    expect(output).toBe('ready\ngot it\n');
    expect(performance.now() - started).toBeLessThan(10_000);
    program.signal('SIGTERM');
  });

  test('one that cannot be started throws', async () => {
    await expect(flow('/no/such/program', [], { ...place, onOutput: () => {} }).ended).rejects.toThrow('/no/such/program');
  });
});

// On macOS, Bun can report the end of a program before `spawn` gives it back, or never (oven-sh/bun, issue 45483). It does so
// too rarely to wait for it, so these tests imitate it.
describe('the end of a program that is reported early, or never', () => {
  const real = Bun.spawn;
  const spawned = (change: (child: Bun.Subprocess) => Bun.Subprocess) =>
    spyOn(Bun, 'spawn').mockImplementation(((...args: Parameters<typeof real>) => change(real(...args))) as typeof real);
  let spy: ReturnType<typeof spawned> | undefined;
  afterEach(() => void spy?.mockRestore());
  const early = () =>
    (spy = spawned(child => {
      Bun.sleepSync(200);
      return child;
    }));
  const never = () => (spy = spawned(child => new Proxy(child, { get: (its, key) => (key === 'exited' ? new Promise(() => {}) : Reflect.get(its, key, its)) })));

  test('early: the result and the output are there', async () => {
    early();
    expect(await exec('/bin/sh', ['-c', 'echo out; echo err >&2; exit 3'], { ...place, timeoutMs: 5_000 })).toEqual({ code: 3, stdout: 'out\n', stderr: 'err\n', timedOut: false });
    let output = '';
    const program = flow('/bin/sh', ['-c', 'echo out; exit 3'], { ...place, onOutput: chunk => void (output += chunk) });
    expect(await program.ended).toBe(3);
    expect(output).toBe('out\n');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test('never: the time limit ends the wait all the same, and the output so far is kept', async () => {
    never();
    const started = performance.now();
    expect(await exec('/bin/sh', ['-c', 'echo out'], { ...place, timeoutMs: 300 })).toEqual({ code: null, stdout: 'out\n', stderr: '', timedOut: true });
    expect(performance.now() - started).toBeLessThan(4_000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test('never: so does a signal, and the time that a program gets to end', async () => {
    never();
    const started = performance.now();
    const stopped = exec('/bin/sleep', ['30'], { ...place, timeoutMs: 30_000, graceMs: 200, signal: AbortSignal.timeout(100) });
    expect(await stopped).toMatchObject({ code: null, timedOut: true });
    expect(performance.now() - started).toBeLessThan(4_000);
  });
});

describe('a program with a time limit', () => {
  test('one that a signal ended has no exit code', async () => {
    expect(await exec('/bin/sh', ['-c', 'echo out; kill -TERM $$'], { ...place, timeoutMs: 5_000 })).toEqual({ code: null, stdout: 'out\n', stderr: '', timedOut: false });
  });

  test('past the limit, an output that something outside its group holds open is not waited for', async () => {
    const started = performance.now();
    // The one that stays leads a group of its own.
    const script = `echo out; /usr/bin/python3 -c 'import os, time; os.setsid(); print("own group", flush=True); time.sleep(8)' & wait`;
    expect(await exec('/bin/sh', ['-c', script], { ...place, timeoutMs: 2_000 })).toEqual({ code: null, stdout: 'out\nown group\n', stderr: '', timedOut: true });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test('one that cannot be started throws', async () => {
    await expect(exec('/no/such/program', [], { ...place, timeoutMs: 5_000 })).rejects.toThrow('/no/such/program');
  });
});

test('a program in the terminal has the terminal, and its exit code comes back', async () => {
  const script = join(tempDir(), 'in-terminal.ts');
  await Bun.write(script, `import { inTerminal } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'exec.ts'))};
const code = await inTerminal('/bin/sh', ['-c', 'if [ -t 0 ] && [ -t 1 ]; then read -r line; echo "terminal: $line"; exit 7; fi; exit 1'], { cwd: '/', env: {} });
process.exit(code ?? 99);
`);
  const terminal = inTerminal([process.execPath, '--no-env-file', script], '/', { PATH: '/usr/bin:/bin' });
  terminal.type('hello');
  const { code, text } = await terminal.ended;
  expect(text).toContain('terminal: hello');
  expect(code).toBe(7);
});
