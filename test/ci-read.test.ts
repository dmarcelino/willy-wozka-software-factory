// What the factory reads of a repo to judge its CI: design decision 4 of gate-ci-secrets, with the stand-in for GitHub.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { look } from '../src/ci/read.ts';
import { GitHub } from '../src/github/api.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);
const REPO = 'github.com/acme/webshop';
const FILE = '.github/workflows/test.yml';

let gitHub: StandInGitHub;
beforeEach(async () => void (gitHub = await standInGitHub()));
afterEach(() => gitHub.stop());
const as = () => new GitHub({ repo: REPO, tokens: async () => TOKEN, address: gitHub.address });
const looked = async (last?: Awaited<ReturnType<typeof look>>) => {
  gitHub.answered.length = 0;
  const found = await look(as(), REPO, last);
  return { ...found, said: found.findings.map(one => ('job' in one ? `${one.file} ${one.job}: ${one.why}` : `${one.file}: ${one.problem}`)) };
};
const calls = () => gitHub.answered.map(call => call.replace('/api/repos/acme/webshop', '').replace(/blobs\/\w+/, 'blobs/<sha>'));

describe('the files', () => {
  test('an empty repo, one without the folder, and one with other files in .github', async () => {
    expect((await looked()).said).toEqual([]);
    await put(gitHub, { 'README.md': 'example\n' });
    expect((await looked()).said).toEqual([]);
    expect(calls()).toEqual(['200 GET ', '200 GET /contents']);
    await put(gitHub, { '.github/CODEOWNERS': '* @acme/web\n', '.github/dependabot.yml': workflow() });
    expect((await looked()).said).toEqual([]);
  });

  test('each file ending in .yml or .yaml, and no other', async () => {
    await put(gitHub, { [FILE]: workflow(), '.github/workflows/b.yaml': workflow({ job: 'deploy' }), '.github/workflows/notes.md': workflow(), '.github/workflows/old/test.yml': workflow() });
    expect((await looked()).said).toEqual(['b.yaml deploy: none', 'test.yml e2e: none']);
  });

  test('the default branch counts, whatever its name', async () => {
    await put(gitHub, { [FILE]: workflow() });
    await put(gitHub, { 'README.md': 'example\n' }, 'trunk');
    await gitHub.git.text(['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    const found = await looked();
    expect([found.base, found.said]).toEqual(['trunk', []]);
    await gitHub.git.text(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    // The last look was at another branch, so nothing of it is taken over.
    expect((await looked(found)).said).toEqual(['test.yml e2e: none']);
  });

  test('a list that did not change: no file is read again, and a change of one reads that one', async () => {
    await put(gitHub, { [FILE]: workflow(), '.github/workflows/b.yml': workflow({ job: 'b' }) });
    const first = await looked();
    expect(calls().filter(call => call.includes('blobs'))).toHaveLength(2);
    const second = await looked(first);
    expect(second.said).toEqual(first.said);
    expect(calls()).toEqual(['200 GET ', '304 GET /contents', '304 GET /contents/.github/workflows']);
    await put(gitHub, { [FILE]: workflow({ more: GATE }) });
    expect((await looked(second)).said).toEqual(['b.yml b: none']);
    expect(calls().filter(call => call.includes('blobs'))).toHaveLength(1);
  });

  test('escape: a link, a file over 1 MB, one that is no text, and a link in the place of a folder cannot be read; control: a file under 1 MB', async () => {
    await put(gitHub, { '.github/workflows/link.yml': '->../../test.yml', '.github/workflows/big.yml': `${workflow({ more: GATE })}#${'x'.repeat(1_000_000)}\n`, '.github/workflows/fine.yml': `${workflow({ more: GATE })}#${'x'.repeat(900_000)}\n` });
    expect((await looked()).said).toEqual(['big.yml: it is larger than 1 MB', 'link.yml: it is no file']);
    await put(gitHub, { '.github/workflows/link.yml': undefined, '.github/workflows/big.yml': undefined, '.github/workflows/fine.yml': undefined, '.github/workflows': '->../ci' });
    expect((await looked()).said).toEqual(['.github/workflows: it is no folder']);
    await put(gitHub, { '.github/workflows': undefined, '.github': '->ci' });
    expect((await looked()).said).toEqual(['.github: it is a link']);
  });

  test('escape: a file that is no text in UTF-8', async () => {
    await put(gitHub, { [FILE]: 'x' });
    gitHub.intercept = request => (request.url.includes('/git/blobs/') ? Response.json({ encoding: 'base64', content: Buffer.from([0x6f, 0xff, 0xfe]).toString('base64') }) : undefined);
    expect((await looked()).said).toEqual(['test.yml: it is no text in UTF-8']);
  });

  test('escape: a folder with more files than GitHub names', async () => {
    await put(gitHub, { [FILE]: workflow({ more: GATE }) });
    gitHub.intercept = request => (request.url.includes('/contents/.github/workflows') ? Response.json(Array.from({ length: 1000 }, (_, n) => ({ name: `${n}.txt`, type: 'file', size: 1, sha: 'a'.repeat(40) }))) : undefined);
    expect((await looked()).said).toEqual(['.github/workflows/: it holds more files than GitHub names']);
  });
});

describe('no answer', () => {
  test('a refusal and no answer fail the look, at each of its calls', async () => {
    await put(gitHub, { [FILE]: workflow() });
    for (const part of [/webshop$/, /contents\?/, /workflows\?/, /blobs/]) {
      for (const status of [403, 500]) {
        gitHub.intercept = request => (part.test(request.url) ? new Response('{"message":"No"}', { status }) : undefined);
        expect(await looked().then(() => 'read', error => error.status)).toBe(status);
      }
    }
    gitHub.intercept = undefined;
    expect((await looked()).said).toHaveLength(1);
  });

  test('escape: a root that is not found is no empty repo', async () => {
    await put(gitHub, { [FILE]: workflow() });
    gitHub.intercept = request => (/contents\?/.test(request.url) ? new Response('{"message":"Not Found"}', { status: 404 }) : undefined);
    expect(await looked().then(() => 'read', error => error.message)).toContain('"Contents: read"');
  });
});

describe('environments', () => {
  const inCi = workflow({ more: 'environment: CI' });

  test('with required reviewers it is a gate; escape: without them, one that is not there, and one that GitHub does not show', async () => {
    await put(gitHub, { [FILE]: inCi });
    expect(await looked()).toMatchObject({ said: ['test.yml e2e: none'], hidden: ['CI'] });
    gitHub.environments.set('ci', []);
    expect(await looked()).toMatchObject({ said: ['test.yml e2e: none'], hidden: [] });
    gitHub.environments.set('ci', ['bob']);
    expect(await looked()).toMatchObject({ said: [], hidden: [] });
    gitHub.ci.refuse.actions = 403;
    expect(await looked()).toMatchObject({ said: ['test.yml e2e: none'], hidden: ['CI'] });
  });

  test('its reviewers are asked again at each look, although no file changed', async () => {
    await put(gitHub, { [FILE]: inCi });
    gitHub.environments.set('ci', ['bob']);
    const first = await looked();
    expect(first.said).toEqual([]);
    gitHub.environments.set('ci', []);
    expect((await looked(first)).said).toEqual(['test.yml e2e: none']);
  });

  test('that of a job that another needs, and a name with special characters', async () => {
    await put(gitHub, { [FILE]: 'on: push\npermissions: {}\njobs:\n  ask:\n    environment: a/b c\n    runs-on: ubuntu-latest\n    steps: []\n  e2e:\n    needs: ask\n    runs-on: ubuntu-latest\n    steps:\n      - run: "${{ secrets.KEY }}"\n' });
    expect((await looked()).said).toEqual(['test.yml e2e: none']);
    gitHub.environments.set('a/b c', ['bob']);
    expect((await looked()).said).toEqual([]);
  });

  test('is not asked for when nothing needs a gate', async () => {
    await put(gitHub, { [FILE]: workflow({ more: 'environment: ci', on: '{ push: { branches: [main] } }' }) });
    await looked();
    expect(calls().some(call => call.includes('environments'))).toBe(false);
  });
});

test('the files of other CI systems, in the root and in their folders', async () => {
  await put(gitHub, { '.circleci/config.yml': 'x', Jenkinsfile: 'x', '.gitlab/ci/x.yml': 'x', 'docs/.travis.yml': 'x', '.drone.yml/x': 'x', 'buildkite/pipeline.yml': 'x', 'buildkite/README.md': 'x', '.woodpecker.yaml': 'x' });
  const found = await looked();
  expect(found.others).toEqual(['.circleci/config.yml', 'Jenkinsfile', 'buildkite/pipeline.yml', '.woodpecker.yaml']);
  expect(found.said).toEqual([]);
  expect((await looked(found)).others).toEqual(found.others);
});
