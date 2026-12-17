import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { exec, flow } from '../src/exec.ts';
import { tempDir, writeProgram } from './helpers.ts';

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

test('a program in the terminal has the terminal, and its exit code comes back', async () => {
  const script = join(tempDir(), 'in-terminal.ts');
  await Bun.write(script, `import { inTerminal } from ${JSON.stringify(join(import.meta.dir, '..', 'src', 'exec.ts'))};
const code = await inTerminal('/bin/sh', ['-c', 'if [ -t 0 ] && [ -t 1 ]; then read -r line; echo "terminal: $line"; exit 7; fi; exit 1'], { cwd: '/', env: {} });
process.exit(code ?? 99);
`);
  // `script` gives the program a terminal, also in a test that has none.
  const asked = writeProgram(join(tempDir(), 'asked'), `#!/bin/sh\n(sleep 1; echo hello) | /usr/bin/script -qe /dev/null ${process.execPath} --no-env-file ${script}\n`);
  const result = await exec(asked, [], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 20_000 });
  expect(result.stdout).toContain('terminal: hello');
  expect(result.code).toBe(7);
});
