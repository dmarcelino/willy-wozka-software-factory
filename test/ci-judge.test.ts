// Which jobs of GitHub Actions would give secrets, a token that can write or a runner of the repo's own to code that nobody
// read: design decisions 2 to 4 of gate-ci-secrets, 1 and 2 of judge-each-push.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { environmentsOf, type Finding, type Gets, judge, type Known, pullStarts, pushStarts } from '../src/ci/judge.ts';

const ROOT = join(import.meta.dir, '..');
const GATE = /```yaml\n(on:\n  pull_request:[\s\S]*?)```/.exec(readFileSync(join(ROOT, 'docs', 'github.md'), 'utf8'))![1]!;
const KNOWN: Known = { base: 'main', defaultBranch: 'main', repo: 'acme/webshop', reviewed: new Set() };
const STEPS = '    steps:\n      - run: bun test\n        env: { KEY: "${{ secrets.DEPLOY_KEY }}" }\n';
const findings = (text: string, reviewed: string[] = [], base = 'main') => judge([{ name: 'test.yml', text }], { ...KNOWN, base, defaultBranch: base, reviewed: new Set(reviewed) });
/** `<job>: <why>` for each job that gets secrets, and the problem of each file. Most of the jobs here state no rights and no runner. */
const said = (found: readonly Finding[]) => found.filter(one => 'problem' in one || one.gets.some(({ kind }) => kind === 'secrets')).map(one => ('job' in one ? `${one.job}: ${one.why}` : `${one.file}: ${one.problem}`));
const judged = (text: string, ...more: [string[]?, string?]) => said(findings(text, ...more));
/** A workflow with one job, `test`, that uses a secret. */
const job = (on: string, more = '', steps = STEPS) => `on: ${on}\njobs:\n  test:\n    runs-on: ubuntu-latest\n${more === '' ? '' : `${more.split('\n').map(line => `    ${line}`).join('\n')}\n`}${steps}`;
const when = (condition: string, on = 'pull_request') => judged(job(on, `if: \${{ ${condition} }}`));

describe('what uses secrets', () => {
  test('escape: a deploy key in a test job; the control names GITHUB_TOKEN', () => {
    expect(judged(job('pull_request'))).toEqual(['test: none']);
    expect(judged(job('pull_request').replace('DEPLOY_KEY', 'GITHUB_TOKEN'))).toEqual([]);
  });

  test.each([
    'secrets.DEPLOY_KEY', 'secrets.GITHUB_TOKEN_2', 'SECRETS.Deploy_Key', "secrets['DEPLOY_KEY']", 'secrets[github.actor]', 'toJSON(secrets)', 'secrets', 'secrets . KEY', "github.token || secrets.KEY", "format('}}', secrets.KEY)", 'secrets.GITHUB_TOKEN || secrets.KEY', "format('it''s', secrets.KEY)",
  ])('escape: %s', expression => expect(judged(job('push', '', `    steps:\n      - run: |\n          echo hi \${{ ${expression} }}\n`))).toEqual(['test: none']));

  test.each(['secrets.GITHUB_TOKEN', 'secrets.github_token', "secrets['GITHUB_TOKEN']", 'github.token', 'vars.secrets', 'steps.secrets-scan.outputs.x', 'env.secrets'])('controls: %s', expression =>
    expect(judged(job('push', '', `    steps:\n      - run: |\n          echo hi \${{ ${expression} }} secrets.KEY\n`))).toEqual([]));

  test('in the env of the workflow, for all jobs', () => {
    const both = `${job('push', '', '')}    steps: []\n  lint:\n    steps: []\n`;
    expect(judged(both)).toEqual([]);
    expect(judged(`env: { KEY: "\${{ secrets.KEY }}" }\n${both}`)).toEqual(['test: none', 'lint: none']);
  });

  test('handed to another workflow', () => {
    expect(judged(job('push', 'uses: ./.github/workflows/deploy.yml\nsecrets: inherit', ''))).toEqual(['test: none']);
    expect(judged(job('push', 'uses: ./.github/workflows/deploy.yml', ''))).toEqual([]);
  });

  test('a sign-in to a cloud, for the job or for all of them', () => {
    const none = '    steps: []\n';
    expect(judged(job('push', 'permissions: { id-token: write }', none))).toEqual(['test: none']);
    expect(judged(job('push', 'permissions: write-all', none))).toEqual(['test: none']);
    expect(judged(`permissions: { id-token: write }\n${job('push', '', none)}`)).toEqual(['test: none']);
    // The job's own take the place of those of the workflow.
    expect(judged(`permissions: { id-token: write }\n${job('push', 'permissions: { contents: read }', none)}`)).toEqual([]);
    expect(judged(job('push', 'permissions: { id-token: read, contents: write }', none))).toEqual([]);
  });

  test('a condition on a step changes nothing', () => {
    expect(judged(job('push', '', "    steps:\n      - if: github.ref == 'refs/heads/main'\n        run: deploy\n        env: { KEY: \"${{ secrets.KEY }}\" }\n"))).toEqual(['test: none']);
  });
});

