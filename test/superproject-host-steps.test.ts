// The commits and pushes of a ticket with several repos, and what its agents are given: docs/superprojects.md.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Git } from '../src/git.ts';
import { closeSpec, commitWork, openPullRequest, pushWork, updateWork } from '../src/host-steps/host-steps.ts';
import { writeRepos } from '../src/work/input.ts';
import { findThread } from '../src/state/threads.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { put, workflow } from './ci-at.ts';
import { AUTHOR } from './git-repos.ts';
import { API, APP, BRANCH, ensure, PATHS, PLACES, PLATFORM, REPOS, SECRETS, superprojectFactory, TICKET, work } from './superproject-at.ts';
import { type AtGitHub, stopSuperproject, superprojectAtGitHub } from './superproject-at-github.ts';

setDefaultTimeout(60_000);
afterEach(stopSuperproject);

/** The latest commit of `main` that the clone fetched: it keeps branches by a hash of their name. */
const BASE = `refs/remotes/origin/${new Bun.CryptoHasher('sha256').update('main').digest('hex')}`;
const commitIt = (at: AtGitHub, message = 'feat: export orders') => commitWork(at.options, TICKET, { author: AUTHOR, message });
const pushIt = (at: AtGitHub) => pushWork(at.options, TICKET);
const heads = async (at: Pick<AtGitHub, 'git'>) => await Promise.all(PATHS.map(async path => (await at.git(path).text(['rev-parse', 'HEAD'])).trim()));
/** How many commits each branch has over the base branch. */
const own = async (at: Pick<AtGitHub, 'git'>) => await Promise.all(PATHS.map(async path => Number((await at.git(path).text(['rev-list', '--count', `${BASE}..HEAD`])).trim())));
const onGitHub = async (at: AtGitHub) => await Promise.all(REPOS.map(async repo => (await at.onGitHub(repo)) !== ''));

describe('one commit per changed repo', () => {
  test('with one author and message, and none where nothing changed', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n' });
    const made = await commitIt(at);
    expect(made).toMatchObject({ result: 'committed', commits: [{ repo: PLATFORM, path: '' }, { repo: API, path: 'libs/api' }] });
    expect(await own(at)).toEqual([1, 1, 0]);
    for (const path of ['', 'libs/api']) expect(await at.git(path).text(['log', '-1', '--format=%an %s'])).toBe('Ana feat: export orders\n');
    expect(await commitIt(at)).toEqual({ result: 'nothing' });
  });

  test('when one is refused, none is made, and the file is named from the superproject', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n', 'services/app/.github/workflows/test.yml': 'on: push\n' });
    await expect(commitIt(at)).rejects.toThrow('services/app/.github/workflows/test.yml');
    expect(await own(at)).toEqual([0, 0, 0]);
    // Every change is still there to be put right.
    for (const path of PATHS) expect(await at.git(path).text(['status', '--porcelain'])).not.toBe('');
  });

  test('escape: a file of another CI system in a submodule', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'libs/api/.circleci/config.yml': 'x\n' });
    await expect(commitIt(at)).rejects.toThrow('libs/api/.circleci/config.yml');
    expect(await own(at)).toEqual([0, 0, 0]);
    // Control: the names count from the root of each repo.
    at.write({ 'docs/libs/.circleci/config.yml': 'x\n' });
    rmSync(join(at.folder(), 'libs/api/.circleci'), { recursive: true });
    expect(await commitIt(at)).toMatchObject({ result: 'committed' });
  });

  for (const count of [1, 2]) {
    test(`killed after commit ${count} of 3, the next call makes the rest, and each change is in one commit`, async () => {
      const at = await superprojectFactory();
      await ensure(at);
      at.write({ 'docs/orders.md': 'mine\n', 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'mine\n' });
      expect((await at.drive('commit', 'branch moved', { count })).code).not.toBe(0);
      expect((await own(at)).filter(commits => commits === 1).length).toBe(count);
      await work(at);
      expect(await own(at)).toEqual([1, 1, 1]);
      for (const path of PATHS) expect(await at.git(path).text(['status', '--porcelain'])).toBe('');
    });
  }
});

