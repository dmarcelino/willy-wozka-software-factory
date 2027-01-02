// What .github/workflows/ci.yml and nightly.yml run, and when: docs/testing.md, "What runs in CI". They are read, and the
// script that leaves a night out is run with a stand-in for gh. Only GitHub can show that they work.
// release.yml and platforms.yml: release-workflow.test.ts. sandbox.yml: sandbox-ci.test.ts.
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../scripts/pins.ts';
import { exec } from '../src/exec.ts';
import { tempDir, writeProgram } from './helpers.ts';

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  if?: string;
  needs?: string;
  uses?: string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  strategy?: { 'fail-fast': boolean; matrix: { part: number[] } };
  permissions: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: unknown;
  concurrency: { group: string; 'cancel-in-progress': boolean };
  jobs: Record<string, Job>;
}

const folder = join(ROOT, '.github', 'workflows');
const read = (file: string) => Bun.YAML.parse(readFileSync(join(folder, file), 'utf8')) as Workflow;
const commands = ({ steps }: Job) => steps!.flatMap(({ run }) => run ?? []);

/** What a workflow takes from elsewhere without naming a commit: actions of its steps, and workflows that a job calls. Those of this repo are fine. */
const unpinned = ({ jobs }: Pick<Workflow, 'jobs'>): string[] =>
  Object.values(jobs)
    .flatMap(job => [job.uses, ...(job.steps ?? []).map(step => step.uses)])
    .filter(uses => uses !== undefined)
    .filter(uses => !/^(\.\/\.github\/workflows\/[\w-]+\.yml|[\w-]+\/[\w./-]+@[0-9a-f]{40})$/.test(uses));

test('escape: every action and every called workflow is of this repo or pinned by its commit, and no checkout keeps the token', () => {
  for (const file of readdirSync(folder)) {
    const workflow = read(file);
    expect([file, unpinned(workflow)]).toEqual([file, []]);
    const checkouts = Object.values(workflow.jobs).flatMap(job => job.steps ?? []).filter(step => step.uses?.startsWith('actions/checkout@'));
    for (const step of checkouts) expect([file, step.with?.['persist-credentials']]).toEqual([file, false]);
  }
});

test('control: a branch or a tag in the place of the commit is found, in a step and in a job', () => {
  const [commit, permissions] = ['a'.repeat(40), {}];
  const found = unpinned({ jobs: {
    step: { permissions, steps: [{ uses: 'acme/action@v1' }, { uses: `acme/action@${commit}` }] },
    called: { permissions, uses: 'acme/factory/.github/workflows/x.yml@main' },
    pinned: { permissions, uses: `acme/factory/.github/workflows/x.yml@${commit}` },
    own: { permissions, uses: './.github/workflows/platforms.yml' },
  } });
  expect(found).toEqual(['acme/action@v1', 'acme/factory/.github/workflows/x.yml@main']);
});

describe('the checks of a pull request and of main', () => {
  const ci = read('ci.yml');
  const { typecheck, unit, e2e, keyring } = ci.jobs as Record<'typecheck' | 'unit' | 'e2e' | 'keyring', Job>;

  test('the same jobs for both, on Linux alone, and each ends after 15 minutes', () => {
    expect(ci.on).toEqual({ push: { branches: ['main'] }, pull_request: null });
    expect(Object.entries(ci.jobs).map(([name, job]) => [name, job['runs-on'], job['timeout-minutes'], job.if])).toEqual([
      ['typecheck', 'ubuntu-24.04-arm', 15, undefined],
      ['unit', 'ubuntu-24.04-arm', 15, undefined],
      ['e2e', 'ubuntu-24.04', 15, undefined],
      ['keyring', 'ubuntu-24.04', 15, undefined],
    ]);
    expect(commands(typecheck)).toContain('bun run typecheck');
    expect(keyring.steps!.find(({ run }) => run?.includes('./test/keyring.test.ts'))?.env).toEqual({ WOZKA_TEST_KEYRING: '1' });
  });

  test('the parts are all parts, and one that fails ends no other', () => {
    const parts = (job: Job, suite: string, count: number) => {
      expect(job.strategy).toEqual({ 'fail-fast': false, matrix: { part: Array.from({ length: count }, (_, index) => index + 1) } });
      expect(commands(job).filter(run => run.includes('--shard'))).toEqual([`${suite} --shard=\${{ matrix.part }}/${count}`]);
    };
    parts(unit, 'bun run test:ci', 6);
    parts(e2e, 'bun run test:e2e --parallel=3', 3);
  });

  test('a newer commit ends the checks of the one before, on main too', () => {
    expect(ci.concurrency).toEqual({ group: 'ci-${{ github.ref }}', 'cancel-in-progress': true });
  });

  test('escape: they need no approval and get no secret, no token and no right but to read', () => {
    expect(ci.permissions).toEqual({});
    for (const { permissions } of Object.values(ci.jobs)) expect(permissions).toEqual({ contents: 'read' });
    expect(JSON.stringify(ci)).not.toMatch(/secrets|github\.token|"environment"|continue-on-error/);
  });
});