describe('what starts a job', () => {
  test.each<[string, boolean]>([
    ['push', true], ['create', true], ['pull_request', true], ['pull_request_target', true], ['pull_request_review', true], ['pull_request_review_comment', true], ['Push', true], ['deployment', true], ['deployment_status', true],
    ['[workflow_dispatch, push]', true], ['{ push: , schedule: [{ cron: "0 0 * * *" }] }', true], ['{ pull_request: { types: [closed] } }', true], ['{ pull_request: { types: closed } }', true],
    ['workflow_dispatch', false], ['[schedule, workflow_run, issue_comment, workflow_call, merge_group, delete]', false], ['{ workflow_call: { secrets: { KEY: { required: true } } } }', false],
  ])('on: %s', (on, starts) => expect(judged(job(on))).toEqual(starts ? ['test: none'] : []));

  test('escape: a deployment of the branch, such as the preview of a host: its commit is what an agent wrote', () => {
    const on = (condition: string) => when(condition, 'deployment_status');
    expect(judged(job('[deployment_status]'))).toEqual(['test: none']);
    expect(judged(job('{ push: { branches: [main] }, deployment_status: }'))).toEqual(['test: none']);
    // A deployment that was made of a commit has no branch: a condition for other branches holds nothing back.
    expect(on("!startsWith(github.ref_name, 'wozka/')")).toEqual(['test: none']);
    expect(on("!startsWith(github.head_ref || github.ref_name, 'wozka/')")).toEqual(['test: none']);
    // What the host says of it is not known here.
    for (const condition of ["github.event.deployment_status.state == 'success'", "github.event.deployment.environment == 'production'", "github.event.action == 'created'"]) expect([condition, on(condition)]).toEqual([condition, ['test: unclear']]);
    // Controls: only the base branch by its name, a person, and no secret.
    expect(on("github.ref == 'refs/heads/main'")).toEqual([]);
    expect(on("github.ref_name == github.event.repository.default_branch && github.event.deployment_status.state == 'success'")).toEqual([]);
    expect(judged(job('deployment_status', 'environment: ci'), ['ci'])).toEqual([]);
    expect(judged(job('deployment_status').replace('DEPLOY_KEY', 'GITHUB_TOKEN'))).toEqual([]);
  });

  test('push: which patterns can match a branch of the factory', () => {
    const [can, cannot] = [
      ['wozka/**', 'wozka/*', 'wozka/12-cart', '**', '*/**', '*/*', 'w**', 'w*/x', 'wozk?/x', 'wozkaa?/x', 'wozka+/x', '[a-z]ozka/x', 'woz[k]a/x', 'wozka/12?', '**-cart'],
      ['main', '*', 'w*', 'wozka', 'release/**', 'feature/*', 'v[0-9]', 'wozka-*', 'x**', 'Main', 'wozka2/**'],
    ];
    expect(can.filter(pattern => !pushStarts({ branches: [pattern] }))).toEqual([]);
    expect(cannot.filter(pattern => pushStarts({ branches: [pattern] }))).toEqual([]);
    expect(pushStarts({ branches: cannot })).toBe(false);
    expect(pushStarts({ branches: [...cannot, '**'] })).toBe(true);
    expect([pushStarts({ branches: 'main' }), pushStarts({ branches: '**' })]).toEqual([false, true]);
    // What is taken away again is not looked at, and a list of that alone says nothing.
    expect([pushStarts({ branches: ['**', '!wozka/**'] }), pushStarts({ branches: ['main', '!wozka/**'] }), pushStarts({ branches: ['!main'] })]).toEqual([true, false, true]);
  });

  test('push: branches-ignore, tags and paths', () => {
    expect(['wozka/**', '**', '*/**'].filter(pattern => pushStarts({ 'branches-ignore': ['main', pattern] }))).toEqual([]);
    expect(['main', '*', 'wozka/*', 'wozka/1**', '!wozka/**'].filter(pattern => !pushStarts({ 'branches-ignore': [pattern] }))).toEqual([]);
    expect(pushStarts({ 'branches-ignore': ['wozka/**', '!wozka/12'] })).toBe(true);
    expect([pushStarts({ tags: ['v*'] }), pushStarts({ 'tags-ignore': ['v*'] }), pushStarts({ tags: ['v*'], branches: ['**'] }), pushStarts({ tags: ['v*'], branches: ['main'] })]).toEqual([false, false, true, false]);
    expect([pushStarts({ paths: ['docs/**'] }), pushStarts({ 'paths-ignore': ['**'] }), pushStarts(null), pushStarts({}), pushStarts({ branches: [7] }), pushStarts({ branches: { a: 1 } })]).toEqual([true, true, true, true, true, true]);
  });

  test('a pull request: the base branch has to pass', () => {
    const passes = (filter: unknown, base = 'main') => pullStarts(filter, base);
    expect([passes(null), passes({ branches: ['main'] }), passes({ branches: ['m*'] }), passes({ branches: ['**'] }), passes({ paths: ['x'] }), passes({ branches: ['!x'] })]).toEqual([true, true, true, true, true, true]);
    expect([passes({ branches: ['release/**', 'develop', 'mainly'] }), passes({ 'branches-ignore': ['main'] }), passes({ 'branches-ignore': ['*'] })]).toEqual([false, false, false]);
    expect([passes({ branches: ['*'] }, 'dev/next'), passes({ 'branches-ignore': ['*'] }, 'dev/next'), passes({ branches: ['dev/*'] }, 'dev/next')]).toEqual([false, true, true]);
    expect(judged(job('{ pull_request: { branches: [develop] } }'))).toEqual([]);
    expect(judged(job('{ pull_request: { branches: [develop] } }'), [], 'develop')).toEqual(['test: none']);
  });
});

