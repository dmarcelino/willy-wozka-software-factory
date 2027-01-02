// What a message about the CI of a repo says of each job: design decision 6 of judge-each-push, and the spec ci-secrets,
// "A message says what each job gets". On texts alone. `ci-gates.test.ts` has the lines that `wozka watch` prints.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { judge, type WorkflowFile } from '../src/ci/judge.ts';
import { HOSTED_RUNNERS } from '../src/ci/runners.ts';
import { READ_ONLY, refusedLine } from '../src/ci/said.ts';
import { workflow } from './ci-at.ts';

const SHOP = 'github.com/acme/webshop';
const doc = readFileSync(join(import.meta.dir, '..', 'docs', 'github.md'), 'utf8');
const judged = (files: readonly WorkflowFile[]) => judge(files, { base: 'main', defaultBranch: 'main', repo: 'acme/webshop', reviewed: new Set() });
const line = (...texts: string[]) => refusedLine(SHOP, { findings: judged(texts.map((text, at) => ({ name: at === 0 ? 'test.yml' : `test-${at + 1}.yml`, text }))), hidden: [] }, SHOP).replace(`No run starts in ${SHOP}: its CI `, '');
const accept = (...keys: string[]) => keys.map(key => `wozka config set ${key} accepted --project ${SHOP}`).join(' and ');
const NOBODY = 'to code that an agent wrote, before anybody read it.';
const plain = (more: Parameters<typeof workflow>[0]) => workflow({ secret: 'GITHUB_TOKEN', ...more });

describe('what each job gets', () => {
  test('two kinds in one job: both are named, with both keys', () => {
    expect(line(workflow({ rights: '' }))).toBe(
      `would give secrets, and may give a token that can write, ${NOBODY} In test.yml: the job e2e gets secrets; the job e2e states no rights, and neither does its workflow. Add a gate to the job (docs/github.md, "Secrets in CI"), where \`${READ_ONLY}\` to test.yml is enough for the rights alone, or accept the risk with: ${accept('ci_secrets', 'ci_rights')}`);
  });

  test('a label that the factory does not know, and one of its own', () => {
    expect(line(plain({ runner: 'fast-linux' }))).toBe(`may give a runner of the repo's own ${NOBODY} In test.yml: the job e2e may run on a runner of the repo's own (fast-linux). Add a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: ${accept('ci_runners')}`);
    expect(line(plain({ runner: '[self-hosted, linux]' }))).toStartWith(`would give a runner of the repo's own ${NOBODY} In test.yml: the job e2e runs on a runner of the repo's own (self-hosted, linux).`);
  });

  test('what could not be read says so', () => {
    expect(line(plain({ runner: '${{ vars.RUNNER }}' }))).toContain("In test.yml: the job e2e may run on a runner of the repo's own (one that could not be read).");
    expect(line(plain({ rights: '{ contents: all }' }))).toStartWith(`may give a token that can write ${NOBODY} In test.yml: the rights of the job e2e could not be read (contents).`);
  });

  test('a called workflow is named with its job, or as one that could not be read', () => {
    const calls = (file: string) => `on: push\npermissions: {}\njobs:\n  call:\n    uses: ./.github/workflows/${file}\n`;
    expect(line(calls('test-2.yml'), 'on: workflow_call\njobs:\n  build:\n    runs-on: self-hosted\n')).toContain("the job call runs on a runner of the repo's own (self-hosted in the job build of test-2.yml).");
    expect(line(calls('gone.yml'))).toContain("the job call may run on a runner of the repo's own (one of gone.yml that could not be read).");
  });

  test('jobs of which the same is to be said are in one part, and files apart', () => {
    const two = `${plain({ rights: '' })}  lint:\n    runs-on: ubuntu-latest\n  draft:\n    permissions: { contents: write, packages: write }\n    runs-on: ubuntu-latest\n`;
    expect(line(two, workflow({ job: 'deploy' }))).toBe(
      `would give secrets and a token that can write ${NOBODY} In test.yml: the jobs e2e and lint state no rights, and neither does their workflow; the job draft gets a token that can write (contents and packages). In test-2.yml: the job deploy gets secrets. Add a gate to these jobs (docs/github.md, "Secrets in CI"), where \`${READ_ONLY}\` in the place of their rights in test.yml is enough for the rights alone, or accept the risk with: ${accept('ci_secrets', 'ci_rights')}`);
  });

  test('escape: a name from the workflow cannot write to the terminal', () => {
    expect(line(plain({ runner: '"a\\e[2Jb"', rights: '{ "x\\ny": write }' }))).toContain('(x\\u{a}y); the job e2e may run on a runner of the repo\'s own (a\\u{1b}[2Jb)');
  });
});

describe('docs/github.md', () => {
  test('the block for the rights, as it is there, leaves nothing to find about them', () => {
    const [, block] = /```yaml\n(permissions: .*\n)```/.exec(doc)!;
    expect(block).toBe(`${READ_ONLY}\n`);
    const without = plain({ rights: '' });
    expect(judged([{ name: 'test.yml', text: without }])).toHaveLength(1);
    expect(judged([{ name: 'test.yml', text: `${block}${without}` }])).toEqual([]);
  });

  test("the labels of GitHub's runners are those of the code, with the day they were taken", () => {
    const [, list] = /on \d{1,2} \w+ 20\d\d:\n\n((?:- \w+: .*\n)+)/.exec(doc)!;
    expect([...list!.matchAll(/`([^`]+)`/g)].map(([, label]) => label!)).toEqual([...HOSTED_RUNNERS]);
  });

  test('it names what the check does not see, and no longer what it sees now', () => {
    const [, unseen] = /### What the check does not see\n([\s\S]*?)\n## /.exec(doc)!;
    for (const part of ['A workflow of another repo that a job calls', "A runner of your own with a label of GitHub's", 'Workflows that something else starts', 'A base branch that is moved during a run']) expect(unseen).toContain(`**${part}`);
    for (const gone of ['Pull requests you hand to the factory', 'A branch from before the gate', 'A change of the workflows during a run']) expect(unseen).not.toContain(gone);
    expect(readFileSync(join(import.meta.dir, '..', 'docs', 'configuration.md'), 'utf8')).toContain('An acceptance also covers the pull requests that you hand to the factory');
  });
});
