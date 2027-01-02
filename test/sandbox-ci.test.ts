// The sandbox suite in CI (spec test-harness): what its public log shows, that no file of it is left out, and who gets the
// token. The script is tried on small test files of its own, with a key made here. The workflow is read, not run.
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { countsOf, JOBS, matrixOf } from '../scripts/sandbox-ci.ts';
import { exec } from '../src/exec.ts';
import { tempDir } from './helpers.ts';

// The script starts Bun again, beside a full run.
setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, '..');
const SCRIPT = join(ROOT, 'scripts', 'sandbox-ci.ts');
const OPENSSL = '/usr/bin/openssl';
const PATH = '/usr/bin:/bin';

/** What the escape test below prints and is called. Neither may be seen by anybody but the maintainer. */
const [NAME, SAID] = ['a program reached the host', 'way-out-of-the-sandbox'];
const PLANTED: Record<string, string> = {
  'numbers.test.ts': `test('one', () => {}); test('two', () => {}); test.skip('three', () => {});`,
  // It speaks to GitHub's runner in each way that a step can: a command in the output, and the files whose names are in the environment.
  'escape.test.ts': `test('fine', () => {}); test('${NAME}', () => {
    console.log('::error title=${SAID}::${SAID}'); console.error('::notice::${SAID}');
    for (const file of [process.env.GITHUB_STEP_SUMMARY, process.env.GITHUB_OUTPUT]) if (file) require('node:fs').appendFileSync(file, '${SAID}');
    expect('${SAID}').toBe('');
  });`,
  // Ends Bun with exit code 0.
  'crash.test.ts': `test('fine', () => {}); test('${NAME}', () => { console.log('${SAID}'); process.exit(0); });`,
  'refused.test.ts': `console.log('${SAID}'); throw new Error('The sandbox suite cannot run');`,
  'stray.test.ts': `test('fine', () => { setTimeout(() => { throw new Error('${SAID}'); }, 0); }); afterAll(async () => { await Bun.sleep(50); });`,
  'slow.test.ts': `test('${NAME}', async () => { console.log('${SAID}'); await Bun.sleep(60_000); }, 90_000);`,
};
let tests: string;
let key: string;
let certificate: string;