describe('a gate', () => {
  test('that of the documentation, as it is there', () => {
    const gated = GATE.replace(/\n$/, `\n${STEPS}`);
    expect(gated).toContain('DEPLOY_KEY');
    expect(judged(gated)).toEqual([]);
    // It also holds for a push, beside the pull request.
    expect(judged(gated.replace('on:\n', 'on:\n  push:\n'))).toEqual([]);
    // The control: without the condition.
    expect(judged(gated.replace(/    if: .*\n/, ''))).toEqual(['e2e: none']);
  });

  test('the workflow of docs/testing.md, with which the gate is tried on GitHub, has that same condition', () => {
    const [, tried] = /```yaml\n(# \.github\/workflows\/wozka-gate\.yml\n[\s\S]*?)```/.exec(readFileSync(join(ROOT, 'docs', 'testing.md'), 'utf8'))!;
    expect(judged(tried!)).toEqual([]);
    expect(tried).toContain(/if: .*\n/.exec(GATE)![0]);
    expect(judged(tried!.replace(/    if: .*\n/, ''))).toEqual(['e2e: none']);
  });

  test('escape: a label that stays', () => {
    const stays = GATE.replace(/\n$/, `\n${STEPS}`).replace(/if: .*\n/, "if: ${{ !startsWith(github.head_ref || github.ref_name, 'wozka/') || contains(github.event.pull_request.labels.*.name, 'ci-ok') }}\n");
    expect(judged(stays)).toEqual(['e2e: stays']);
    expect(when("contains(github.event.pull_request.labels.*.name, 'ci-ok')")).toEqual(['test: stays']);
  });

  test('escape: any label', () => {
    const on = '{ pull_request: { types: [labeled] } }';
    expect(judged(job(on))).toEqual(['test: none']);
    expect(when("github.event.action == 'labeled'", on)).toEqual(['test: none']);
    expect(when("github.event.label.name != 'skip-ci'", on)).toEqual(['test: none']);
    expect(when('github.event.label', on)).toEqual(['test: none']);
    // Controls.
    expect(when("github.event.label.name == 'ci-ok'", on)).toEqual([]);
    expect(when("startsWith(github.event.label.name, 'ci-')", on)).toEqual([]);
  });

  test('escape: a label that is taken off is no approval', () => {
    const types = (all: string) => `{ pull_request: { types: [${all}] } }`;
    expect(when("github.event.label.name == 'ci-ok'", types('labeled, unlabeled'))).toEqual(['test: unclear']);
    expect(when("github.event.action == 'labeled' && github.event.label.name == 'ci-ok'", types('labeled, unlabeled'))).toEqual([]);
  });

  test('a condition for other branches, or for one that is not the factory\'s', () => {
    for (const condition of ["github.ref == 'refs/heads/main'", "github.ref_name == github.event.repository.default_branch", "startsWith(github.ref, 'refs/tags/')", "!startsWith(github.ref_name, 'wozka/')", "github.event_name == 'schedule'"]) {
      expect([condition, when(condition, 'push')]).toEqual([condition, []]);
    }
    for (const condition of ["!startsWith(github.head_ref, 'wozka/')", "github.event.pull_request.head.repo.fork", "github.event.pull_request.head.repo.full_name != github.repository", 'false']) expect([condition, when(condition)]).toEqual([condition, []]);
    // Escapes: conditions that are met for the factory's pull request, or that cannot be judged.
    expect(when("github.event.pull_request.head.repo.full_name == github.repository")).toEqual(['test: none']);
    expect(when("github.actor != 'dependabot[bot]'")).toEqual(['test: unclear']);
    expect(when('!github.event.pull_request.draft')).toEqual(['test: unclear']);
    // `head_ref` is empty for a push and for a review, so this holds nothing back there.
    expect(when("!startsWith(github.head_ref, 'wozka/')", 'push')).toEqual(['test: none']);
    expect(when("!startsWith(github.head_ref, 'wozka/')", 'pull_request_review')).toEqual(['test: none']);
    // This one names the default branch, which `pull_request_target` runs in.
    expect(when("github.ref == 'refs/heads/main'", 'pull_request_target')).toEqual(['test: none']);
  });

  test('a job for merged pull requests only: a person merged; escape: one for every close, which the factory does itself', () => {
    const on = '{ pull_request: { types: [closed] } }';
    expect(when('github.event.pull_request.merged == true', on)).toEqual([]);
    expect(when('github.event.pull_request.merged', on)).toEqual([]);
    expect(judged(job(on))).toEqual(['test: none']);
  });

  test('has to hold for every event that starts the job', () => {
    const only = "if: github.event_name != 'push'";
    expect(judged(job('push', only))).toEqual([]);
    expect(judged(job('[push, pull_request]', only))).toEqual(['test: none']);
  });

  test('an environment with required reviewers; escape: one without', () => {
    for (const environment of ['environment: CI', 'environment: { name: ci, url: https://acme.example }']) {
      expect(judged(job('push', environment), ['ci'])).toEqual([]);
      expect(findings(job('push', environment), ['other'])).toMatchObject([{ job: 'test', why: 'none', environment: expect.stringMatching(/^ci$/i) }]);
    }
    // A name that is worked out during the run is not known.
    expect(judged(job('push', 'environment: ${{ github.ref_name }}'), ['ci'])).toEqual(['test: none']);
    expect(environmentsOf([{ name: 'a.yml', text: job('push', 'environment: ci') }, { name: 'b.yml', text: job('push', 'environment: { name: CI }') }, { name: 'c.yml', text: job('push', 'environment: ${{ x }}') }, { name: 'd.yml', problem: 'x' }])).toEqual(['CI']);
  });

  const after = (more: string) => `on: push\njobs:\n  approve:\n    environment: ci\n    steps: []\n  build:\n    needs: approve\n    steps: []\n  deploy:\n    needs: [build]\n${more}${STEPS}`;
  test('a job that needs a gated one, also over another; escape: one that runs all the same', () => {
    expect(judged(after(''), ['ci'])).toEqual([]);
    expect(judged(after("    if: github.event_name == 'push'\n"), ['ci'])).toEqual([]);
    expect(judged(after('    if: always()\n'), ['ci'])).toEqual(['deploy: none']);
    expect(judged(after('    if: ${{ !cancelled() }}\n'), ['ci'])).toEqual(['deploy: unclear']);
    expect(judged(after("    if: always() && github.ref == 'refs/heads/main'\n"), ['ci'])).toEqual([]);
    // Without the reviewers nothing is held back.
    expect(judged(after(''))).toEqual(['deploy: none']);
    // A job that is not there, and a circle, hold nothing back.
    expect(judged(job('push', 'needs: gone'))).toEqual(['test: none']);
    expect(judged(job('push', 'needs: test'))).toEqual(['test: none']);
  });
});

