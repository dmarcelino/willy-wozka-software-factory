// The sandbox suite in CI, whose log everybody can read: .github/workflows/sandbox.yml and docs/testing.md.
// Usage: sandbox-ci.ts jobs
//          Prints the matrix of the workflow as JSON. Fails when a test file of sandbox/ is in no job.
//        sandbox-ci.ts run <file> --out <folder> [--certificate <file>] [--tests <folder>] [--minutes <number>]
//          Runs one test file, prints one line of numbers, and puts all that the tests said into <folder>, encrypted.
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT } from './pins.ts';

/**
 * Where the suite runs. For arm64, add 'ubuntu-24.04-arm' here, and every job runs there a second time. It is not here
 * because that runner cannot start a sandbox: it has no /dev/kvm (looked at on 26 December 2026).
 */
export const RUNNERS = ['ubuntu-24.04'];

export interface Job {
  name: string;
  /** Test files of sandbox/, without `.test.ts`. A string, because the workflow hands it to a shell. */
  files: string;
  /** Whether it installs a release, which another job builds. */
  release: boolean;
}

/** The long files have a job of their own. The others take about as long together as the longest of these. */
export const JOBS: readonly Job[] = [
  { name: 'ticket', files: 'ticket', release: false },
  { name: 'tools', files: 'tools', release: false },
  { name: 'superproject', files: 'superproject', release: false },
  { name: 'short', files: 'sbx shell instructions codex agent-step jira spec', release: false },
  { name: 'release', files: 'release', release: true },
];

const SUFFIX = '.test.ts';
const testFiles = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(name => /[._](test|spec)\.[cm]?[jt]sx?$/.test(name)).sort();

/** The matrix. Throws unless the jobs run each of these test files exactly once. */
export function matrixOf(files: readonly string[], jobs: readonly Job[] = JOBS): { runner: string[]; job: readonly Job[] } {
  const listed = jobs.flatMap(job => job.files.split(' ')).map(name => `${name}${SUFFIX}`);
  const wrong = [
    ...files.filter(file => !listed.includes(file)).map(file => `${file} is in no job`),
    ...listed.filter(file => !files.includes(file)).map(file => `${file} is in a job and not in sandbox/`),
    ...listed.filter((file, at) => listed.indexOf(file) !== at).map(file => `${file} is in two jobs`),
  ];
  if (wrong.length > 0) throw new Error(`The jobs of the sandbox suite do not fit its files: ${wrong.join(', ')}. Change JOBS in scripts/sandbox-ci.ts`);
  return { runner: RUNNERS, job: jobs };
}

export interface Counts {
  passed: number;
  failed: number;
  skipped: number;
}

/** The counts of Bun's report for machines. Undefined when it is not whole or counts no test. Nothing else of it is used: it names the tests. */
export function countsOf(report: string): Counts | undefined {
  const [, attributes] = /^\s*(?:<\?xml[^>]*\?>\s*)?<testsuites\b([^>]*)>/.exec(report) ?? [];
  if (attributes === undefined || !report.trimEnd().endsWith('</testsuites>')) return undefined;
  const count = (name: string) => Number(new RegExp(`\\s${name}="(\\d+)"`).exec(attributes)?.[1] ?? NaN);
  const [tests, failed, skipped] = [count('tests'), count('failures'), count('skipped')];
  const passed = tests - failed - skipped;
  // False for a number that is missing too.
  return tests > 0 && passed >= 0 ? { passed, failed, skipped } : undefined;
}

/** Of the runner itself: where it takes commands from, and what else belongs to it. The tests get none of it. */
const OF_THE_RUNNER = /^(GITHUB|RUNNER|ACTIONS|INPUT)_/;
const OPENSSL = '/usr/bin/openssl';

interface RunOptions {
  /** With `.test.ts`. */
  file: string;
  /** The folder it is in. */
  tests: string;
  certificate: string;
  out: string;
  minutes: number;
}

/**
 * Runs one test file. Returns the lines for the public log and whether all is well. What the tests print only goes to a
 * file in a private folder, which is gone afterwards.
 */