describe('a spec commit is for the superproject alone', () => {
  const SPEC = { 'openspec/changes/export-orders/proposal.md': '## Why\n' };
  const spec = (at: AtGitHub) => commitWork(at.options, TICKET, { author: AUTHOR, message: 'docs: propose the export', spec: true });

  test('escape: a change in a submodule, also under its own openspec/; control: without it the spec is committed', async () => {
    const at = await superprojectAtGitHub();
    at.write({ ...SPEC, 'libs/api/openspec/notes.md': 'mine\n' });
    await expect(spec(at)).rejects.toThrow('\n  libs/api/openspec/notes.md');
    expect(await own(at)).toEqual([0, 0, 0]);
    expect(await at.git('libs/api').text(['status', '--porcelain'])).toBe('?? openspec/\n');
    rmSync(join(at.folder(), 'libs/api/openspec'), { recursive: true });
    expect(await spec(at)).toMatchObject({ result: 'committed', commits: [{ repo: PLATFORM, path: '' }] });
    expect(await own(at)).toEqual([1, 0, 0]);
  });
});

describe("the submodules' pointers are left alone", () => {
  const pointer = async (at: AtGitHub, ref: string) => (await at.git().text(['ls-tree', ref, 'libs/api'])).split(/\s/)[2];

  test('a change in a submodule changes no pointer', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n' });
    await commitIt(at);
    expect(await pointer(at, 'HEAD')).toBe(await pointer(at, BASE));
  });

  test('escape: a pointer that git in the folder would add', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n' });
    await commitIt(at);
    at.write({ 'docs/more.md': 'mine\n' });
    // Control: git that was told nothing sees the new commit of the submodule, and takes it along.
    const plain = join(at.layout.tmp, 'plain-index');
    const git = at.git();
    const free = async (args: string[]) => await git.text(args, { index: plain });
    await free(['read-tree', 'HEAD']);
    await free(['add', 'libs/api']);
    const taken = (await free(['write-tree'])).trim();
    expect((await git.text(['ls-tree', taken, 'libs/api'])).split(/\s/)[2]).not.toBe(await pointer(at, 'HEAD'));
    // The factory's commit takes the file beside it, and not the pointer.
    await commitIt(at);
    expect(await pointer(at, 'HEAD')).toBe(await pointer(at, BASE));
    expect(await at.git().text(['diff-tree', '-r', '--no-commit-id', '--name-only', 'HEAD'])).toBe('docs/more.md\n');
  });

  test('.gitmodules is refused, and a merge of the base branch brings its pointer along', async () => {
    const at = await superprojectAtGitHub();
    at.write({ '.gitmodules': '[submodule "libs/api"]\n\tpath = libs/api\n\turl = ../secrets.git\n' });
    await expect(commitIt(at)).rejects.toThrow('.gitmodules');
    await at.git().text(['checkout', '--', '.gitmodules']);
    const before = await pointer(at, 'HEAD');
    // The colleague's commit moves the pointer to the latest commit of the submodule.
    const theirs = new Git(join(at.upstreams[PLATFORM]!.dir, '.git'), { worktree: at.upstreams[PLATFORM]!.dir });
    const latest = (await at.git('libs/api').text(['rev-parse', 'HEAD'])).trim();
    await theirs.text(['update-index', '--cacheinfo', `160000,${latest},libs/api`]);
    await theirs.text(['commit', '--quiet', '-m', 'move the pointer'], { author: AUTHOR });
    await new Git(join(at.upstreams[PLATFORM]!.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', at.platform.dir, 'HEAD:refs/heads/main']);
    at.write({ 'docs/orders.md': 'mine\n' });
    await commitIt(at);
    expect((await updateWork(at.options, TICKET, { author: AUTHOR })).result).toBe('updated');
    expect(before).not.toBe(latest);
    expect(await pointer(at, 'HEAD')).toBe(latest);
  });
});