describe('what cannot be judged', () => {
  test('a condition on another job', () => expect(judged(job('push', "if: needs.changes.outputs.src == 'true'"))).toEqual(['test: unclear']));

  test('a file that is no workflow, or could not be read', () => {
    expect(judged('on: [push')).toEqual(['test.yml: it is no YAML that can be read']);
    expect(judged('- on: push')).toEqual(['test.yml: it is no workflow']);
    expect(judged('')).toEqual(['test.yml: it is no workflow']);
    expect(judged('jobs: {}')).toEqual(['test.yml: what starts it cannot be read']);
    expect(judged('on: push\njobs: [a]')).toEqual(['test.yml: its jobs cannot be read']);
    expect(judged(job('push', 'if: false\nif: true'))).toEqual(['test.yml: it holds a key twice']);
    expect(said(judge([{ name: 'big.yml', problem: 'it is larger than 1 MB' }], KNOWN))).toEqual(['big.yml: it is larger than 1 MB']);
  });

  test('kinds of an event that cannot be read count as any', () => {
    expect(judged(job('{ pull_request: { types: [7] } }', "if: github.event.action == 'labeled' && github.event.label.name == 'ci-ok'"))).toEqual(['test: unclear']);
  });
});

/** What a job gets, in one text for each kind. */
const of = (gets: Gets): string => {
  if (gets.kind === 'secrets') return 'secrets';
  if (gets.kind === 'rights') return `rights ${[gets.unsure, ...gets.scopes].filter(Boolean).join(' ')}`;
  return gets.runners.map(({ labels = ['unread'], own, called }) => `${own ? 'own' : 'unsure'} runner ${labels.join('+')}${called === undefined ? '' : ` of ${[called.file, called.job].filter(Boolean).join(' ')}`}`).join(', ');
};
/** `<file> <job>: <what it gets>` for each finding. */
const all = (found: readonly Finding[]) => found.map(one => ('job' in one ? `${one.file} ${one.job}: ${one.gets.map(of).join('; ')}` : `${one.file}: ${one.problem}`));
const HOSTED = 'runs-on: ubuntu-latest';
const READS = 'permissions: { contents: read }';
/** What the job `test` without a secret gets, in a workflow with these lines on top. */
const gets = (lines: readonly string[], { top = '', on = 'pull_request', reviewed = [] as string[], others = {} as Record<string, string> } = {}) =>
  all(judge([{ name: 'test.yml', text: `${top === '' ? '' : `${top}\n`}on: ${on}\njobs:\n  test:\n${lines.map(line => `    ${line}\n`).join('')}` }, ...Object.entries(others).map(([name, text]) => ({ name, text }))], { ...KNOWN, reviewed: new Set(reviewed) }));

