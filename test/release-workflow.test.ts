// What .github/workflows/release.yml may do and in which order, with platforms.yml, which it calls: docs/releasing.md. Only
// GitHub can show that it works. The other workflows: ci-workflows.test.ts and sandbox-ci.test.ts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLATFORM_NAMES, PLATFORMS } from '../src/platform.ts';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  if?: string;
  needs?: string | string[];
  'runs-on': string;
  strategy?: { matrix: { runner: string[]; part?: number[] } };
  environment?: string;
  permissions?: Record<string, string>;
  /** Another workflow in the place of steps. */
  uses?: string;
  steps?: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

const read = (file: string) => Bun.YAML.parse(readFileSync(join(import.meta.dir, '..', '.github', 'workflows', file), 'utf8')) as Workflow;
const [workflow, platforms] = [read('release.yml'), read('platforms.yml')];
/** The jobs of both, without the one that only calls the other workflow. */
const jobs = Object.entries({ ...platforms.jobs, ...workflow.jobs }).flatMap(([name, { steps, ...more }]) => (steps === undefined ? [] : [[name, { ...more, steps }] as const]));
const job = (name: string) => jobs.find(([found]) => found === name)![1];
const needs = (name: string) => [job(name).needs ?? []].flat();
const runners = ({ strategy, 'runs-on': on }: Pick<Job, 'strategy' | 'runs-on'>) => (on === '${{ matrix.runner }}' ? strategy!.matrix.runner : [on]);
const uses = (steps: Step[], action: string) => steps.filter(step => step.uses?.startsWith(`actions/${action}@`));
const LINUX = ['ubuntu-24.04', 'ubuntu-24.04-arm'];

describe('the release workflow', () => {
  test('builds and tests on every platform, and tries the keyring on both Linux', () => {
    expect(Object.keys(platforms.jobs)).toEqual(['unit', 'build', 'keyring', 'assemble']);
    expect(Object.keys(workflow.jobs)).toEqual(['platforms', 'sandbox', 'draft']);
    expect(workflow.jobs.platforms).toEqual({ uses: './.github/workflows/platforms.yml', permissions: { contents: 'read' } } as unknown as Job);
    // Which platform a runner has is known by GitHub only, so this compares how many there are.
    expect(runners(job('build'))).toEqual(['macos-15', ...LINUX]);
    expect(runners(job('build'))).toHaveLength(PLATFORM_NAMES.length);
    expect(runners(job('keyring'))).toEqual(LINUX);
    expect(runners(job('keyring'))).toHaveLength(PLATFORM_NAMES.filter(name => PLATFORMS[name].os === 'linux').length);
    expect(runners(job('unit'))).toEqual(runners(job('build')));
    const commands = job('build').steps.map(step => step.run ?? '').join('\n');
    const order = ['bun run typecheck', 'bun run build:archon', 'bun run test:e2e', 'bun run build:release platform'];
    expect(order.map(command => commands.indexOf(command))).toEqual(order.map(command => commands.indexOf(command)).toSorted((a, b) => a - b));
    for (const command of order) expect(commands).toContain(command);
  });

  test('runs every part of the unit tests', () => {
    const parts = job('unit').strategy!.matrix.part!;
    expect(parts).toEqual(parts.map((_, index) => index + 1));
    const tests = job('unit').steps.flatMap(step => (step.run?.includes('test:ci') ? [step.run] : []));
    expect(tests).toEqual([`bun run test:ci --shard=\${{ matrix.part }}/${parts.length}`]);
  });

  test('runs for a tag of a version alone, and leaves out no job', () => {
    expect(workflow.on).toEqual({ push: { tags: ['v*'] } });
    expect(platforms.on).toEqual({ workflow_call: null });
    expect(jobs.filter(([, { if: when }]) => when !== undefined)).toEqual([]);
  });

  test('makes no draft unless every other job has passed', () => {
    // A called workflow has passed only when each of its jobs has.
    expect(needs('draft').toSorted()).toEqual(['platforms', 'sandbox']);
    expect(needs('sandbox')).toEqual(['platforms']);
    expect(needs('assemble')).toEqual(['build']);
    // A job that may fail counts as passed, and a condition like always() would run the draft after a failure.
    expect(JSON.stringify([workflow, platforms])).not.toContain('continue-on-error');
    expect(job('draft').if).toBeUndefined();
  });

  test('publishes what the sandbox tested: the files that "assemble" kept', () => {
    const parts = uses(job('build').steps, 'upload-artifact');
    expect(parts.map(step => step.with?.name)).toEqual(['part-${{ matrix.runner }}']);
    expect(uses(job('assemble').steps, 'download-artifact')[0]!.with).toMatchObject({ pattern: 'part-*', 'merge-multiple': true });
    const kept = uses(job('assemble').steps, 'upload-artifact');
    expect(kept.map(step => [step.if, step.with?.name])).toEqual([["github.ref_type == 'tag'", 'release']]);
    for (const name of ['sandbox', 'draft']) expect(uses(job(name).steps, 'download-artifact').map(step => step.with?.name)).toEqual(['release']);
    const commands = job('assemble').steps.flatMap(step => step.run ?? []);
    expect(commands).toEqual(['bun run build:release complete --out dist']);
  });

  test('escape: every action is pinned by its commit', () => {
    const actions = jobs.flatMap(([, { steps }]) => steps.flatMap(step => step.uses ?? []));
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) expect(action).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
  });

  test('escape: only "draft" can write, and it runs nothing of the repo', () => {
    for (const { permissions } of [workflow, platforms]) expect(permissions).toEqual({});
    for (const [name, { permissions }] of jobs) expect([name, permissions]).toEqual([name, { contents: name === 'draft' ? 'write' : 'read' }]);
    expect(uses(job('draft').steps, 'checkout')).toEqual([]);
    for (const [, { steps }] of jobs) for (const step of uses(steps, 'checkout')) expect(step.with?.['persist-credentials']).toBe(false);
    const withToken = jobs.filter(([, value]) => JSON.stringify(value).includes('github.token')).map(([name]) => name);
    expect(withToken).toEqual(['draft']);
  });

  test('escape: only the sign-in of the job "sandbox" gets a secret, and that job waits for the maintainer', () => {
    const { steps, environment } = job('sandbox');
    expect(environment).toBe('sandbox-approval');
    expect(jobs.filter(([, value]) => value.environment !== undefined).map(([name]) => name)).toEqual(['sandbox']);
    const holds = (value: unknown) => /\bsecrets\b/.test(JSON.stringify(value));
    // Nor is one handed to the called workflow.
    expect(holds([{ ...workflow, jobs: {} }, { ...platforms, jobs: {} }, workflow.jobs.platforms])).toBe(false);
    expect(jobs.filter(([, value]) => holds(value)).map(([name]) => name)).toEqual(['sandbox']);
    expect(holds({ ...job('sandbox'), steps: [] })).toBe(false);
    const [signIn, ...more] = steps.filter(holds);
    expect(more).toEqual([]);
    expect(signIn!.env).toEqual({ DOCKER_USER: '${{ secrets.DOCKER_USER }}', DOCKER_PAT: '${{ secrets.DOCKER_PAT }}' });
    // On standard input, because every program on the machine can read arguments.
    expect(signIn!.run).toContain('--password-stdin');
    const signOut = steps.find(step => step.run?.startsWith('sbx logout'));
    expect(signOut?.if).toBe('always()');
    expect(steps.indexOf(signOut!)).toBeGreaterThan(steps.findIndex(step => step.env?.WOZKA_SANDBOX_RELEASE !== undefined));
  });
});