describe('each changed repo is pushed', () => {
  test('only those with a change', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n' });
    await commitIt(at);
    expect(await pushIt(at)).toMatchObject({ result: 'pushed', repos: [{ repo: API, path: 'libs/api', branch: BRANCH, result: 'pushed' }] });
    expect(await onGitHub(at)).toEqual([false, true, false]);
    expect(await pushIt(at)).toMatchObject({ result: 'current' });
  });

  test('moved in one: nothing is pushed to any, and the step names that repo', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'mine\n' });
    await commitIt(at);
    await new Git(join(at.upstreams[API]!.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', at.app.dir, `HEAD:refs/heads/${BRANCH}`]);
    const { code, stderr } = await at.hostStep(['push']);
    expect(code).toBe(1);
    expect(stderr).toContain(`in ${APP}. Nothing was pushed`);
    expect(await at.onGitHub(API)).toBe('');
  });

  test('escape: a secret in one repo keeps the others from being pushed', async () => {
    const at = await superprojectAtGitHub({ secrets: { NPM_TOKEN: 'npm_0123456789abcdef0123' } });
    at.write({ 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'const token = "npm_0123456789abcdef0123";\n' });
    // The commit is refused already. One that got past it is still not pushed.
    await expect(commitIt(at)).rejects.toThrow('NPM_TOKEN');
    expect(await own(at)).toEqual([0, 0, 0]);
    await commitWithout(at);
    await expect(pushIt(at)).rejects.toThrow('NPM_TOKEN');
    expect(await onGitHub(at)).toEqual([false, false, false]);
  });

  test('control: without the secret both are pushed', async () => {
    const at = await superprojectAtGitHub({ secrets: { NPM_TOKEN: 'npm_0123456789abcdef0123' } });
    at.write({ 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'const token = readToken();\n' });
    await commitIt(at);
    await pushIt(at);
    expect(await onGitHub(at)).toEqual([false, true, true]);
  });

  test("escape: a finding in one repo's CI keeps the others from being pushed; control: once its project accepted it, both are", async () => {
    const at = await superprojectAtGitHub();
    await put(at.app, { '.github/workflows/test.yml': workflow({ on: 'pull_request' }) });
    at.write({ 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'mine\n' });
    await commitIt(at);
    // The project of a submodule is that of the superproject, so that is the one to name.
    await expect(pushIt(at)).rejects.toThrow(`Nothing was pushed to ${APP}: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the job e2e gets secrets. Add a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project ${PLATFORM}`);
    expect(await onGitHub(at)).toEqual([false, false, false]);
    at.config([API, APP], '    ci_secrets: accepted\n');
    expect(await pushIt(at)).toMatchObject({ result: 'pushed' });
    expect(await onGitHub(at)).toEqual([false, true, true]);
  });

  test('killed between two, the next call pushes the other', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'services/app/app.ts': 'mine\n' });
    await commitIt(at);
    const step = at.startStep(['push']);
    // The program is gone when it comes to send the second.
    at.app.intercept = request => {
      if (!request.url.includes('git-receive-pack')) return undefined;
      step.kill('SIGKILL');
      return new Response('', { status: 500 });
    };
    expect(await step.exited).not.toBe(0);
    expect(await onGitHub(at)).toEqual([false, true, false]);
    at.app.intercept = undefined;
    expect(await pushIt(at)).toMatchObject({ result: 'pushed', repos: [{ repo: API, result: 'current' }, { repo: APP, result: 'pushed' }] });
    expect(await onGitHub(at)).toEqual([false, true, true]);
  });

  test('what the ticket takes back is taken back on GitHub too', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n' });
    await commitIt(at);
    await pushIt(at);
    at.write({ 'libs/api/orders.ts': 'one\ntwo\nthree\n' });
    await commitIt(at, 'revert: export orders');
    expect(await pushIt(at)).toMatchObject({ result: 'pushed', repos: [{ repo: API }] });
    expect(await at.onGitHub(API)).toBe((await heads(at))[1]!);
  });
});

/** A commit that no check of the factory saw, as an earlier version could have made. */
async function commitWithout(at: AtGitHub): Promise<void> {
  await commitWorktree({ layout: at.layout, store: at.store, remote: at.options.remote, tokens: at.options.tokens }, TICKET, { author: AUTHOR, message: Outgoing.message('work'), secrets: [] });
}