describe('a token that can write', () => {
  const rights = (permissions: string | undefined, more: Parameters<typeof gets>[1] = {}) => gets([HOSTED, ...(permissions === undefined ? [] : [`permissions: ${permissions}`])], more);

  test('escape: a test job with `contents: write`; control: `contents: read`', () => {
    expect(rights('{ contents: write }')).toEqual(['test.yml test: rights contents']);
    expect(rights('{ contents: read }')).toEqual([]);
  });

  test.each(['contents', 'packages', 'actions', 'pull-requests', 'a-scope-of-tomorrow'])('escape: %s alone; control: with read and none', scope => {
    expect(rights(`{ ${scope}: write }`)).toEqual([`test.yml test: rights ${scope}`]);
    expect([rights(`{ ${scope}: read }`), rights(`{ ${scope}: none }`)]).toEqual([[], []]);
  });

  test('write-all gives a sign-in to a cloud too, and id-token alone only that', () => {
    expect(rights('write-all')).toEqual(['test.yml test: secrets; rights write-all']);
    expect(rights('{ id-token: write }')).toEqual(['test.yml test: secrets']);
    expect(rights('{ id-token: write, packages: write, contents: write }')).toEqual(['test.yml test: secrets; rights packages contents']);
  });

  test('escape: a value that cannot be read', () => {
    expect(rights('{ contents: Write, packages: read }')).toEqual(['test.yml test: rights unread contents']);
    for (const value of ['', 'all', '[contents]', '7', '"${{ inputs.rights }}"']) expect([value, rights(value)]).toEqual([value, ['test.yml test: rights unread']]);
  });

  test('the block of the job counts, and not that of the workflow', () => {
    expect(rights('{ contents: read }', { top: 'permissions: write-all' })).toEqual([]);
    expect(rights('{ packages: write }', { top: READS })).toEqual(['test.yml test: rights packages']);
    expect(rights(undefined, { top: READS })).toEqual([]);
    expect(rights(undefined, { top: 'permissions: { contents: write }' })).toEqual(['test.yml test: rights contents']);
  });

  test('escape: no block at all; controls: one that gives nothing, for the workflow or the job', () => {
    expect(rights(undefined)).toEqual(['test.yml test: rights unstated']);
    for (const block of ['{}', 'read-all']) expect([rights(block), rights(undefined, { top: `permissions: ${block}` })]).toEqual([[], []]);
  });

  test('a job that calls a workflow: its own rights count, which GitHub gives the other no more than', () => {
    const others = { 'build.yml': `on: workflow_call\npermissions: write-all\njobs:\n  build:\n    ${HOSTED}\n` };
    expect(gets(['uses: ./.github/workflows/build.yml', 'permissions: { contents: write }'], { others })).toEqual(['test.yml test: rights contents']);
    expect(gets(['uses: ./.github/workflows/build.yml', READS], { others })).toEqual([]);
  });

  test('a release on the default branch, and a job that waits for a person; escape: without reviewers', () => {
    expect(rights('{ contents: write }', { on: '{ push: { branches: [main] } }' })).toEqual([]);
    const inRelease = [HOSTED, 'permissions: { contents: write }', 'environment: release'];
    expect(gets(inRelease, { reviewed: ['release'] })).toEqual([]);
    expect(gets(inRelease)).toEqual(['test.yml test: rights contents']);
  });
});

