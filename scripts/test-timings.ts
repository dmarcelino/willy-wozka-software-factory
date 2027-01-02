// The limit of 4 minutes per unit test file in a local run at 8 files at a time: docs/testing.md and design decision 2 of
// the change faster-unit-tests. `bun run test:timings` runs this with --run: the unit tests at 8 files at a time, which
// update test/timings.json, then the check of that file. Without --run, only the check.
// `bun run test:e2e:timings` runs it with --e2e: the end-to-end tests at 3 files at a time, which update e2e/timings.json. They have no limit.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from './pins.ts';

export const LIMIT_MS = 4 * 60_000;
export const TIMINGS = 'test/timings.json';
export const E2E_TIMINGS = 'e2e/timings.json';

/** A duration as people read it: 250,000 ms is "4 min 10 s". A part of a second counts as a whole one. */
export function shown(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** Each file's duration in ms, from what Bun's --update-timings wrote. Throws, naming the file, for anything else. */
export function readTimings(path: string): Record<string, number> {
  if (!existsSync(path)) throw new Error(`There are no timings in ${path}. Run bun run test:timings.`);
  let found: unknown;
  try {
    found = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} is no JSON. Run bun run test:timings to write it again.`);
  }
  const files = (found as { version?: unknown; files?: unknown } | null)?.files;
  const valid =
    (found as { version?: unknown } | null)?.version === 1 &&
    typeof files === 'object' && files !== null && !Array.isArray(files) &&
    Object.values(files).every(ms => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0);
  if (!valid) throw new Error(`${path} is not as Bun writes timings. Run bun run test:timings to write it again.`);
  return files as Record<string, number>;
}

/**
 * Drops the durations of test files that are gone, such as one that was split in two: Bun keeps every file it read.
 * Paths are those of a run in `root`.
 */
export function forgetGone(path: string, root = ROOT): string[] {
  const found = JSON.parse(readFileSync(path, 'utf8')) as { files: Record<string, number> };
  const gone = Object.keys(readTimings(path)).filter(file => !existsSync(resolve(root, file)));
  if (gone.length === 0) return [];
  for (const file of gone) delete found.files[file];
  writeFileSync(path, `${JSON.stringify(found, null, 2)}\n`);
  return gone;
}

/** The lines that say each file over the limit, slowest first: none when every file is within it. */
export function overLimit(timings: Record<string, number>, limitMs = LIMIT_MS): string[] {
  return Object.entries(timings)
    .filter(([, ms]) => ms > limitMs)
    .sort(([, a], [, b]) => b - a)
    .map(([file, ms]) => `  ${file}: ${shown(ms)}`);
}

/** The check of a timings file: what to say, and whether it passed. */
export function check(path: string, limitMs = LIMIT_MS): { passed: boolean; text: string } {
  const timings = readTimings(path);
  const over = overLimit(timings, limitMs);
  if (over.length === 0) return { passed: true, text: `Each of the ${Object.keys(timings).length} test files took at most ${shown(limitMs)}.` };
  return { passed: false, text: `These test files took longer than ${shown(limitMs)}. Split each in two: docs/testing.md.\n${over.join('\n')}` };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { run: { type: 'boolean' }, e2e: { type: 'boolean' }, timings: { type: 'string' }, tests: { type: 'string' }, 'limit-ms': { type: 'string' } },
    strict: true,
  });
  const timings = values.timings ?? join(ROOT, values.e2e ? E2E_TIMINGS : TIMINGS);
  const limitMs = values['limit-ms'] === undefined ? LIMIT_MS : Number(values['limit-ms']);
  if (!Number.isInteger(limitMs) || limitMs <= 0) throw new Error('--limit-ms is a whole number of milliseconds');
  let code = 0;
  if (values.run || values.e2e) {
    // As `bun run test`, but at 8 files at a time always, and writing the durations. The end-to-end tests at 3, as in CI.
    const tests = values.tests ?? (values.e2e ? './e2e' : './test');
    const args = ['--no-env-file', 'test', `--parallel=${values.e2e ? 3 : 8}`, '--preload', join(ROOT, 'test/cleanup.ts'), `--timings=${timings}`, '--update-timings', tests];
    code = await Bun.spawn([process.execPath, ...args], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] }).exited;
    try {
      for (const file of forgetGone(timings)) console.log(`${file} is gone, so its duration was dropped.`);
    } catch (error) {
      // For the unit tests the check below says it.
      if (values.e2e) {
        console.error((error as Error).message);
        code ||= 1;
      }
    }
    if (values.e2e) process.exit(code);
  }
  // Also after a test failed: a failing test hides no file over the limit.
  let result: { passed: boolean; text: string };
  try {
    result = check(timings, limitMs);
  } catch (error) {
    result = { passed: false, text: (error as Error).message };
  }
  (result.passed ? console.log : console.error)(result.text);
  process.exit(code !== 0 ? code : result.passed ? 0 : 1);
}