describe('the end-to-end tests are spread by their durations', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

  test('the script reads them, and they name only files that are there', () => {
    expect(scripts['test:e2e']).toContain('--timings=e2e/timings.json');
    const { files } = JSON.parse(readFileSync(join(ROOT, 'e2e', 'timings.json'), 'utf8')) as { files: Record<string, number> };
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.keys(files).filter(file => !existsSync(join(ROOT, file)))).toEqual([]);
  });
});

describe('the night', () => {
  const nightly = read('nightly.yml');
  const { changed, platforms } = nightly.jobs as Record<'changed' | 'platforms', Job>;

  test('it starts by a schedule or by hand, and runs what a release runs, when the first job says so', () => {
    expect(Object.keys(nightly.on).toSorted()).toEqual(['schedule', 'workflow_dispatch']);
    expect(Object.keys(nightly.jobs)).toEqual(['changed', 'platforms']);
    expect(changed.outputs).toEqual({ run: '${{ steps.check.outputs.run }}' });
    expect(platforms).toEqual({ needs: 'changed', if: "needs.changed.outputs.run == 'true'", uses: './.github/workflows/platforms.yml', permissions: { contents: 'read' } });
  });

  test('escape: only the question for the last night gets the token, which reads the runs and nothing else', () => {
    expect(nightly.permissions).toEqual({});
    expect(changed.permissions).toEqual({ actions: 'read' });
    expect(changed.steps).toHaveLength(1);
    expect(changed.steps![0]!.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
    expect(JSON.stringify(nightly).match(/github\.token/g)).toHaveLength(1);
    expect(JSON.stringify(nightly)).not.toContain('secrets');
  });

  const COMMIT = 'a'.repeat(40);
  /** Runs the script as GitHub does, for the commit COMMIT. `answer` is what the stand-in for gh does. */
  async function check(answer: string, event = 'schedule') {
    const dir = tempDir();
    const output = join(dir, 'output');
    writeFileSync(output, '');
    writeProgram(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${join(dir, 'asked')}'\n${answer}\n`);
    const { code } = await exec('/bin/bash', ['-e', '-c', changed.steps![0]!.run!], {
      cwd: dir, timeoutMs: 20_000,
      env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: 'acme/factory', GITHUB_SHA: COMMIT, GITHUB_OUTPUT: output },
    });
    const asked = existsSync(join(dir, 'asked')) ? readFileSync(join(dir, 'asked'), 'utf8') : '';
    return { code, output: readFileSync(output, 'utf8').trim(), asked };
  }

  test('nothing runs when the last successful night was for this commit', async () => {
    const { code, output, asked } = await check(`echo ${COMMIT}`);
    expect({ code, output }).toEqual({ code: 0, output: 'run=false' });
    expect(asked).toContain('repos/acme/factory/actions/workflows/nightly.yml/runs?branch=main&status=success&per_page=1');
  });

  test('everything runs for another commit, and when no night was successful yet', async () => {
    expect(await check(`echo ${'b'.repeat(40)}`)).toMatchObject({ code: 0, output: 'run=true' });
    expect(await check('echo')).toMatchObject({ code: 0, output: 'run=true' });
  });

  test('without an answer of GitHub the job fails, and does not say that there is nothing new', async () => {
    const { code, output } = await check('echo "HTTP 502" >&2; exit 1');
    expect(code).not.toBe(0);
    expect(output).toBe('');
  });

  test('started by hand it asks nothing and runs everything', async () => {
    expect(await check(`echo ${COMMIT}`, 'workflow_dispatch')).toEqual({ code: 0, output: 'run=true', asked: '' });
  });
});