describe('a runner', () => {
  const on = (runsOn: string, more: readonly string[] = [], rest: Parameters<typeof gets>[1] = {}) => gets([`runs-on: ${runsOn}`, READS, ...more], rest);

  test("escape: the repo's own; controls: GitHub's, also as a list of one", () => {
    expect(on('self-hosted')).toEqual(['test.yml test: own runner self-hosted']);
    expect(on('[self-hosted, linux]')).toEqual(['test.yml test: own runner self-hosted+linux']);
    for (const label of ['ubuntu-latest', '[ubuntu-latest]', 'Ubuntu-24.04', 'macos-15', 'windows-2025']) expect([label, on(label)]).toEqual([label, []]);
  });

  test('escape: what may be one of its own: several labels, a group, and a label that is not known', () => {
    expect(on('[ubuntu-latest, ubuntu-24.04]')).toEqual(['test.yml test: unsure runner ubuntu-latest+ubuntu-24.04']);
    expect(on('{ group: large }')).toEqual(['test.yml test: unsure runner group large']);
    expect(on('{ group: large, labels: [self-hosted] }')).toEqual(['test.yml test: own runner group large+self-hosted']);
    expect(on('{ labels: ubuntu-latest }')).toEqual(['test.yml test: unsure runner ubuntu-latest']);
    for (const label of ['fast-linux', 'ubuntu-latest-16-cores', 'ubuntu-18.04']) expect([label, on(label)]).toEqual([label, [`test.yml test: unsure runner ${label}`]]);
  });

  test('escape: what cannot be read', () => {
    for (const value of ['${{ vars.RUNNER }}', "${{ github.ref == 'x' && 'self-hosted' || 'ubuntu-latest' }}", '["${{ vars.A }}", linux]', '{ group: "${{ vars.A }}" }', '[]', '7', '']) expect([value, on(value)]).toEqual([value, ['test.yml test: unsure runner unread']]);
    expect(gets([READS])).toEqual(['test.yml test: unsure runner unread']);
  });

  const inMatrix = (matrix: string, runsOn = '${{ matrix.os }}') => on(runsOn, [`strategy: { matrix: ${matrix} }`]);
  test("a matrix that is written out: of GitHub's runners; escape: with one more", () => {
    expect(inMatrix('{ os: [ubuntu-latest, windows-latest, macos-latest] }')).toEqual([]);
    expect(inMatrix('{ OS: [ubuntu-latest], node: [22, 24] }', '["${{matrix.os}}"]')).toEqual([]);
    expect(inMatrix('{ os: [ubuntu-latest, builder, self-hosted] }')).toEqual(['test.yml test: unsure runner builder, own runner self-hosted']);
  });

  test('a matrix with `include`', () => {
    expect(inMatrix('{ os: [ubuntu-latest], include: [{ os: macos-15, node: 24 }, { node: 22 }] }')).toEqual([]);
    expect(inMatrix('{ include: [{ os: ubuntu-latest }, { os: macos-15 }] }')).toEqual([]);
    expect(inMatrix('{ os: [ubuntu-latest], include: [{ os: builder }] }')).toEqual(['test.yml test: unsure runner builder']);
  });

  test('escape: a matrix that is worked out, or that does not say it', () => {
    for (const matrix of ['"${{ fromJSON(needs.a.outputs.b) }}"', '{ os: "${{ fromJSON(vars.OS) }}" }', '{ os: [ubuntu-latest], include: "${{ fromJSON(vars.OS) }}" }', '{ os: [ubuntu-latest, "${{ vars.OS }}"] }', '{ os: [ubuntu-latest], include: [{ os: [a, b] }] }', '{ os: [[self-hosted, linux]] }', '{ node: [22] }']) {
      expect([matrix, inMatrix(matrix)]).toEqual([matrix, ['test.yml test: unsure runner unread']]);
    }
    expect(inMatrix('{ os: [{ name: ubuntu-latest }] }', '${{ matrix.os.name }}')).toEqual(['test.yml test: unsure runner unread']);
    expect(on('${{ matrix.os }}')).toEqual(['test.yml test: unsure runner unread']);
  });

  const called = (runsOn: string, more = '') => `on: workflow_call\njobs:\n  build:\n    runs-on: ${runsOn}\n${more}`;
  const calls = (file: string, others: Record<string, string> = {}, more: readonly string[] = []) => gets([`uses: ${file}`, READS, ...more], { others, reviewed: ['ci'] });
  const BUILD = './.github/workflows/build.yml';
  test("escape: a called workflow of the same repo on the repo's own; control: on GitHub's", () => {
    expect(calls(BUILD, { 'build.yml': called('self-hosted') })).toEqual(['test.yml test: own runner self-hosted of build.yml build']);
    expect(calls(BUILD, { 'build.yml': called('ubuntu-latest') })).toEqual([]);
  });

  test('escape: over one more workflow, and two that call each other', () => {
    const next = 'on: workflow_call\njobs:\n  on:\n    uses: ./.github/workflows/last.yml\n';
    expect(calls(BUILD, { 'build.yml': next, 'last.yml': called('self-hosted') })).toEqual(['test.yml test: own runner self-hosted of last.yml build']);
    expect(calls(BUILD, { 'build.yml': next, 'last.yml': called('ubuntu-latest') })).toEqual([]);
    const back = `  back:\n    uses: ${BUILD}\n`;
    expect(calls(BUILD, { 'build.yml': next, 'last.yml': called('ubuntu-latest', back) })).toEqual([]);
    expect(calls(BUILD, { 'build.yml': next, 'last.yml': called('builder', back) })).toEqual(['test.yml test: unsure runner builder of last.yml build']);
  });

  test('escape: a called workflow that is missing or cannot be read; one of another repo is not judged', () => {
    expect(calls(BUILD)).toEqual(['test.yml test: unsure runner unread of build.yml']);
    expect(calls(BUILD, { 'build.yml': 'on: [' })).toEqual(['test.yml test: unsure runner unread of build.yml', 'build.yml: it is no YAML that can be read']);
    expect(calls('acme/webshop/.github/workflows/build.yml@main')).toEqual(['test.yml test: unsure runner unread of acme/webshop/.github/workflows/build.yml@main']);
    expect(calls('7')).toEqual(['test.yml test: unsure runner unread']);
    expect(calls('acme/shared/.github/workflows/build.yml@v1')).toEqual([]);
  });

  test('in a called workflow the gates of its jobs count, as GitHub asks for them there', () => {
    expect(calls(BUILD, { 'build.yml': called('self-hosted', '    environment: ci\n') })).toEqual([]);
    expect(calls(BUILD, { 'build.yml': called('self-hosted', "    if: github.event_name == 'push'\n") })).toEqual([]);
    expect(calls(BUILD, { 'build.yml': called('self-hosted', '    if: inputs.own\n') })).toEqual(['test.yml test: own runner self-hosted of build.yml build']);
  });

  test('a job that waits for a person; escape: without reviewers', () => {
    expect(on('self-hosted', ['environment: ci'], { reviewed: ['ci'] })).toEqual([]);
    expect(on('self-hosted', ['environment: ci'])).toEqual(['test.yml test: own runner self-hosted']);
  });
});

