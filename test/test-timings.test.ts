// The limit of 4 minutes per test file: scripts/test-timings.ts (spec test-harness, "No test file takes longer than four
// minutes"). The run itself is tried on a few small tests of its own, with a limit of a fraction of a second.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, LIMIT_MS, readTimings, shown } from '../scripts/test-timings.ts';
import { tempDir } from './helpers.ts';

// The runs below start Bun again, beside a full run.
setDefaultTimeout(60_000);

const SCRIPT = join(import.meta.dir, '..', 'scripts', 'test-timings.ts');

/** A timings file as Bun writes it, with these durations. */
function timingsOf(files: Record<string, number>): string {
  const path = join(tempDir(), 'timings.json');
  writeFileSync(path, JSON.stringify({ version: 1, files }, null, 2));
  return path;
}

describe('the check of the timings', () => {
  test('every file within the limit: it passes and says how many files there are', () => {
    expect(check(timingsOf({ 'test/a.test.ts': 1_000, 'test/b.test.ts': 200_000 }))).toEqual({ passed: true, text: 'Each of the 2 test files took at most 4 min 0 s.' });
  });

  test('a file at 4 minutes and 10 seconds: it fails and names the file with its duration', () => {
    const result = check(timingsOf({ 'test/a.test.ts': 1_000, 'test/slow.test.ts': 250_000, 'test/slower.test.ts': 300_400 }));
    expect(result.passed).toBe(false);
    expect(result.text).toBe('These test files took longer than 4 min 0 s. Split each in two: docs/testing.md.\n  test/slower.test.ts: 5 min 1 s\n  test/slow.test.ts: 4 min 10 s');
  });

  test('a file exactly at the limit passes; a millisecond more fails', () => {
    expect(check(timingsOf({ 'test/a.test.ts': LIMIT_MS })).passed).toBe(true);
    expect(check(timingsOf({ 'test/a.test.ts': LIMIT_MS + 1 })).text).toContain('test/a.test.ts: 4 min 1 s');
  });

  test('a missing or malformed timings file fails, and says to write it again', () => {
    const dir = tempDir();
    expect(() => readTimings(join(dir, 'none.json'))).toThrow('There are no timings in');
    for (const [name, text] of [
      ['not-json', '{'],
      ['no-version', JSON.stringify({ files: {} })],
      ['a-string', JSON.stringify({ version: 1, files: { 'test/a.test.ts': '1000' } })],
      ['an-array', JSON.stringify({ version: 1, files: [] })],
      ['null', 'null'],
    ] as const) {
      writeFileSync(join(dir, name), text);
      expect(() => check(join(dir, name))).toThrow('Run bun run test:timings');
    }
  });

  test('durations as people read them', () => {
    expect([0, 999, 1_000, 59_001, 60_000, 250_000].map(shown)).toEqual(['0 min 0 s', '0 min 1 s', '0 min 1 s', '1 min 0 s', '1 min 0 s', '4 min 10 s']);
  });
});

describe('bun run test:timings', () => {
  test('with a failing test: the durations are still written, the file over the limit is named, and it exits 1', async () => {
    const dir = tempDir();
    const tests = join(dir, 'tests');
    mkdirSync(tests);
    // Far from the limit either way, so that the load of a full run beside it changes nothing.
    writeFileSync(join(tests, 'slow.test.ts'), "import { test } from 'bun:test';\ntest('slow', async () => { await Bun.sleep(6000); }, 20000);\n");
    writeFileSync(join(tests, 'failing.test.ts'), "import { expect, test } from 'bun:test';\ntest('failing', () => { expect(1).toBe(2); });\n");
    const timings = join(dir, 'timings.json');
    // A file that is gone since the last run: its duration is dropped.
    writeFileSync(timings, JSON.stringify({ version: 1, files: { [join(tests, 'split.test.ts')]: 999_999 } }));
    const child = Bun.spawn([process.execPath, '--no-env-file', SCRIPT, '--run', '--tests', tests, '--timings', timings, '--limit-ms', '3000'], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
    const [code, err] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(code).toBe(1);
    const files = Object.keys(JSON.parse(readFileSync(timings, 'utf8')).files);
    expect(files.map(file => file.split('/').at(-1)).sort()).toEqual(['failing.test.ts', 'slow.test.ts']);
    expect(err).toMatch(/took longer than 0 min 3 s\. .*\n {2}\S*slow\.test\.ts: \d+ min \d+ s$/m);
    expect(err).not.toMatch(/failing\.test\.ts: |split\.test\.ts/);
  });

  test('of the end-to-end tests: the durations are written, one of a file that is gone is dropped, and no limit counts', async () => {
    const dir = tempDir();
    const tests = join(dir, 'tests');
    mkdirSync(tests);
    writeFileSync(join(tests, 'quick.test.ts'), "import { test } from 'bun:test';\ntest('quick', async () => { await Bun.sleep(50); });\n");
    const timings = join(dir, 'timings.json');
    writeFileSync(timings, JSON.stringify({ version: 1, files: { [join(tests, 'renamed.test.ts')]: 1_000 } }));
    const run = async (folder: string) => {
      const child = Bun.spawn([process.execPath, '--no-env-file', SCRIPT, '--e2e', '--tests', folder, '--timings', timings, '--limit-ms', '1'], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
      const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
      return { code, out };
    };
    const { code, out } = await run(tests);
    expect(code).toBe(0);
    expect(out).toContain('renamed.test.ts is gone');
    expect(Object.keys(JSON.parse(readFileSync(timings, 'utf8')).files).map(file => file.split('/').at(-1))).toEqual(['quick.test.ts']);
    // A failed test still counts.
    writeFileSync(join(tests, 'failing.test.ts'), "import { expect, test } from 'bun:test';\ntest('failing', () => { expect(1).toBe(2); });\n");
    expect((await run(tests)).code).not.toBe(0);
  });

  test('all tests pass and every file is within the limit: it exits 0', async () => {
    const dir = tempDir();
    const tests = join(dir, 'tests');
    mkdirSync(tests);
    writeFileSync(join(tests, 'quick.test.ts'), "import { test } from 'bun:test';\ntest('quick', () => {});\n");
    const timings = join(dir, 'timings.json');
    const child = Bun.spawn([process.execPath, '--no-env-file', SCRIPT, '--run', '--tests', tests, '--timings', timings], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH ?? '' } });
    const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    expect(code).toBe(0);
    expect(out).toContain('Each of the 1 test files took at most 4 min 0 s.');
  });
});