describe('submodules that are only read', () => {
  test('one without a token is built with, and the rest is committed and pushed', async () => {
    const at = await superprojectAtGitHub({ open: [API], noToken: [API], readOnly: [API] });
    expect(readFileSync(at.folder('libs/api/src/api.ts'), 'utf8')).toBe('latest\n');
    at.write({ 'services/app/app.ts': 'mine\n' });
    await commitIt(at);
    expect(await pushIt(at)).toMatchObject({ result: 'pushed', repos: [{ repo: APP }] });
    expect(await onGitHub(at)).toEqual([false, false, true]);
  });

  test('escape: private work in a public repo', async () => {
    const at = await superprojectAtGitHub({ open: [API], readOnly: [API] });
    at.write({ 'libs/api/orders.ts': 'private\n', 'services/app/app.ts': 'mine\n' });
    await expect(commitIt(at)).rejects.toThrow(/libs\/api\/orders\.ts/);
    expect(await own(at)).toEqual([0, 0, 0]);
    await pushIt(at);
    expect(await onGitHub(at)).toEqual([false, false, false]);
    // Control: the same change where the submodule is private goes through.
    await stopSuperproject();
    const other = await superprojectAtGitHub();
    other.write({ 'libs/api/orders.ts': 'private\n', 'services/app/app.ts': 'mine\n' });
    await commitIt(other);
    await pushIt(other);
    expect(await onGitHub(other)).toEqual([false, true, true]);
  });

  test('one that became public during the run gets nothing', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'private\n' });
    await commitIt(at);
    at.api.isPublic = true;
    await expect(pushIt(at)).rejects.toThrow(`${API} is public now`);
    expect(await onGitHub(at)).toEqual([false, false, false]);
  });
});

describe('the review sees one change', () => {
  const change = (at: AtGitHub) => readFileSync(join(at.folder(), '.wozka/in/change.diff'), 'utf8');

  test('change.diff names every file from the superproject', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n' });
    await commitIt(at);
    expect(await updateWork(at.options, TICKET, { author: AUTHOR })).toEqual({ result: 'current' });
    expect(change(at).split('\n').filter(line => line.startsWith('diff '))).toEqual([
      'diff --git a/docs/orders.md b/docs/orders.md',
      'diff --git a/libs/api/orders.ts b/libs/api/orders.ts',
    ]);
    expect(change(at)).toContain('+++ b/libs/api/orders.ts');
    expect(existsSync(join(at.folder(), '.wozka/in/conflict.json'))).toBe(false);
  });

  test('a conflict in one repo, a merge in another: conflict, and conflict.json names the file with its folder', async () => {
    const at = await superprojectAtGitHub();
    at.write({ 'libs/api/orders.ts': 'one\nmine\nthree\n', 'docs/orders.md': 'mine\n' });
    await commitIt(at);
    await at.change(API, { 'orders.ts': 'one\ntheirs\nthree\n' });
    await at.change(PLATFORM, { 'README.md': 'theirs\n' });
    const { stdout } = await at.hostStep(['update']);
    expect(JSON.parse(stdout)).toEqual({ result: 'conflict', files: ['libs/api/orders.ts'] });
    expect(JSON.parse(readFileSync(join(at.folder(), '.wozka/in/conflict.json'), 'utf8'))).toEqual({ files: ['libs/api/orders.ts'] });
    expect(readFileSync(join(at.folder(), 'README.md'), 'utf8')).toBe('theirs\n');
  });

  test('a merge in one repo: updated', async () => {
    const at = await superprojectAtGitHub();
    await at.change(APP, { 'app.ts': 'theirs\n' });
    expect(await updateWork(at.options, TICKET, { author: AUTHOR })).toEqual({ result: 'updated' });
    expect(readFileSync(at.folder('services/app/app.ts'), 'utf8')).toBe('theirs\n');
  });
});