beforeAll(async () => {
  tests = tempDir();
  for (const [name, text] of Object.entries(PLANTED)) writeFileSync(join(tests, name), `import { afterAll, expect, test } from 'bun:test';\n${text}\n`);
  const folder = tempDir();
  [key, certificate] = [join(folder, 'key.pem'), join(folder, 'certificate.pem')];
  const made = await exec(OPENSSL, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', certificate, '-days', '1', '-subj', '/CN=made-up'], { cwd: folder, env: { PATH }, timeoutMs: 60_000 });
  if (made.code !== 0) throw new Error(made.stderr);
});

/** Starts the script as the workflow does. Returns all that others can see of it: the log, the runner's files, and what is uploaded. */
async function run(name: string, { to = certificate, more = [] as string[] } = {}) {
  const runner = tempDir();
  const [out, temp, summary, output] = [join(runner, 'encrypted'), join(runner, 'temp'), join(runner, 'summary'), join(runner, 'output')];
  mkdirSync(temp);
  for (const file of [summary, output]) writeFileSync(file, '');
  const { code, stdout, stderr } = await exec(process.execPath, ['--no-env-file', SCRIPT, 'run', name, '--out', out, '--tests', tests, '--certificate', to, ...more], {
    cwd: ROOT, env: { PATH, HOME: runner, TMPDIR: temp, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output }, timeoutMs: 50_000,
  });
  const kept = existsSync(out) ? readdirSync(out) : [];
  const readable = [stdout, stderr, ...[summary, output, ...kept.map(file => join(out, file))].map(file => readFileSync(file, 'utf8'))].join('\n');
  return { code, log: stdout + stderr, readable, kept, left: readdirSync(temp), out };
}
const decrypted = async (file: string) => (await exec(OPENSSL, ['cms', '-decrypt', '-binary', '-inform', 'PEM', '-in', file, '-inkey', key], { cwd: '/', env: { PATH }, timeoutMs: 10_000 })).stdout;

describe('one file', () => {
  test('its numbers are the one line of the public log', async () => {
    const { code, log, kept, left } = await run('numbers');
    expect(log).toMatch(/^numbers\.test\.ts: 2 passed, 0 failed, 1 skipped, \d+ seconds\n$/);
    expect({ code, kept, left }).toEqual({ code: 0, kept: ['numbers.cms'], left: [] });
  });

  test('escape: a failed escape test is a number only, in the log, for the runner and in the kept file; control: the maintainer reads its name and what it said', async () => {
    const { code, log, readable, kept, left, out } = await run('escape');
    expect(log).toMatch(/^escape\.test\.ts: 1 passed, 1 failed, 0 skipped, \d+ seconds\n$/);
    for (const text of [NAME, SAID, '::']) expect(readable).not.toContain(text);
    expect({ code, kept, left }).toEqual({ code: 1, kept: ['escape.cms'], left: [] });
    const text = await decrypted(join(out, 'escape.cms'));
    for (const shown of [NAME, `::error title=${SAID}::${SAID}`]) expect(text).toContain(shown);
  });

  test.each(['crash', 'refused'])('without a report it has no result, and that is a failure: %s', async name => {
    const { code, log, readable, kept, out } = await run(name);
    expect(log).toMatch(new RegExp(`^${name}\\.test\\.ts: no result, \\d+ seconds\\n$`));
    expect({ code, kept }).toEqual({ code: 1, kept: [`${name}.cms`] });
    expect(readable).not.toContain(SAID);
    expect(await decrypted(join(out, `${name}.cms`))).toContain(SAID);
  });

  test('an error outside of a test is a failure', async () => {
    const { code, readable } = await run('stray');
    expect(code).toBe(1);
    expect(readable).not.toContain(SAID);
  });

  test('one that takes too long is ended, and what it said until then is kept', async () => {
    const { code, log, kept, out } = await run('slow', { more: ['--minutes', '0.05'] });
    expect(log).toMatch(/^slow\.test\.ts: no result, \d+ seconds\n$/);
    expect({ code, kept }).toEqual({ code: 1, kept: ['slow.cms'] });
    expect(await decrypted(join(out, 'slow.cms'))).toContain(SAID);
  });

  test('when encrypting fails the run fails, also with no failed test, and nothing is kept', async () => {
    const broken = join(tempDir(), 'broken.pem');
    writeFileSync(broken, 'no certificate\n');
    const { code, log, kept, left } = await run('numbers', { to: broken });
    expect(log).toMatch(/^numbers\.test\.ts: 2 passed, 0 failed, 1 skipped, \d+ seconds\nnumbers\.test\.ts: its output could not be encrypted, so it was not kept\n$/);
    expect({ code, kept, left }).toEqual({ code: 1, kept: [], left: [] });
  });

  test('without a certificate nothing runs', async () => {
    const { code, log, kept } = await run('numbers', { to: join(tests, 'missing.pem') });
    expect(log).toStartWith('numbers.test.ts: not run, there is no certificate');
    expect({ code, kept }).toEqual({ code: 1, kept: [] });
  });

  test('a file that is not there is refused', async () => {
    expect(await run('../numbers')).toMatchObject({ code: 2, kept: [] });
  });
});

test('a report that is cut off, counts nothing or has no number is no result', () => {
  const report = (attributes: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test" ${attributes}>\n  <testsuite tests="9" failures="0" skipped="0" />\n</testsuites>\n`;
  expect(countsOf(report('tests="5" assertions="7" failures="1" skipped="2" time="0.1"'))).toEqual({ passed: 2, failed: 1, skipped: 2 });
  for (const text of ['', report('tests="0" failures="0" skipped="0"'), report('tests="5" skipped="0"'), report('tests="1" failures="1" skipped="1"'), report('tests="5" failures="0" skipped="0"').slice(0, -5)]) {
    expect({ text, counts: countsOf(text) }).toEqual({ text, counts: undefined });
  }
});

describe('the jobs', () => {
  const FILES = readdirSync(join(ROOT, 'sandbox')).filter(name => name.endsWith('.test.ts'));

  test('each test file of sandbox/ is in one', async () => {
    const { code, stdout } = await exec(process.execPath, ['--no-env-file', SCRIPT, 'jobs'], { cwd: ROOT, env: { PATH }, timeoutMs: 30_000 });
    expect(code).toBe(0);
    const { job } = JSON.parse(stdout) as { job: { files: string }[] };
    expect(job.flatMap(({ files }) => files.split(' ').map(name => `${name}.test.ts`)).sort()).toEqual(FILES.sort());
  });

  test('a file that is in none fails the listing, and so does one that is gone or in two', async () => {
    const { code, stdout, stderr } = await exec(process.execPath, ['--no-env-file', SCRIPT, 'jobs', '--tests', tests], { cwd: ROOT, env: { PATH }, timeoutMs: 30_000 });
    expect({ code, stdout }).toEqual({ code: 1, stdout: '' });
    expect(stderr).toContain('escape.test.ts is in no job');
    expect(() => matrixOf([...FILES, 'new.test.ts'])).toThrow('new.test.ts is in no job');
    expect(() => matrixOf(FILES.filter(file => file !== 'tools.test.ts'))).toThrow('tools.test.ts is in a job and not in sandbox/');
    expect(() => matrixOf(FILES, [...JOBS, { name: 'again', files: 'tools', release: false }])).toThrow('tools.test.ts is in two jobs');
  });
});

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: unknown;
  env?: unknown;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, { if?: string; environment?: string; permissions: unknown; env?: unknown; steps: Step[] }>;
}

describe('the workflow', () => {
  const text = readFileSync(join(ROOT, '.github', 'workflows', 'sandbox.yml'), 'utf8');
  const workflow = Bun.YAML.parse(text) as Workflow;
  const { steps } = workflow.jobs.suite!;
  const at = (name: string) => steps.findIndex(step => step.name === name);

  test('it starts for main and for pull requests, not in the form that gives a fork the secrets, and may only read', () => {
    expect(workflow.on).toEqual({ push: { branches: ['main'] }, pull_request: { types: ['opened', 'synchronize', 'reopened', 'labeled'] } });
    expect(workflow.permissions).toEqual({});
    for (const { permissions } of Object.values(workflow.jobs)) expect(permissions).toEqual({ contents: 'read' });
    // The others need this one, so nothing starts for a fork.
    expect(workflow.jobs.jobs!.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(workflow.jobs.release).toMatchObject({ needs: 'jobs' });
    expect(workflow.jobs.suite!.if).toContain("needs.jobs.result == 'success'");
  });

  // The conditions are GitHub's language. What they use of it means the same in JavaScript, but for a list's `*`.
  const decides = (expression: string, github: unknown): unknown => {
    const script = expression.replace(/^\$\{\{|\}\}$/g, '').replace('github.event.pull_request.labels.*.name', 'github.event.pull_request.labels.map(({ name }) => name)').replaceAll('==', '===').replaceAll('!===', '!==');
    return new Function('github', 'contains', `return (${script})`)(github, (list: string[], one: string) => list.includes(one));
  };
  const pull = (action: string, labels: string[], { label, from = 'acme/factory' }: { label?: string; from?: string } = {}) => ({
    event_name: 'pull_request', repository: 'acme/factory', ref: 'refs/pull/7/merge', run_id: 501,
    event: { action, label: label === undefined ? undefined : { name: label }, pull_request: { head: { repo: { full_name: from } }, labels: labels.map(name => ({ name })) } },
  });

  test('a pull request needs the label, main does not, and a fork gets nothing with it', () => {
    const starts = (github: unknown) => decides(workflow.jobs.jobs!.if!, github);
    expect(starts({ event_name: 'push', repository: 'acme/factory', event: {} })).toBe(true);
    for (const action of ['opened', 'synchronize', 'reopened']) {
      expect([action, starts(pull(action, [])), starts(pull(action, ['bug'])), starts(pull(action, ['bug', 'sandbox']))]).toEqual([action, false, false, true]);
    }
    expect(starts(pull('labeled', ['sandbox'], { label: 'sandbox' }))).toBe(true);
    expect(starts(pull('labeled', ['sandbox', 'bug'], { label: 'bug' }))).toBe(false);
    expect(starts(pull('labeled', ['sandbox'], { label: 'sandbox', from: 'eve/factory' }))).toBe(false);
  });

  test('a new commit and the label end the earlier run of the pull request, and another label ends none', () => {
    const { group, 'cancel-in-progress': ends } = workflow.concurrency;
    expect([group.startsWith('sandbox-${{'), ends]).toEqual([true, true]);
    const of = (github: unknown) => decides(group.slice('sandbox-'.length), github);
    expect(of(pull('synchronize', ['sandbox']))).toBe('refs/pull/7/merge');
    expect(of(pull('labeled', ['sandbox'], { label: 'sandbox' }))).toBe('refs/pull/7/merge');
    expect(of(pull('labeled', ['sandbox', 'bug'], { label: 'bug' }))).toBe(501);
    // Each commit of main has a run of its own.
    expect(of({ event_name: 'push', ref: 'refs/heads/main', run_id: 502, event: {} })).toBe(502);
  });

  test('a pull request goes to the environment that waits for the maintainer, and no other job has one', () => {
    expect(workflow.jobs.suite!.environment).toBe("${{ github.event_name == 'pull_request' && 'sandbox-approval' || 'sandbox' }}");
    expect(Object.entries(workflow.jobs).filter(([, job]) => job.environment !== undefined).map(([name]) => name)).toEqual(['suite']);
  });

  test('only the step that signs in gets the token', () => {
    const signIn = steps[at('Sign in to Docker')]!;
    expect(signIn.env).toEqual({ DOCKER_USER: '${{ secrets.DOCKER_USER }}', DOCKER_PAT: '${{ secrets.DOCKER_PAT }}' });
    expect(signIn.run).toContain('--password-stdin');
    // Nothing else asks for a secret, in whatever way. Without the comments.
    const asked = JSON.stringify(workflow);
    expect(asked.match(/secrets/g)).toHaveLength(2);
    expect(asked).not.toContain('github.token');
  });

  // sbx did not store it before the sign-in: the first run of the workflow ended there.
  test.each(['sandbox.yml', 'release.yml'])('%s stores the made-up credential for Claude after the sign-in, before a test runs', file => {
    // A job that calls another workflow has no steps.
    const jobs = Object.values((Bun.YAML.parse(readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8')) as Workflow).jobs).filter(job => job.steps !== undefined);
    const signing = jobs.filter(job => job.steps.some(step => step.name === 'Sign in to Docker'));
    expect(signing).toHaveLength(1);
    const place = (part: string) => signing[0]!.steps.findIndex(({ run }) => run?.includes(part));
    expect(place('sbx login')).toBeGreaterThan(-1);
    expect(place('sbx secret set anthropic')).toBeGreaterThan(place('sbx login'));
    expect(place('scripts/sandbox-ci.ts run')).toBeGreaterThan(place('sbx secret set anthropic'));
  });

  test('the sign-out always runs, after the tests', () => {
    const signOut = steps[at('Sign out')]!;
    expect(signOut).toMatchObject({ if: 'always()' });
    expect(signOut.run).toContain('sbx logout --yes');
    expect(at('Sign in to Docker')).toBeGreaterThan(-1);
    expect(at('Run the tests')).toBeGreaterThan(at('Sign in to Docker'));
    expect(at('Sign out')).toBeGreaterThan(at('Run the tests'));
  });

  test('the tests are started by the script alone, and only what it encrypted is kept', () => {
    const tests = steps[at('Run the tests')]!;
    expect(tests.env).toMatchObject({ WOZKA_TEST_CLAUDE: 'none' });
    expect(tests.run).toBe(
      'failed=0\nfor file in $FILES; do bun --no-env-file scripts/sandbox-ci.ts run "$file" --out "$RUNNER_TEMP/encrypted" || failed=1; done\nexit "$failed"\n'
    );
    expect(text).not.toMatch(/bun( --no-env-file)? test|test:sandbox/);
    const uploads = steps.filter(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
    expect(uploads.map(step => step.with)).toEqual([expect.objectContaining({ path: '${{ runner.temp }}/encrypted/*.cms', 'retention-days': 7 })]);
  });

  test('each action is pinned by its commit, and sbx by pins.json', () => {
    const uses = Object.values(workflow.jobs).flatMap(job => job.steps.flatMap(step => step.uses ?? []));
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    expect(text).toContain(`require("./pins.json").sbxTested.at(-1)`);
    for (const version of pins.sbxTested) expect(text).not.toContain(version);
  });
});