export async function runFile({ file, tests, certificate, out, minutes }: RunOptions): Promise<{ lines: string[]; ok: boolean }> {
  // Before minutes are spent on a run that nobody could look into.
  if (!existsSync(certificate)) return { lines: [`${file}: not run, there is no certificate to encrypt its output for. docs/testing.md says how to make it`], ok: false };
  const work = mkdtempSync(join(tmpdir(), 'wozka-sandbox-ci-'));
  try {
    const [output, report] = [join(work, 'output'), join(work, 'report.xml')];
    const log = openSync(output, 'wx', 0o600);
    const started = performance.now();
    let code: number | null;
    try {
      const child = Bun.spawn(
        [process.execPath, '--no-env-file', 'test', '--preload', './test/cleanup.ts', '--reporter=junit', `--reporter-outfile=${report}`, join(tests, file)],
        {
          cwd: ROOT,
          env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !OF_THE_RUNNER.test(name))),
          stdio: ['ignore', log, log],
          timeout: minutes * 60_000,
          killSignal: 'SIGKILL',
        }
      );
      await child.exited;
      code = child.exitCode;
    } finally {
      closeSync(log);
    }
    const seconds = Math.round((performance.now() - started) / 1000);
    const counts = existsSync(report) ? countsOf(readFileSync(report, 'utf8')) : undefined;
    const lines = [
      counts === undefined
        ? `${file}: no result, ${seconds} seconds`
        : `${file}: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${seconds} seconds`,
    ];
    // An error outside of a test is in no count.
    if (counts?.failed === 0 && code !== 0) lines.push(`${file}: ended with an error`);
    const kept = await encrypt(output, certificate, out, file.slice(0, -SUFFIX.length));
    if (!kept) lines.push(`${file}: its output could not be encrypted, so it was not kept`);
    return { lines, ok: counts?.failed === 0 && code === 0 && kept };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Whether `<out>/<name>.cms` now holds the text, for the owner of the certificate only. Leaves nothing there otherwise. */
async function encrypt(text: string, certificate: string, out: string, name: string): Promise<boolean> {
  mkdirSync(out, { recursive: true });
  const encrypted = join(out, `${name}.cms`);
  rmSync(encrypted, { force: true });
  try {
    const args = ['cms', '-encrypt', '-binary', '-aes256', '-outform', 'PEM', '-in', text, '-out', encrypted, certificate];
    // What it says could hold a part of the text or a path, and helps nobody who reads the public log.
    const child = Bun.spawn([OPENSSL, ...args], { env: {}, stdio: ['ignore', 'ignore', 'ignore'], timeout: 60_000 });
    if ((await child.exited) === 0 && statSync(encrypted).size > 0) return true;
  } catch {
    // Not there, or it wrote nothing.
  }
  rmSync(encrypted, { force: true });
  return false;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    options: { out: { type: 'string' }, certificate: { type: 'string' }, tests: { type: 'string' }, minutes: { type: 'string' } },
    allowPositionals: true,
    strict: true,
  });
  const tests = resolve(values.tests ?? join(ROOT, 'sandbox'));
  const files = testFiles(tests);
  const [command, name, ...rest] = positionals;
  const file = `${name}${SUFFIX}`;
  const minutes = Number(values.minutes ?? 25);
  if (command === 'jobs' && name === undefined) {
    try {
      console.log(JSON.stringify(matrixOf(files)));
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
  } else if (command === 'run' && rest.length === 0 && files.includes(file) && values.out !== undefined && minutes > 0) {
    // An error of this script itself could name a path or hold a piece of text, so the public log gets a fixed line.
    const { lines, ok } = await runFile({ file, tests, certificate: resolve(values.certificate ?? join(ROOT, '.github', 'sandbox-log.pem')), out: resolve(values.out), minutes })
      .catch(() => ({ lines: [`${file}: no result, the script failed`], ok: false }));
    for (const line of lines) console.log(line);
    process.exitCode = ok ? 0 : 1;
  } else {
    console.error('Usage: sandbox-ci.ts jobs | run <name of a test file in sandbox/, without .test.ts> --out <folder>');
    process.exitCode = 2;
  }
}