describe('the agent is told which repos there are', () => {
  test('repos.json names each repo with its folder, and which may not change', async () => {
    const at = await superprojectAtGitHub({ open: [API], readOnly: [API] });
    await writeRepos(at.options, TICKET, at.folder());
    expect(JSON.parse(readFileSync(join(at.folder(), '.wozka/in/repos.json'), 'utf8'))).toEqual({
      repos: [{ repo: PLATFORM, folder: '.', mayChange: true }, { repo: API, folder: 'libs/api', mayChange: false }, { repo: APP, folder: 'services/app', mayChange: true }],
      empty: [PLACES[SECRETS]],
    });
  });
});

/** Ticket 12 in `build`, with these files committed and pushed. */
async function pushed(files: Record<string, string>, how: Parameters<typeof superprojectAtGitHub>[0] = {}) {
  const at = await superprojectAtGitHub(how);
  moveTicket(at.store, TICKET, 'triage', 'spec');
  moveTicket(at.store, TICKET, 'spec', 'build');
  at.write(files);
  await commitIt(at);
  await pushIt(at);
  return at;
}
const openIt = (at: AtGitHub, text = 'Export orders\n\nIt *works*.\n') => openPullRequest(at.options, TICKET, { text: at.text('pull-request.md', text) });
const stage = (at: AtGitHub) => findTicket(at.store, TICKET)?.stage;
const TWO = { 'libs/api/orders.ts': 'mine\n', 'docs/orders.md': 'mine\n' };
const MARK = 'This pull request was opened by the Willy Wozka software factory.';
const POINTERS = 'This pull request does not change which commits of the submodules this repo points to. Move them once the pull requests in the submodules are merged.';

describe('one pull request per changed repo', () => {
  test('two, the submodule first, with one title and text, each recorded, and the last links the first', async () => {
    const at = await pushed(TWO);
    expect(await openIt(at)).toMatchObject({ pulls: [{ repo: API, number: 101, created: true }, { repo: PLATFORM, number: 101, created: true }] });
    expect(at.api.pulls).toMatchObject([{ title: 'Export orders', head: BRANCH, base: 'main', draft: false, body: `It *works*.\n\n---\n\n${MARK}\n\nPart of acme/platform#12` }]);
    expect(at.platform.pulls).toMatchObject([{ title: 'Export orders', body: `It *works*.\n\n---\n\n${MARK}\n\nPart of acme/platform#12\n\nTogether with acme/platform-api#101\n\n${POINTERS}` }]);
    expect(at.app.pulls).toEqual([]);
    for (const tracker of [API, PLATFORM]) expect(findThread(at.store, { tracker, key: '101' })).toMatchObject({ kind: 'pull-request', open: true, ticket: { ...TICKET } });
    expect(stage(at)).toBe('review');
    expect(existsSync(join(at.folder(), '.wozka/out/pull-request.md'))).toBe(false);
    // Repeated: both are found.
    expect(await openIt(at, 'Another')).toMatchObject({ pulls: [{ repo: API, created: false }, { repo: PLATFORM, created: false }] });
    expect([at.api.pulls.length, at.platform.pulls.length]).toEqual([1, 1]);
  });

  test('only a submodule changed: one there, and none in the superproject', async () => {
    const at = await pushed({ 'libs/api/orders.ts': 'mine\n' });
    expect(await openIt(at)).toMatchObject({ number: 101, pulls: [{ repo: API }] });
    expect(at.platform.pulls).toEqual([]);
    expect(stage(at)).toBe('review');
  });

  test('no change anywhere: it fails', async () => {
    const at = await superprojectAtGitHub();
    await expect(openIt(at)).rejects.toThrow('has no change in any of its repos');
  });

  test('the second is refused: the first is recorded and the ticket stays in build; the next call finds it and opens the second', async () => {
    const at = await pushed(TWO);
    at.platform.intercept = request => (request.method === 'POST' && request.url.endsWith('/pulls') ? Response.json({ message: 'no' }, { status: 422 }) : undefined);
    await expect(openIt(at)).rejects.toThrow('422');
    expect(findThread(at.store, { tracker: API, key: '101' })).toMatchObject({ ticket: { ...TICKET } });
    expect(stage(at)).toBe('build');
    // The text is still there for the next call.
    at.platform.intercept = undefined;
    expect(await openPullRequest(at.options, TICKET, { text: '.wozka/out/pull-request.md' })).toMatchObject({ pulls: [{ repo: API, created: false }, { repo: PLATFORM, created: true }] });
    expect([at.api.pulls.length, at.platform.pulls.length]).toEqual([1, 1]);
    expect(stage(at)).toBe('review');
  });

  test('killed after the first: the next call finds it and opens the second', async () => {
    const at = await pushed(TWO);
    at.text('pull-request.md', 'Export orders\n\nIt works.');
    const step = at.startStep(['pull-request', '--text', '.wozka/out/pull-request.md']);
    at.platform.intercept = request => {
      if (request.method !== 'POST' || !request.url.endsWith('/pulls')) return undefined;
      step.kill('SIGKILL');
      return new Response('{}', { status: 500 });
    };
    expect(await step.exited).not.toBe(0);
    expect([at.api.pulls.length, at.platform.pulls.length]).toEqual([1, 0]);
    expect(stage(at)).toBe('build');
    at.platform.intercept = undefined;
    const { code, stdout } = await at.hostStep(['pull-request', '--text', '.wozka/out/pull-request.md']);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ pulls: [{ repo: API, created: false }, { repo: PLATFORM, created: true }] });
    expect([at.api.pulls.length, at.platform.pulls.length]).toEqual([1, 1]);
    expect(stage(at)).toBe('review');
  });

  test('escape: a secret in the text opens none, in no repo; control: without it both are opened', async () => {
    const at = await pushed(TWO, { secrets: { TEST_DB: 'made-up-value' } });
    await expect(openIt(at, 'One\n\nmade-up-value')).rejects.toThrow('the secret TEST_DB');
    expect([...at.api.pulls, ...at.platform.pulls]).toEqual([]);
    await openIt(at, 'One\n\nvalue');
    expect([at.api.pulls.length, at.platform.pulls.length]).toEqual([1, 1]);
  });

  test('the agent can neither leave out the links nor close the ticket', async () => {
    const at = await pushed(TWO);
    await openIt(at, `One\n\nCloses acme/platform#12, fixes #12\n\n<!--\n\n\`\`\`\n`);
    for (const { body } of [...at.api.pulls, ...at.platform.pulls]) {
      expect(body).toContain(`\n\n---\n\n${MARK}\n\nPart of acme/platform#12`);
      expect(body).not.toMatch(/(?:closes|fixes) (?:acme\/platform)?#12/i);
    }
  });
});