describe('a push to one branch', () => {
  const HEAD = 'wozka/12-fix-cart';
  const pushed = (text: string, more: Partial<Known> = {}) => said(judge([{ name: 'test.yml', text }], { ...KNOWN, head: HEAD, ...more }));

  test('a condition on its full name has an answer; without the name it has none', () => {
    for (const [event, condition] of [['pull_request', `github.head_ref != '${HEAD}'`], ['pull_request_review', `github.event.pull_request.head.ref != '${HEAD}'`], ['push', `github.ref_name != '${HEAD}'`], ['push', `github.ref != 'refs/heads/${HEAD}'`], ['push', `github.event.ref != 'refs/heads/${HEAD}'`], ['create', `github.event.ref != '${HEAD}'`]] as const) {
      const text = job(event, `if: \${{ ${condition} }}`);
      expect([condition, pushed(text), pushed(text, { head: 'wozka/12-fix-cart-2' }), judged(text)]).toEqual([condition, [], ['test: none'], ['test: unclear']]);
    }
  });

  test('the filters of `push` are compared with its exact name', () => {
    expect(['wozka/**', 'wozka/*', '**', HEAD, 'wozka/12-*'].filter(pattern => !pushStarts({ branches: [pattern] }, HEAD))).toEqual([]);
    expect(['main', '*', 'wozka/13-*', 'wozka/12'].filter(pattern => pushStarts({ branches: [pattern] }, HEAD))).toEqual([]);
    expect(['wozka/**', '**', '*/**', HEAD].filter(pattern => pushStarts({ 'branches-ignore': [pattern] }, HEAD))).toEqual([]);
    expect(['main', '*', 'wozka/1**'].filter(pattern => !pushStarts({ 'branches-ignore': [pattern] }, HEAD))).toEqual([]);
    // The branch of a pull request that was handed over can have any name.
    expect([pushStarts({ branches: ['wozka/**'] }, 'fix-cart'), pushStarts({ 'branches-ignore': ['wozka/**'] }, 'fix-cart'), pushStarts({ 'branches-ignore': ['*/**'] }, 'fix-cart'), pushStarts({ branches: ['fix-*'] }, 'fix-cart')]).toEqual([false, true, true, true]);
  });

  test('escape: a branch outside wozka/ is not held back by the gate of the documentation', () => {
    const gated = GATE.replace(/\n$/, `\n${STEPS}`);
    expect([pushed(gated), pushed(gated, { head: 'fix-cart' })]).toEqual([[], ['e2e: none']]);
  });

  test('a base branch that is not the default one', () => {
    const more = { base: 'develop' };
    expect(pushed(job('{ pull_request: { branches: [develop] } }'), more)).toEqual(['test: none']);
    expect(pushed(job('{ pull_request: { branches: [main] } }'), more)).toEqual([]);
    expect(pushed(job('pull_request', 'if: github.base_ref == github.event.repository.default_branch'), more)).toEqual([]);
    // `pull_request_target` runs in the default branch, also for a pull request into another.
    expect(pushed(job('pull_request_target', "if: github.ref == 'refs/heads/main'"), more)).toEqual(['test: none']);
    expect(pushed(job('pull_request_target', "if: github.ref == 'refs/heads/develop'"), more)).toEqual([]);
  });

  test('only for the events that the files count for', () => {
    expect(pushed(job('[push, pull_request]', "if: github.event_name == 'push'"), { events: ['pull_request'] })).toEqual([]);
    expect(pushed(job('[push, pull_request]', "if: github.event_name == 'push'"))).toEqual(['test: none']);
  });
});