describe('a story', () => {
  test('its spec is in the superproject, each code pull request links it, and the comment that closes it links each of them', async () => {
    const at = await superprojectAtGitHub();
    moveTicket(at.store, TICKET, 'triage', 'spec');
    at.write({ 'openspec/changes/export-orders/proposal.md': '## Why\n' });
    await commitIt(at);
    await pushWork(at.options, TICKET, { spec: true });
    await openPullRequest(at.options, TICKET, { text: at.text('s.md', 'Export orders'), spec: true, then: 'story-build' });
    expect(at.platform.pulls).toMatchObject([{ number: 101, draft: true }]);
    for (const repo of [at.api, at.app]) expect((await repo.git.text(['for-each-ref', '--format=%(refname)'])).trim()).toBe('refs/heads/main');
    moveTicket(at.store, TICKET, 'spec-approval', 'build');
    at.write(TWO);
    await commitIt(at);
    await pushIt(at);
    await openIt(at);
    expect(at.api.pulls[0]!.body).toContain('\n\nSpec: acme/platform#101');
    expect(at.platform.pulls[1]!.body).toContain('\n\nTogether with acme/platform-api#101\n\nSpec: acme/platform#101\n\n');
    expect(await closeSpec(at.options, TICKET)).toEqual({ result: 'closed' });
    const [comment] = at.platform.comments.filter(({ number }) => number === 101);
    for (const link of [`https://${API}/pull/101`, `https://${PLATFORM}/pull/102`]) expect(comment!.body).toContain(link);
    expect(at.platform.pulls[0]).toMatchObject({ state: 'closed', merged: false });
  });
});