test("this repo's own workflows: only sandbox.yml cannot be judged", () => {
  const folder = join(ROOT, '.github', 'workflows');
  const judgedFile = (name: string) => all(judge([{ name, text: readFileSync(join(folder, name), 'utf8') }], { ...KNOWN, repo: 'acme/factory', reviewed: new Set(['sandbox-approval']) }));
  expect(readdirSync(folder).sort()).toEqual(['ci.yml', 'nightly.yml', 'platforms.yml', 'release.yml', 'sandbox.yml']);
  // Secrets: only a job of release.yml has some, and it runs for a tag only. Rights: each job states its own, and the one that
  // writes is in release.yml too. Runners: they are GitHub's, written out in the matrix or the job.
  for (const name of ['ci.yml', 'nightly.yml', 'platforms.yml', 'release.yml']) expect([name, judgedFile(name)]).toEqual([name, []]);
  // Secrets: the environment of `suite` is chosen by an expression: `sandbox-approval`, with a reviewer, for a pull request.
  // Only a name that is written out counts. Runners: the matrix of `release` and `suite` comes from a job before them, so
  // which ones they are cannot be read. Rights: each job states that it only reads. So the factory would not work on this
  // repo without `ci_secrets: accepted` and `ci_runners: accepted`, or a job for each environment and a matrix written out.
  expect(judgedFile('sandbox.yml')).toEqual(['sandbox.yml release: unsure runner unread', 'sandbox.yml suite: secrets; unsure runner unread']);
});
