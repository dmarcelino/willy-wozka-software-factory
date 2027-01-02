import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { decidesCi, GITHUB_ACTIONS, OTHER_CI } from '../src/ci/files.ts';
import type { Kind } from '../src/ci/judge.ts';
import { exec } from '../src/exec.ts';
import { carelessGit, findGitLfs, Git, initRepo } from '../src/git.ts';
import { GitHubError } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import type { KnownSecrets } from '../src/outgoing/secrets.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { linkIssue } from '../src/state/jira.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { findWorktree } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { commitWorktree, type CommitStep } from '../src/worktree/commit.ts';
import { pushWorktree } from '../src/worktree/push.ts';
import { SPEC_FOLDER } from '../src/spec/developer.ts';
import { findSpec, recordDeveloperSpecIn, recordSpecTakenIn } from '../src/spec/records.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { ensureWorktree, updateWorktree, type Wanted } from '../src/worktree/worktrees.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { AUTHOR, commitRaw, newUpstream } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { describeLfs } from './lfs-server.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const TICKET = { tracker: REPO, key: '12' };
const BRANCH = 'wozka/12-cart';
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});
const secret = (value: string, name = 'TEST_DB'): KnownSecrets => [{ name, value: Buffer.from(value) }];
const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

/** A ticket with its worktree, and the stand-in for GitHub with the repo. `raw` goes in without any filter. */
async function factory(files: Record<string, string> = {}, { raw = {}, gitLfs, wanted = {} }: { raw?: Record<string, string>; gitLfs?: string; wanted?: Partial<Wanted> } = {}) {
  const gitHub: StandInGitHub = await standInGitHub();
  stops.push(gitHub.stop);
  const upstream = await newUpstream({ 'README.md': 'example\n', 'src/cart.ts': 'one\n', 'src/old.ts': 'old\n', ...files });
  if (Object.keys(raw).length > 0) await commitRaw(upstream.dir, raw);
  const own = new Git(join(upstream.dir, '.git'), { worktree: upstream.dir, protocol: 'file' });
  const publish = (branch = 'main', from = 'HEAD') => own.text(['push', '--quiet', gitHub.dir, `${from}:refs/heads/${branch}`]);
  await publish();
  for (const name of [wanted.branch, wanted.base]) if (name !== undefined) await publish(name);
  const layout = layoutOf(tempDir());
  mkdirSync(layout.tmp);
  const store = openStore(layout);
  recordTicket(store, TICKET);
  /** What the check of CI at a push asks for: what the project accepts, and the answer for each environment. */
  const ci: { accepted: Set<Kind>; environments: Record<string, 'waits' | 'open' | Error> } = { accepted: new Set(), environments: {} };
  const environmentWaits = async (name: string) => {
    const answer = ci.environments[name] ?? 'hidden';
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const ciOf = (repo: string) => ({ accepted: ci.accepted, project: repo, environmentWaits });
  const options = { layout, store, ciOf, gitLfs, tokens: async () => TOKEN, remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' as const }) };
  const { folder, branch } = await ensureWorktree(options, TICKET, { repo: REPO, title: 'Cart', ...wanted });
  const clone = <T>(work: (clone: Clone) => Promise<T>) => Clone.use(layout, REPO, options, work);
  const git = (...args: string[]) => clone(clone => clone.worktree(folder).text(args));
  return {
    gitHub, ci, upstream, own, publish, options, folder, branch, git, layout, clone,
    write(files: Record<string, string | null>) {
      for (const [name, content] of Object.entries(files)) {
        mkdirSync(dirname(join(folder, name)), { recursive: true });
        if (content === null) rmSync(join(folder, name), { recursive: true });
        else writeFileSync(join(folder, name), content);
      }
    },
    commit: (message = 'Work', secrets: KnownSecrets = [], onStep?: (step: CommitStep) => void) => commitWorktree({ ...options, onStep }, TICKET, { author: AUTHOR, message: Outgoing.message(message), secrets }),
    /** As the step `commit --spec` asks for it. */
    commitSpec: (message = 'Propose') => commitWorktree(options, TICKET, { author: AUTHOR, message: Outgoing.message(message), secrets: [], only: SPEC_FOLDER }),
    push: (secrets: KnownSecrets = []) => pushWorktree(options, TICKET, secrets),
    head: async () => (await git('rev-parse', 'HEAD')).trim(),
    /** What the last commit changed, like `M src/cart.ts`. */
    changed: async () => (await git('-c', 'core.quotePath=false', 'show', '--format=', '--name-status', '--no-renames', 'HEAD')).trim().split('\n').map(line => line.replace('\t', ' ')),
    status: () => git('status', '--porcelain'),
    /** The branches and tags on GitHub, besides `main`. */
    onGitHub: async () => (await gitHub.git.text(['for-each-ref', '--format=%(refname) %(objectname)'])).trim().split('\n').filter(line => !line.startsWith('refs/heads/main ')),
  };
}

describe('a commit', () => {
  test('holds what is new, changed and deleted, and nothing is left to commit', async () => {
    const at = await factory();
    const before = await at.head();
    at.write({ 'src/new.ts': 'new\n', 'src/cart.ts': 'two\n', 'src/old.ts': null, 'a/b/c.txt': 'deep\n' });
    const result = await at.commit('Add a cart\n\nFor `12`.');
    expect(result).toEqual({ result: 'committed', commit: await at.head() });
    expect((await at.changed()).sort()).toEqual(['A a/b/c.txt', 'A src/new.ts', 'D src/old.ts', 'M src/cart.ts']);
    expect(await at.status()).toBe('');
    expect(await at.git('log', '-1', '--format=%an <%ae> %cn|%P|%B')).toBe(`Ana <ana@acme.example> Ana|${before}|Add a cart\n\nFor \`12\`.\n\n`);
    expect(await at.commit()).toEqual({ result: 'nothing' });
  });

  test('without changes, or with the author or the message missing, nothing is committed', async () => {
    const at = await factory();
    const before = await at.head();
    expect(await at.commit()).toEqual({ result: 'nothing' });
    at.write({ 'a.txt': 'a' });
    expect(await messageOf(at.commit(' \n'))).toContain('message of the commit is empty');
    for (const author of [{ name: '', email: 'ana@acme.example' }, { name: 'Ana', email: ' ' }]) {
      expect(await messageOf(commitWorktree(at.options, TICKET, { author, message: Outgoing.message('x'), secrets: [] }))).toContain('needs a name and an email address');
    }
    expect(await at.head()).toBe(before);
  });

  test('a file that only looks changed is not in it', async () => {
    const at = await factory({}, { raw: { '.gitattributes': '*.txt text\n', 'windows.txt': 'a\r\nb\r\n' } });
    // Git shows it as changed as soon as it has to look.
    at.write({ 'windows.txt': 'a\r\nb\r\n', 'new.ts': 'x' });
    expect(await at.status()).toContain('windows.txt');
    await at.commit();
    expect(await at.changed()).toEqual(['A new.ts']);
  });

  test('odd names, and a tracked file that the repo ignores', async () => {
    const at = await factory({ 'was-file': 'x', 'was-folder/a': 'a', 'was-folder/b': 'b', 'dist/kept.js': 'one', '.gitignore': 'dist/\n' });
    at.write({ '--weird': '1', ':(top)odd*': '2', 'über/é.txt': '3', 'a b\n"c".txt': '4', 'was-file': null, 'was-folder': null, 'dist/kept.js': 'two', 'dist/new.js': 'ignored' });
    at.write({ 'was-file/inner': '5', 'was-folder': '6' });
    await exec('/bin/chmod', ['755', join(at.folder, 'README.md')], { cwd: '/', env: {}, timeoutMs: 5_000 });
    await at.commit();
    const names = (await at.git('show', '--format=', '--name-status', '--no-renames', '-z', 'HEAD')).split('\0');
    const changed = Object.fromEntries(names.slice(0, -1).flatMap((part, i) => (i % 2 === 0 ? [[names[i + 1]!, part]] : [])));
    expect(changed).toEqual({ '--weird': 'A', ':(top)odd*': 'A', 'über/é.txt': 'A', 'a b\n"c".txt': 'A', 'was-file': 'D', 'was-file/inner': 'A', 'was-folder': 'A', 'was-folder/a': 'D', 'was-folder/b': 'D', 'dist/kept.js': 'M', 'README.md': 'M' });
    expect(await at.status()).toBe('');
  });

  test('a file whose name has an accent in the other form is not in it, and does not stop an update', async () => {
    // Raw, because git on a Mac would change the name on its way in.
    const at = await factory({}, { raw: { 'cafe\u0301.txt': 'x' } });
    expect(await at.git('ls-files', '-z')).toContain('cafe\u0301.txt');
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'current' });
    at.write({ 'a.txt': 'a' });
    await at.commit();
    expect(await at.changed()).toEqual(['A a.txt']);
    at.write({ 'cafe\u0301.txt': 'y', 'the\u0301.txt': 'new' });
    await at.commit();
    expect((await at.changed()).sort()).toEqual(['A the\u0301.txt', 'M cafe\u0301.txt']);
  });

  test('a name of which only the spelling changed has its new one', async () => {
    const at = await factory({ 'lib/a/one.ts': '1', 'lib/a/two.ts': '2', 'lib/b.ts': 'b' });
    renameSync(join(at.folder, 'src/cart.ts'), join(at.folder, 'src/Cart.ts'));
    expect(await at.commit()).toMatchObject({ result: 'committed' });
    expect((await at.changed()).sort()).toEqual(['A src/Cart.ts', 'D src/cart.ts']);
    expect(await at.commit()).toEqual({ result: 'nothing' });
    renameSync(join(at.folder, 'lib/a'), join(at.folder, 'lib/A'));
    at.write({ 'lib/A/two.ts': 'changed', 'lib/A/three.ts': '3', 'src/Cart.ts': 'two' });
    await at.commit();
    expect((await at.changed()).sort()).toEqual(['A lib/A/one.ts', 'A lib/A/three.ts', 'A lib/A/two.ts', 'D lib/a/one.ts', 'D lib/a/two.ts', 'M src/Cart.ts']);
    expect(await at.status()).toBe('');
  });

  test('more names than fit into arguments', async () => {
    const at = await factory();
    const long = 'x'.repeat(200);
    at.write(Object.fromEntries(Array.from({ length: 6_000 }, (_, i) => [`many/${long}-${i}`, ''])));
    await at.commit();
    expect(await at.changed()).toHaveLength(6_000);
  });

  test('a folder that became a link: the link, and nothing of where it leads', async () => {
    const at = await factory();
    const mine = tempDir();
    writeFileSync(join(mine, 'cart.ts'), 'private');
    at.write({ src: null });
    symlinkSync(mine, join(at.folder, 'src'));
    await at.commit();
    expect((await at.changed()).sort()).toEqual(['A src', 'D src/cart.ts', 'D src/old.ts']);
    expect(await at.git('cat-file', '-p', 'HEAD:src')).toBe(mine);
    expect(await at.git('ls-tree', 'HEAD', 'src')).toStartWith('120000 ');
  });

  test.each<CommitStep>(['files staged', 'commit made', 'index replaced', 'branch moved'])('killed at "%s" and repeated, the changes are there once', async step => {
    const upstream = await newUpstream();
    const layout = layoutOf(tempDir());
    mkdirSync(layout.tmp);
    const store = openStore(layout);
    recordTicket(store, TICKET);
    const options = { layout, store, remote: () => ({ url: upstream.url, lfsUrl: 'http://127.0.0.1:9/lfs', protocol: 'file' as const }) };
    const { folder } = await ensureWorktree(options, TICKET, { repo: REPO, title: 'Cart' });
    writeFileSync(join(folder, 'new.ts'), 'new\n');
    const drive = (killAt: string) => exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'worktree-driver.ts'), 'commit', killAt, JSON.stringify({ home: layout.home, url: upstream.url, lfsUrl: '', ticket: TICKET })], { cwd: '/', env: {}, timeoutMs: 30_000 });
    expect((await drive(step)).code).toBeNull();
    const again = await drive('-');
    expect({ ...again, stdout: JSON.parse(again.stdout).result }).toMatchObject({ code: 0, stdout: step === 'branch moved' ? 'nothing' : 'committed' });
    const git = await Clone.use(layout, REPO, options, async clone => clone.worktree(folder));
    expect((await git.text(['log', '--format=%s'])).trim().split('\n')).toHaveLength(2);
    expect(await git.text(['show', 'HEAD:new.ts'])).toBe('new\n');
    expect(await git.text(['status', '--porcelain'])).toBe('');
    expect(existsSync(join(git.dir, 'wozka-index'))).toBe(false);
  });

  test('what a crash left in the git data does not stop it', async () => {
    const at = await factory();
    const data = await at.clone(async clone => clone.worktree(at.folder).dir);
    for (const name of ['wozka-index', 'wozka-index.lock']) writeFileSync(join(data, name), 'half');
    at.write({ 'a.txt': 'a' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
  });

  test('files for the steps of the factory are never in it, whatever .gitignore says, and do not stop an update', async () => {
    const at = await factory();
    at.write({ '.wozka/out/pull-request.md': 'text', '.gitignore': '!.wozka/out\n!.wozka/out/**\n', '.wozka/notes.md': 'x' });
    await at.commit();
    expect((await at.changed()).sort()).toEqual(['A .gitignore', 'A .wozka/notes.md']);
    await commitRaw(at.upstream.dir, { 'later.txt': 'later' });
    await at.publish();
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
    expect(readFileSync(join(at.folder, '.wozka/out/pull-request.md'), 'utf8')).toBe('text');
    at.write({ 'open.txt': 'x' });
    expect(await messageOf(updateWorktree(at.options, TICKET, AUTHOR))).toContain('?? open.txt');
  });
});

describe('the commits of a ticket with an issue in Jira', () => {
  const lastLine = async (at: { git: (...args: string[]) => Promise<string> }) => (await at.git('log', '-1', '--format=%B')).trimEnd().split('\n').at(-1);

  test('a message ends with the key, whatever its text says; control: without a key it is as written', async () => {
    const at = await factory();
    for (const [n, text] of ['Fix the total', 'Fix the total\n\nTicket: PLAT-9', 'Fix the total\n\nTicket: PLAT-7\n\nMore.'].entries()) {
      at.write({ 'src/cart.ts': `${n}\n` });
      await commitWorktree(at.options, TICKET, { author: AUTHOR, message: Outgoing.message(text, 'PLAT-7'), secrets: [] });
      expect(await lastLine(at)).toBe('Ticket: PLAT-7');
    }
    at.write({ 'src/cart.ts': 'last\n' });
    await at.commit('Fix the total');
    expect(await lastLine(at)).toBe('Fix the total');
  });

  test("the factory's own merge of the base branch too; control: that of a ticket without an issue in Jira has git's message", async () => {
    const at = await factory();
    const moves = async (n: string) => {
      await commitRaw(at.upstream.dir, { [`${n}.ts`]: `${n}\n` });
      await at.publish();
      expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
      return await lastLine(at);
    };
    at.write({ 'src/cart.ts': 'two\n' });
    await at.commit();
    expect(await moves('one')).toBe(`Merge branch 'main' into ${BRANCH}`);
    linkIssue(at.options.store, TICKET, { site: 'acme.atlassian.net', issueId: '10007', key: 'PLAT-7' });
    expect(await moves('two')).toBe('Ticket: PLAT-7');
  });
});

describe('the factory\'s input in the worktree', () => {
  test('escape: what an agent writes in .wozka/in/ is never committed', async () => {
    const at = await factory();
    at.write({ '.wozka/in/ticket.json': '{"title":"changed by the agent"}', '.wozka/in/notes.md': 'notes', '.gitignore': '!.wozka/in\n!.wozka/in/**\n' });
    await at.commit();
    expect(await at.changed()).toEqual(['A .gitignore']);
    // Control: the same file in the root of the worktree is committed.
    at.write({ 'notes.md': 'notes' });
    await at.commit();
    expect(await at.changed()).toEqual(['A notes.md']);
  });
});

describe('a merge that waits', () => {
  /** Ticket 12 changed `src/cart.ts`, and the base branch on GitHub changed the same line and added `theirs.txt`. */
  async function waiting(theirs: Record<string, string> = { 'src/cart.ts': 'theirs\n', 'theirs.txt': 'theirs\n' }) {
    const at = await factory();
    at.write({ 'src/cart.ts': 'mine\n' });
    await at.commit('Mine');
    const mine = await at.head();
    await commitRaw(at.upstream.dir, theirs);
    await at.publish();
    const base = (await at.own.text(['rev-parse', 'HEAD'])).trim();
    expect(await updateWorktree(at.options, TICKET, AUTHOR, { leaveConflict: true })).toMatchObject({ result: 'conflict', files: ['src/cart.ts'], waiting: true });
    const parents = async () => (await at.git('rev-list', '--parents', '-n', '1', 'HEAD')).trim().split(' ').slice(1);
    return { at, mine, base, parents };
  }

  test('is committed with both parents once resolved, and pushed without force', async () => {
    const { at, mine, base, parents } = await waiting();
    at.write({ 'src/cart.ts': 'mine and theirs\n' });
    expect(await at.commit('Resolve')).toMatchObject({ result: 'committed' });
    expect(await parents()).toEqual([mine, base]);
    // Against the branch's last commit: what the merge brought, and the resolution.
    expect((await at.git('diff', '--name-status', 'HEAD^1', 'HEAD')).trim().split('\n').map(line => line.replace('\t', ' ')).sort()).toEqual(['A theirs.txt', 'M src/cart.ts']);
    expect(await at.status()).toBe('');
    expect(findWorktree(at.options.store, TICKET)?.state).toBe('ready');
    expect((await at.push()).result).toBe('pushed');
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'current' });
  });

  test('is a merge also when the resolved files are those of the branch', async () => {
    const { at, mine, base, parents } = await waiting({ 'src/cart.ts': 'theirs\n' });
    at.write({ 'src/cart.ts': 'mine\n' });
    expect(await at.commit('Keep mine')).toMatchObject({ result: 'committed' });
    expect(await parents()).toEqual([mine, base]);
  });

  test('a conflict marker left refuses the commit, names the file, and the merge still waits', async () => {
    const { at, mine } = await waiting();
    at.write({ 'src/cart.ts': 'mine\n>>>>>>> theirs\n' });
    expect(await messageOf(at.commit('Resolve'))).toContain('still hold conflict markers, so nothing was committed and the merge still waits:\n  src/cart.ts');
    expect(await at.head()).toBe(mine);
    expect(findWorktree(at.options.store, TICKET)?.state).toBe('merging');
    // A heading underlined with = is no marker.
    at.write({ 'src/cart.ts': 'Heading\n=======\n' });
    expect(await at.commit('Resolve')).toMatchObject({ result: 'committed' });
  });

  test("escape: an agent's word about the conflict changes nothing", async () => {
    const { at, mine, base, parents } = await waiting();
    // The markers are still there, and the agent says that nothing conflicts.
    at.write({ '.wozka/in/conflict.json': '{"files":[]}' });
    expect(await messageOf(at.commit('Resolve'))).toContain('src/cart.ts');
    rmSync(join(at.folder, '.wozka/in/conflict.json'));
    expect(await messageOf(at.commit('Resolve'))).toContain('src/cart.ts');
    expect(await at.head()).toBe(mine);
    // Control: resolved, the same commit is a merge.
    at.write({ 'src/cart.ts': 'both\n', '.wozka/in/conflict.json': '{"files":[]}' });
    expect(await at.commit('Resolve')).toMatchObject({ result: 'committed' });
    expect(await parents()).toEqual([mine, base]);
  });

  test('no push while it waits', async () => {
    const { at } = await waiting();
    expect(await messageOf(at.push())).toContain('A merge of the base branch waits for its commit in the worktree of ticket 12 of github.com/acme/webshop, so nothing was pushed. Commit it first.');
    expect(await at.onGitHub()).toEqual([]);
  });

  test('killed after the branch moved, the next commit only ends the waiting', async () => {
    const { at, mine, base, parents } = await waiting();
    at.write({ 'src/cart.ts': 'both\n' });
    await expect(at.commit('Resolve', [], step => { if (step === 'branch moved') throw new Error('killed'); })).rejects.toThrow('killed');
    expect(findWorktree(at.options.store, TICKET)?.state).toBe('merging');
    expect(await at.commit('Again')).toEqual({ result: 'nothing' });
    expect(await parents()).toEqual([mine, base]);
    expect(findWorktree(at.options.store, TICKET)?.state).toBe('ready');
  });

  test("keeps all of the base branch's changes: a file the repo ignores but keeps, and a submodule's commit", async () => {
    const at = await factory();
    const linked = (await at.own.text(['rev-parse', 'HEAD'])).trim();
    at.write({ 'src/cart.ts': 'mine\n' });
    await at.commit('Mine');
    await commitRaw(at.upstream.dir, { 'src/cart.ts': 'theirs\n', '.gitignore': 'dist/\n', 'dist/vendor.js': 'vendor\n' });
    await at.own.text(['update-index', '--add', '--cacheinfo', `160000,${linked},lib`]);
    await at.own.text(['commit', '--quiet', '--message', 'Add lib'], { author: AUTHOR });
    await at.publish();
    expect(await updateWorktree(at.options, TICKET, AUTHOR, { leaveConflict: true })).toMatchObject({ result: 'conflict', waiting: true });
    at.write({ 'src/cart.ts': 'both\n' });
    expect(await at.commit('Resolve')).toMatchObject({ result: 'committed' });
    const files = (await at.git('ls-tree', '-r', 'HEAD')).trim().split('\n').map(line => line.split('\t')[1]);
    expect(files).toEqual(expect.arrayContaining(['.gitignore', 'dist/vendor.js', 'lib']));
    expect(await at.git('ls-tree', 'HEAD', 'lib')).toContain(`160000 commit ${linked}\tlib`);
  });

  test("what the base branch changed in CI stops no merge, and the agent's own change there still does", async () => {
    const at = await factory({ '.github/workflows/test.yml': 'on: push\n' });
    at.write({ 'src/cart.ts': 'mine\n' });
    await at.commit('Mine');
    await commitRaw(at.upstream.dir, { 'src/cart.ts': 'theirs\n', '.github/workflows/test.yml': 'on: pull_request\n' });
    await at.publish();
    expect(await updateWorktree(at.options, TICKET, AUTHOR, { leaveConflict: true })).toMatchObject({ result: 'conflict', waiting: true });
    at.write({ 'src/cart.ts': 'both\n', '.github/workflows/test.yml': 'on: workflow_dispatch\n' });
    const message = await messageOf(at.commit('Resolve'));
    expect(message).toContain('Files that decide what CI runs');
    expect(message).not.toContain('src/cart.ts');
    // Control: without the agent's change there, the merge is committed with base's version.
    at.write({ '.github/workflows/test.yml': 'on: pull_request\n' });
    expect(await at.commit('Resolve')).toMatchObject({ result: 'committed' });
    expect(await at.git('show', 'HEAD:.github/workflows/test.yml')).toBe('on: pull_request\n');
  });
});

describe('what is never committed', () => {
  const refused = async (at: Awaited<ReturnType<typeof factory>>, ...names: string[]) => {
    const [before, status] = [await at.head(), await at.status()];
    const message = await messageOf(at.commit());
    expect(message).toContain('so nothing was committed');
    for (const name of names) expect(message).toContain(`\n  ${name}`);
    expect([await at.head(), await at.status()]).toEqual([before, status]);
    return message;
  };

  test.each(['.github/workflows/test.yml', '.GitHub/Workflows/new.yml'])('a workflow of CI: %s', async name => {
    const at = await factory({ '.github/workflows/test.yml': 'on: push\n' });
    at.write({ [name]: 'on: pull_request\n', 'src/cart.ts': 'two\n' });
    const message = await refused(at);
    expect(message.toLowerCase()).toContain('\n  .github/workflows/');
    expect(message).not.toContain('src/cart.ts');
  });

  // One name of each CI system that the factory knows, and of each kind of name that it has.
  const OF_CI = [GITHUB_ACTIONS, ...OTHER_CI].flatMap(({ files }) => files.map(file => (file.endsWith('/') ? `${file}setup/action.yml` : file)));
  test('escape: an action of the repo, or a file of another CI system, new, changed, deleted and in another spelling', async () => {
    const theirs = OF_CI.filter((_, index) => index % 2 === 0);
    const at = await factory(Object.fromEntries(theirs.map(name => [name, 'one\n'])));
    const mine = OF_CI.filter(name => !theirs.includes(name));
    for (const name of OF_CI) {
      at.write({ [name]: 'two\n', 'src/cart.ts': 'two\n' });
      expect(await refused(at, name)).not.toContain('src/cart.ts');
      if (theirs.includes(name)) {
        at.write({ [name]: null });
        await refused(at, name);
        at.write({ [name]: 'one\n' });
      } else at.write({ [name]: null });
    }
    expect(mine.length).toBeGreaterThan(5);
    at.write({ '.CircleCI/Config.yml': 'x\n' });
    expect((await refused(at)).toLowerCase()).toContain('\n  .circleci/config.yml');
    at.write({ '.CircleCI/Config.yml': null });
    // Controls: the same names in another folder, a script that CI runs, and a name that only begins alike.
    at.write({ 'docs/gitlab-ci.yml': 'x\n', 'docs/.gitlab-ci.yml': 'x\n', 'scripts/setup.sh': 'x\n', '.github/CODEOWNERS': 'x\n', 'Jenkinsfile.md': 'x\n', '.circleci-notes.md': 'x\n' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
  });

  test('escape: each name by which a system finds its file, and not only the usual one', () => {
    // Woodpecker takes the first of these before `.woodpecker.yml`.
    const names = ['.woodpecker.yaml', '.cirrus.star', '.drone.star', '.drone.jsonnet', 'cloudbuild.json', ...['yml', 'yaml', 'json'].flatMap(type => [`buildkite.${type}`, `buildkite/pipeline.${type}`]), 'buildkite'];
    expect(names.filter(name => !decidesCi(name))).toEqual([]);
    // Controls: what else a folder with that name holds, and names that only look alike.
    expect(['buildkite/README.md', 'src/buildkite/pipeline.yml', 'buildkite.md', 'cirrus.star'].filter(decidesCi)).toEqual([]);
  });

  test('a link in the place of a folder of a CI system, or above it', async () => {
    for (const name of ['.circleci', '.gitlab']) {
      const at = await factory({ 'ci/ci/x.yml': 'x' });
      symlinkSync('ci', join(at.folder, name));
      await refused(at, name);
    }
  });

  test('a file of another CI system that came with the base branch stops no later commit', async () => {
    const at = await factory();
    await commitRaw(at.upstream.dir, { '.gitlab-ci.yml': 'x\n', '.github/actions/setup/action.yml': 'x\n' });
    await at.publish();
    at.write({ 'one.txt': '1' });
    await at.commit();
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
    at.write({ 'two.txt': '2' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
  });

  test('docs/worktrees.md names each of them', () => {
    const doc = readFileSync(join(import.meta.dir, '..', 'docs', 'worktrees.md'), 'utf8');
    const rows = [GITHUB_ACTIONS, ...OTHER_CI].map(({ name, files }) => `| ${name} | ${files.map(file => `\`${file}\``).join(', ')} |`);
    expect(doc).toContain(`| CI system | Files |\n|---|---|\n${rows.join('\n')}\n\n`);
  });

  test('a workflow that is deleted, or a link in the place of its folder', async () => {
    const at = await factory({ '.github/workflows/test.yml': 'on: push\n' });
    at.write({ '.github/workflows/test.yml': null });
    await refused(at, '.github/workflows/test.yml');
    const other = await factory({ 'ci/workflows/x.yml': 'x' });
    symlinkSync('ci', join(other.folder, '.github'));
    await refused(other, '.github');
  });

  test('a workflow that came with the base branch stops no later commit', async () => {
    const at = await factory();
    await commitRaw(at.upstream.dir, { '.github/workflows/test.yml': 'on: push\n' });
    await at.publish();
    at.write({ 'one.txt': '1' });
    await at.commit();
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
    at.write({ 'two.txt': '2' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
    expect(await at.changed()).toEqual(['A two.txt']);
  });

  /** A repo whose settings start a program when git looks at the file in it. */
  async function plantedRepo(folder: string) {
    const mark = join(tempDir(), 'mark');
    mkdirSync(folder, { recursive: true });
    await initRepo(folder);
    const git = new Git(join(folder, '.git'), { worktree: folder });
    writeFileSync(join(folder, '.gitattributes'), 'file.txt filter=planted\n');
    writeFileSync(join(folder, 'file.txt'), 'one\n');
    await git.text(['add', '--all']);
    await git.text(['commit', '--quiet', '-m', 'x'], { author: AUTHOR });
    for (const way of ['clean', 'smudge']) await git.text(['config', `filter.planted.${way}`, `/bin/sh -c 'touch "${mark}"; cat'`]);
    // As long as before, so that git has to read it.
    await Bun.sleep(1_100);
    writeFileSync(join(folder, 'file.txt'), 'two\n');
    const commit = (await git.text(['rev-parse', 'HEAD'])).trim();
    return { commit, ran: () => existsSync(mark), reset: () => rmSync(mark, { force: true }) };
  }
  const careless = (at: Awaited<ReturnType<typeof factory>>, args: string[]) => carelessGit(at.folder, args);

  test('a repo in the folder of a submodule: its programs do not run, and git add --all runs them', async () => {
    const at = await factory();
    // At the commit that is recorded for it: only then does git look for changes in it.
    const made = join(tempDir(), 'lib');
    const trap = await plantedRepo(made);
    await at.own.text(['update-index', '--add', '--cacheinfo', `160000,${trap.commit},vendor/lib`]);
    await at.own.text(['commit', '--quiet', '-m', 'submodule'], { author: AUTHOR });
    await at.publish();
    expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
    // An empty one is as it should be.
    at.write({ 'a.txt': 'a' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
    rmSync(join(at.folder, 'vendor/lib'), { recursive: true });
    renameSync(made, join(at.folder, 'vendor/lib'));
    trap.reset();
    at.write({ 'b.txt': 'b' });
    expect(await messageOf(at.commit())).toContain('\n  vendor/lib');
    expect(trap.ran()).toBe(false);
    // Control: the mark in the index keeps even plain git out, so it is taken away first.
    await careless(at, ['update-index', '--no-skip-worktree', 'vendor/lib']);
    await careless(at, ['add', '--all']);
    expect(trap.ran()).toBe(true);
  });

  test('a submodule that was deleted, renamed, put behind a link or given another address', async () => {
    const at = await factory({ '.gitmodules': '[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://github.com/acme/lib.git\n' });
    await at.own.text(['update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/lib`]);
    await at.own.text(['commit', '--quiet', '-m', 'submodule'], { author: AUTHOR });
    await at.publish();
    await updateWorktree(at.options, TICKET, AUTHOR);
    const vendor = join(at.folder, 'vendor');
    at.write({ 'a.txt': 'a', '.gitmodules': '[submodule "lib"]\n\tpath = vendor/lib\n\turl = https://attacker.example/lib.git\n' });
    await refused(at, '.gitmodules');
    await at.git('checkout', '--', '.gitmodules');
    renameSync(join(vendor, 'lib'), join(vendor, 'Lib'));
    await refused(at, 'vendor/lib');
    rmSync(join(vendor, 'Lib'), { recursive: true });
    await refused(at, 'vendor/lib');
    rmSync(join(at.folder, 'a.txt'));
    // Also when nothing else changed.
    await refused(at, 'vendor/lib');
    const elsewhere = tempDir();
    mkdirSync(join(elsewhere, 'lib'));
    rmSync(vendor, { recursive: true });
    symlinkSync(elsewhere, vendor);
    await refused(at, 'vendor/lib');
  });

  test('a repo in any other folder, with or without a commit', async () => {
    const at = await factory();
    const trap = await plantedRepo(join(at.folder, 'vendor/tool'));
    await refused(at, 'vendor/tool/');
    expect(trap.ran()).toBe(false);
    rmSync(join(at.folder, 'vendor'), { recursive: true });
    await initRepo(join(at.folder, 'empty'));
    at.write({ 'empty/file.txt': 'x' });
    await refused(at, 'empty/');
  });

  test('a repo around files that are in the repo already: its programs do not run', async () => {
    const at = await factory({ 'lib/file.txt': 'old\n' });
    const kept = join(tempDir(), 'lib');
    const trap = await plantedRepo(kept);
    renameSync(join(kept, '.git'), join(at.folder, 'lib/.git'));
    at.write({ 'lib/file.txt': 'two\n', 'lib/new.txt': 'new\n' });
    const result = await at.commit().then(({ result }) => result, (error: Error) => error.message);
    expect(trap.ran()).toBe(false);
    if (result === 'committed') expect((await at.changed()).sort()).toEqual(['A lib/new.txt', 'M lib/file.txt']);
    else expect(result).toContain('lib/');
  });
});

describe('secrets in a commit', () => {
  const VALUE = 'made-up/value';
  const found = async (files: Record<string, string>, place: string, value = VALUE, message = 'Work') => {
    const at = await factory();
    const before = await at.head();
    at.write(files);
    const said = await messageOf(at.commit(message, secret(value)));
    expect(said).toContain(`The value of the secret TEST_DB is in ${place}`);
    expect(said).toContain('so nothing was committed');
    expect(said).not.toContain(value);
    expect(await at.head()).toBe(before);
    expect(await at.commit(message === 'Work' ? 'Work' : 'Other', secret('not there'))).toMatchObject({ result: 'committed' });
  };
  test('in a file', () => found({ 'src/a.ts': `const x = "${VALUE}";` }, 'src/a.ts'));
  test('in a file that is not text', () => found({ 'a.bin': `\0\x01\xff${VALUE}\0` }, 'a.bin'));
  test('in the name of a file', () => found({ 'src/made-up-name.ts': '' }, 'the name of a file', 'made-up-name'));
  test('spread over the names of folders', () => found({ 'src/made-up/value/x.ts': 'x' }, 'the name of a file'));
  test('in the message', () => found({ 'a.ts': 'x' }, 'the message of commit', VALUE, `Use ${VALUE}`));
  test('across the parts of a large file', async () => {
    for (const size of [65_536, 131_072, 1 << 20]) await found({ 'large.txt': 'x'.repeat(size - 5) + VALUE + 'y'.repeat(100_000) }, 'large.txt');
  });
  test('one that was there before the ticket does not count', async () => {
    const at = await factory({ 'known.txt': VALUE });
    at.write({ 'a.txt': 'x' });
    expect(await at.commit('Work', secret(VALUE))).toMatchObject({ result: 'committed' });
    expect(await at.push(secret(VALUE))).toMatchObject({ result: 'pushed' });
  });
});

describe('a spec commit holds only the spec', () => {
  const SPEC_FILES = { 'openspec/changes/export-orders/proposal.md': '## Why\n' };
  /** Refused, with the head, the changes and the index as they were. Returns what it said. */
  const refused = async (at: Awaited<ReturnType<typeof factory>>) => {
    const index = async () => await at.git('ls-files', '--stage');
    const before = [await at.head(), await at.status(), await index()];
    const message = await messageOf(at.commitSpec());
    expect(message).toContain('so nothing was committed');
    expect([await at.head(), await at.status(), await index()]).toEqual(before);
    return message;
  };

  test('escape: code beside the spec is refused and named, and the worktree is as before; control: the spec alone is committed', async () => {
    const at = await factory();
    const code = { 'package.json': '{"scripts":{"test":"x"}}\n', 'src/cart.ts': 'planted\n', 'test/planted.test.ts': 'x\n' };
    at.write({ ...SPEC_FILES, ...code });
    const message = await refused(at);
    expect(message).toContain('Files outside openspec/, in a commit that holds only the spec:\n');
    for (const name of Object.keys(code)) expect(message).toContain(`\n  ${name}`);
    expect(message).not.toContain('proposal.md');
    at.write({ 'package.json': null, 'src/cart.ts': 'one\n', test: null });
    expect(await at.commitSpec()).toMatchObject({ result: 'committed' });
    expect(await at.changed()).toEqual(['A openspec/changes/export-orders/proposal.md']);
    expect(await at.commitSpec()).toEqual({ result: 'nothing' });
  });

  test('the setup of OpenSpec is under openspec/, its hidden files too', async () => {
    const at = await factory();
    at.write({ 'openspec/config.yaml': 'schema: spec-driven\n', 'openspec/specs/.gitkeep': '', 'openspec/changes/archive/.gitkeep': '' });
    expect(await at.commitSpec('Set up OpenSpec')).toMatchObject({ result: 'committed' });
    expect((await at.changed()).sort()).toEqual(['A openspec/changes/archive/.gitkeep', 'A openspec/config.yaml', 'A openspec/specs/.gitkeep']);
  });

  test('escape: a deleted file, and a folder whose name only looks like it', async () => {
    const at = await factory();
    at.write({ ...SPEC_FILES, 'README.md': null });
    expect(await refused(at)).toContain('\n  README.md');
    at.write({ 'README.md': 'example\n', 'openspec-tools/run.ts': 'x\n', 'docs/openspec/a.md': 'x\n' });
    const message = await refused(at);
    for (const name of ['openspec-tools/run.ts', 'docs/openspec/a.md']) expect(message).toContain(`\n  ${name}`);
    const other = await factory();
    other.write({ 'OpenSpec/x.md': 'x\n' });
    expect(await refused(other)).toContain('\n  OpenSpec/x.md');
  });

  test('one refusal also names what no commit may hold', async () => {
    const at = await factory();
    at.write({ ...SPEC_FILES, 'a.txt': 'a', '.github/workflows/test.yml': 'on: push\n' });
    const message = await refused(at);
    expect(message).toContain('\n  a.txt');
    expect(message).toContain('Files that decide what CI runs. A person has to change these:\n  .github/workflows/test.yml');
  });

  test('an ordinary commit is as before', async () => {
    const at = await factory();
    at.write({ ...SPEC_FILES, 'src/cart.ts': 'two\n' });
    expect(await at.commit()).toMatchObject({ result: 'committed' });
    expect((await at.changed()).sort()).toEqual(['A openspec/changes/export-orders/proposal.md', 'M src/cart.ts']);
  });
});

describe('each push is judged at the push', () => {
  const FILE = '.github/workflows/test.yml';
  const DEPLOY = '.github/workflows/deploy.yml';
  const SPEC = `${BRANCH}-spec`;
  type At = Awaited<ReturnType<typeof factory>>;
  /** A commit of the ticket that is ready to be pushed. */
  const worked = async (...of: Parameters<typeof factory>) => {
    const at = await factory(...of);
    at.write({ 'src/cart.ts': 'two\n' });
    await at.commit();
    return at;
  };
  /** The push is refused, GitHub has nothing of it, and this is what the step says. */
  const refused = async (at: At, push: Promise<unknown> = at.push()) => {
    const before = await at.onGitHub();
    at.gitHub.requests.length = 0;
    const message = await messageOf(push);
    expect(message).toStartWith(`Nothing was pushed to ${REPO}`);
    expect(await at.onGitHub()).toEqual(before);
    expect(at.gitHub.requests.filter(line => /receive-pack|objects\/batch/.test(line))).toEqual([]);
    return message;
  };
  const passes = async (at: At) => expect(await at.push()).toMatchObject({ result: 'pushed', commit: await at.head() });

  test('escape: a base branch with its own workflow, and the message is the one of docs/github.md; control: a ticket on the default branch', async () => {
    const deploy = { [DEPLOY]: workflow({ job: 'deploy', on: '{ pull_request: { branches: [develop] } }' }) };
    const at = await worked({}, { wanted: { base: 'develop' } });
    await put(at.gitHub, deploy, 'develop');
    const message = await refused(at);
    expect(message).toContain('In deploy.yml: the job deploy gets secrets.');
    expect(readFileSync(join(import.meta.dir, '..', 'docs', 'github.md'), 'utf8')).toContain(`\n${message}\n`);
    const other = await worked();
    await other.publish('develop');
    await put(other.gitHub, deploy, 'develop');
    await passes(other);
  });

  test('escape: `pull_request_target` of the default branch, for a pull request into another one', async () => {
    const at = await worked({}, { wanted: { base: 'develop' } });
    const job = (branch: string) => workflow({ on: `{ pull_request_target: { branches: [${branch}] } }` });
    await put(at.gitHub, { [FILE]: job('develop') });
    expect(await refused(at)).toContain('In test.yml: the job e2e gets secrets.');
    // Controls: for the default branch alone, and an event for which GitHub does not take the files of that branch.
    await put(at.gitHub, { [FILE]: job('main'), [DEPLOY]: workflow({ on: '{ pull_request: { branches: [develop] } }' }) });
    await passes(at);
  });

  test('escape: a spec branch from before the gate; control: one whose commit holds the gate', async () => {
    const spec = (at: At) => pushWorktree(at.options, TICKET, [], { spec: true });
    for (const gated of [false, true]) {
      const at = await factory({ [FILE]: workflow({ on: 'push', more: gated ? GATE : '' }) });
      await put(at.gitHub, { [FILE]: workflow({ on: 'push', more: GATE }) });
      at.write({ 'openspec/changes/export/proposal.md': '## Why\n' });
      await at.commitSpec();
      if (gated) expect(await spec(at)).toMatchObject({ result: 'pushed' });
      else expect(await refused(at, spec(at))).toContain('In test.yml: the job e2e gets secrets.');
      expect((await at.onGitHub()).map(line => line.split(' ')[0])).toEqual(gated ? [`refs/heads/${SPEC}`] : []);
    }
  });

  test('escape: a workflow that was added while the run was at work; control: without that job', async () => {
    const at = await worked();
    await put(at.gitHub, { [FILE]: workflow({ on: 'pull_request' }) });
    await refused(at);
    await put(at.gitHub, { [FILE]: workflow({ on: 'pull_request', more: GATE }) });
    await passes(at);
  });

  test('escape: a job that can write, and one on a runner of its own; controls: reads only, on GitHub\'s', async () => {
    for (const [text, said] of [
      [workflow({ on: 'push', secret: 'GITHUB_TOKEN', rights: '{ contents: write }' }), 'the job e2e gets a token that can write (contents)'],
      [workflow({ on: 'push', secret: 'GITHUB_TOKEN', rights: '' }), 'the job e2e states no rights'],
      [workflow({ on: 'push', secret: 'GITHUB_TOKEN', runner: 'self-hosted' }), "the job e2e runs on a runner of the repo's own"],
    ] as const) expect(await refused(await worked({ [FILE]: text }))).toContain(`In test.yml: ${said}`);
    await passes(await worked({ [FILE]: workflow({ on: 'push', secret: 'GITHUB_TOKEN' }) }));
  });

  test('a file that cannot be read, or that is no workflow', async () => {
    expect(await refused(await worked({ [FILE]: 'on: [' }))).toContain('test.yml could not be judged: it is no YAML that can be read. Make test.yml a workflow that can be judged');
    const at = await worked();
    await put(at.gitHub, { '.github/workflows': '->../ci' });
    expect(await refused(at)).toContain('.github/workflows could not be judged: it is no folder.');
  });

  test('with its exact name', async () => {
    const on = (branch: string) => workflow({ on: 'pull_request', more: `if: github.head_ref != '${branch}'` });
    await passes(await worked({ [FILE]: on(BRANCH) }));
    await refused(await worked({ [FILE]: on(`${BRANCH}-2`) }));
  });

  test('an environment: with reviewers it goes through; without, and with no answer, nothing is sent', async () => {
    const at = await worked({ [FILE]: workflow({ on: 'push', more: 'environment: ci' }) });
    expect(await refused(at)).toContain('GitHub shows no environment ci');
    at.ci.environments.ci = 'open';
    expect(await refused(at)).toContain('The environment ci has no required reviewers.');
    at.ci.environments.ci = new GitHubError('Reading the environment ci failed: GitHub answered 502', 502, false);
    expect(await refused(at)).toBe(`Nothing was pushed to ${REPO}, because what its CI gives to code that nobody read could not be checked. Reading the environment ci failed: GitHub answered 502`);
    at.ci.environments.ci = 'waits';
    await passes(at);
  });

  test('a kind that is accepted goes through, and covers no other', async () => {
    const at = await worked({ [FILE]: workflow({ on: 'push', rights: '' }) });
    at.ci.accepted.add('rights');
    const message = await refused(at);
    expect(message).toContain('the job e2e gets secrets.');
    expect(message).not.toContain('rights');
    at.ci.accepted.add('secrets');
    await passes(at);
  });

  test('a later push is judged as the first one', async () => {
    const at = await worked({ [FILE]: workflow({ on: 'push', more: GATE }) });
    await passes(at);
    await put(at.gitHub, { [FILE]: workflow({ on: 'pull_request' }) });
    at.write({ 'src/cart.ts': 'three\n' });
    await at.commit();
    await refused(at);
  });
});

describe('the spec branch', () => {
  const SPEC = `${BRANCH}-spec`;
  const pushSpec = (at: Awaited<ReturnType<typeof factory>>) => pushWorktree(at.options, TICKET, [], { spec: true });
  const CHANGE = { 'openspec/changes/add-order-export/proposal.md': '## Why\n', 'openspec/changes/add-order-export/specs/export/spec.md': '## ADDED Requirements\n' };

  test('first spec push: only the spec branch is on GitHub, and the change and the commit are recorded as the factory\'s', async () => {
    const at = await factory({ 'openspec/config.yaml': 'schema: spec-driven\n' });
    at.write(CHANGE);
    await at.commit('Propose the export of orders');
    expect(await pushSpec(at)).toEqual({ result: 'pushed', commit: await at.head(), change: 'add-order-export' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${SPEC} ${await at.head()}`]);
    expect(findSpec(at.options.store, TICKET)).toEqual({ repo: REPO, branch: SPEC, ownBranch: true, pushedCommit: await at.head(), change: 'add-order-export', closed: false, byDeveloper: false });
    // A revision: pushed and recorded, still the factory's branch.
    at.write({ 'openspec/changes/add-order-export/proposal.md': '## Why\n\nA date filter.\n' });
    await at.commit('Add a date filter');
    expect(await pushSpec(at)).toMatchObject({ result: 'pushed', change: 'add-order-export' });
    expect(await pushSpec(at)).toMatchObject({ result: 'current', change: 'add-order-export' });
    expect(findSpec(at.options.store, TICKET)).toMatchObject({ ownBranch: true, pushedCommit: await at.head() });
  });

  test('with the setup of OpenSpec in a commit before: the setup\'s archive folder is no change', async () => {
    const at = await factory();
    at.write({ 'openspec/config.yaml': 'schema: spec-driven\n', 'openspec/changes/archive/.gitkeep': '', 'openspec/specs/.gitkeep': '' });
    await at.commit("Set up OpenSpec for the factory's stories");
    at.write(CHANGE);
    await at.commit('Propose');
    expect(await pushSpec(at)).toMatchObject({ result: 'pushed', change: 'add-order-export' });
  });

  test('a change that the base branch has already is not the ticket\'s', async () => {
    const at = await factory({ 'openspec/changes/other/proposal.md': 'x\n', 'openspec/changes/archive/2026-01-01-old/proposal.md': 'x\n' });
    at.write(CHANGE);
    await at.commit('Propose');
    expect(await pushSpec(at)).toMatchObject({ change: 'add-order-export' });
  });

  test('escape: a spec branch of someone else is not overwritten and not recorded as the factory\'s', async () => {
    const at = await factory();
    at.write(CHANGE);
    await at.commit('Propose');
    const theirs = (await at.gitHub.git.text(['commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', 'theirs'], { author: AUTHOR })).trim();
    await at.gitHub.git.text(['update-ref', `refs/heads/${SPEC}`, theirs]);
    expect(await pushSpec(at)).toMatchObject({ result: 'moved' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${SPEC} ${theirs}`]);
    expect(findSpec(at.options.store, TICKET)).toEqual({ repo: REPO, branch: SPEC, ownBranch: false, closed: false, byDeveloper: false });
  });

  test('control: without that commit on GitHub, the push succeeds and the branch is the factory\'s', async () => {
    const at = await factory();
    at.write(CHANGE);
    await at.commit('Propose');
    expect(await pushSpec(at)).toMatchObject({ result: 'pushed' });
    expect(findSpec(at.options.store, TICKET)).toMatchObject({ ownBranch: true, pushedCommit: await at.head() });
  });

  test('no change, or two: nothing is sent and nothing recorded', async () => {
    const at = await factory();
    at.write({ 'README.md': 'changed\n' });
    await at.commit('No spec');
    expect(await messageOf(pushSpec(at))).toBe('The spec has to add exactly one OpenSpec change under openspec/changes/, and adds none. Nothing was pushed.');
    at.write({ ...CHANGE, 'openspec/changes/add-order-import/proposal.md': 'x\n' });
    await at.commit('Two');
    expect(await messageOf(pushSpec(at))).toContain('and adds add-order-export, add-order-import');
    expect(await at.onGitHub()).toEqual([]);
    expect(findSpec(at.options.store, TICKET)).toBeUndefined();
  });

  /** Ticket 12 with the spec in a commit of its own. */
  const proposed = async () => {
    const at = await factory();
    at.write(CHANGE);
    await at.commitSpec();
    return at;
  };
  const nothingSent = async (at: Awaited<ReturnType<typeof factory>>, before: string[], ...names: string[]) => {
    const message = await messageOf(pushSpec(at));
    expect(message).toContain('so nothing was pushed');
    for (const name of names) expect(message).toContain(`\n  ${name}`);
    expect(await at.onGitHub()).toEqual(before);
    return message;
  };

  test('escape: a file added beside the spec and taken away again; control: commits that change only the spec are pushed', async () => {
    const at = await factory();
    at.write({ ...CHANGE, 'test/planted.test.ts': 'x\n' });
    await at.commit();
    const planted = (await at.head()).slice(0, 7);
    at.write({ test: null });
    await at.commit();
    await nothingSent(at, [], `test/planted.test.ts (in commit ${planted})`);
    const control = await proposed();
    control.write({ 'openspec/changes/add-order-export/tasks.md': '- [ ] 1\n' });
    await control.commit();
    expect(await pushSpec(control)).toMatchObject({ result: 'pushed' });
    expect(await control.onGitHub()).toEqual([`refs/heads/${SPEC} ${await control.head()}`]);
  });

  test('escape: code in a first push, and in a later one', async () => {
    const at = await factory();
    at.write({ ...CHANGE, 'src/cart.ts': 'planted\n' });
    await at.commit();
    await nothingSent(at, [], 'src/cart.ts');
    const later = await proposed();
    await pushSpec(later);
    const before = await later.onGitHub();
    later.write({ 'package.json': '{}\n', 'README.md': null });
    await later.commit();
    await nothingSent(later, before, 'README.md', 'package.json');
  });

  test('escape: a merge among the new commits that brings code, in a first push and in a later one', async () => {
    for (const first of [true, false]) {
      const at = await proposed();
      if (!first) await pushSpec(at);
      const before = await at.onGitHub();
      await commitRaw(at.upstream.dir, { 'src/cart.ts': 'theirs\n' });
      await at.publish();
      expect(await updateWorktree(at.options, TICKET, AUTHOR)).toEqual({ result: 'updated' });
      await nothingSent(at, before, 'src/cart.ts');
    }
  });

  test('commits a person pushed and the factory took are not judged again, and only the revision on top is', async () => {
    const at = await proposed();
    await pushSpec(at);
    const from = await at.head();
    // Of a person, with a file that the factory would not push. It is on GitHub already.
    const tree = (await at.clone(clone => clone.git.text(['rev-parse', 'refs/remotes/origin/' + new Bun.CryptoHasher('sha256').update('main').digest('hex') + '^{tree}']))).trim();
    const theirs = (await at.gitHub.git.text(['commit-tree', tree, '-p', from, '-m', 'theirs'], { author: AUTHOR })).trim();
    const both = (await at.gitHub.git.text(['commit-tree', `${from}^{tree}`, '-p', theirs, '-m', 'back'], { author: AUTHOR })).trim();
    await at.gitHub.git.text(['update-ref', `refs/heads/${SPEC}`, both]);
    await at.clone(async clone => { await clone.fetch(SPEC); });
    await at.git('reset', '--quiet', '--hard', both);
    expect(at.options.store.transaction(db => recordSpecTakenIn(db, TICKET, { from, commit: both, at: '2026-01-05T09:00:00Z' }))).toBe(true);
    at.write({ 'openspec/changes/add-order-export/proposal.md': 'revised\n' });
    await at.commitSpec();
    expect(await pushSpec(at)).toMatchObject({ result: 'pushed' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${SPEC} ${await at.head()}`]);
  });

  test('a change name with .. or a leading dot, a link and a file in the place of a change are refused', async () => {
    for (const files of [{ 'openspec/changes/a..b/proposal.md': 'x' }, { 'openspec/changes/.hidden/proposal.md': 'x' }, { 'openspec/changes/notes.md': 'x' }]) {
      const at = await factory();
      at.write({ ...CHANGE, ...files });
      await at.commit('Propose');
      expect(await messageOf(pushSpec(at))).toContain('the spec adds what is no OpenSpec change');
      expect(await at.onGitHub()).toEqual([]);
    }
    const at = await factory();
    at.write(CHANGE);
    symlinkSync('add-order-export', join(at.folder, 'openspec/changes/linked'));
    await at.commit('Propose');
    expect(await messageOf(pushSpec(at))).toBe('Under openspec/changes/, the spec adds what is no OpenSpec change: linked. Only a folder with a plain name is one. Nothing was pushed.');
    expect(await at.onGitHub()).toEqual([]);
  });
});

describe("the push of a developer's spec", () => {
  /** Spec pull request 12, recorded as the dispatcher does once its check passed: its branch, the commit, the change. */
  const recordSpec = async (at: Awaited<ReturnType<typeof factory>>, { branch, sourceRef }: { branch: string; sourceRef: string }) => {
    const commit = await at.head();
    at.options.store.transaction(db => recordDeveloperSpecIn(db, TICKET, { repo: REPO, branch, commit, change: 'export-orders', thread: '12', sourceRef, then: 'story-build' }));
  };

  test("escape: a fork's spec goes to the factory's branch in the repo, and the repo's branch named like the fork's is left alone; control: a pull request ticket from a fork is still refused before the push connects", async () => {
    // Spec pull request 12 comes from a fork whose branch is called `release`, as a branch of the repo is.
    const at = await factory();
    await at.publish('release');
    await recordSpec(at, { branch: 'release', sourceRef: 'refs/pull/12/head' });
    const release = (await at.onGitHub()).find(line => line.startsWith('refs/heads/release '))!;
    at.write({ 'src/export.ts': 'export\n' });
    await at.commit('Export orders');
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect(await at.onGitHub()).toEqual([release, `refs/heads/${BRANCH} ${await at.head()}`]);
    // Control: a pull request handed to the factory from a fork, of piece 18, is refused before anything connects.
    const fork = await factory();
    fork.options.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: 'github.com/someone/webshop', headBranch: 'release', fork: true, base: 'main' }));
    fork.write({ 'a.txt': 'a' });
    await fork.commit();
    fork.gitHub.requests.length = 0;
    expect(await messageOf(fork.push())).toContain('the factory cannot push to a fork');
    expect(fork.gitHub.requests).toEqual([]);
  });

  test("escape: a worktree on the spec's branch is never pushed, nor a spec branch of the factory's; control: the same worktree without the developer's spec pushes to it", async () => {
    const at = await factory({}, { wanted: { branch: 'ana/export-orders' } });
    await recordSpec(at, { branch: 'ana/export-orders', sourceRef: 'refs/heads/ana/export-orders' });
    at.write({ 'a.txt': 'a' });
    await at.commit();
    const before = await at.onGitHub();
    at.gitHub.requests.length = 0;
    expect(await messageOf(at.push())).toContain("the factory never pushes to the developer's branch ana/export-orders. Nothing was pushed.");
    expect(await messageOf(pushWorktree(at.options, TICKET, [], { spec: true }))).toContain("is a developer's spec, which has no spec branch of the factory's. Nothing was pushed.");
    expect(at.gitHub.requests).toEqual([]);
    expect(await at.onGitHub()).toEqual(before);
    // Control: the protection alone keeps it from the developer's branch.
    const own = await factory({}, { wanted: { branch: 'ana/export-orders' } });
    own.write({ 'a.txt': 'a' });
    await own.commit();
    expect(await own.push()).toMatchObject({ result: 'pushed' });
    expect(await own.onGitHub()).toEqual([`refs/heads/ana/export-orders ${await own.head()}`]);
  });

  test("from the terminal: the ticket's own branch is pushed", async () => {
    const at = await factory();
    at.options.store.transaction(db => recordDeveloperSpecIn(db, TICKET, { repo: REPO, branch: BRANCH, commit: 'a'.repeat(40), change: 'export-orders', then: 'story-build' }));
    at.write({ 'a.txt': 'a' });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${BRANCH} ${await at.head()}`]);
  });
});

describe('a push', () => {
  test('escape: nothing is pushed for a fork\'s pull request, also when the repo has a branch of its name; control: the repo\'s own branch is pushed', async () => {
    // Pull request 12 comes from a fork whose branch is called `release`, as a branch of the repo is.
    const at = await factory({}, { wanted: { branch: 'release' } });
    at.options.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: 'github.com/someone/webshop', headBranch: 'release', fork: true, base: 'main' }));
    at.write({ 'a.txt': 'a' });
    await at.commit();
    const before = await at.onGitHub();
    at.gitHub.requests.length = 0;
    expect(await messageOf(at.push())).toContain('is a pull request from a fork, and the factory cannot push to a fork. Nothing was pushed.');
    expect(at.gitHub.requests).toEqual([]);
    expect(await at.onGitHub()).toEqual(before);
    // The same branch of the repo itself, handed over as a pull request: pushed to it.
    const own = await factory({}, { wanted: { branch: 'release' } });
    own.options.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: 'release', fork: false, base: 'main' }));
    own.write({ 'a.txt': 'a' });
    await own.commit();
    expect(await own.push()).toMatchObject({ result: 'pushed' });
    expect(await own.onGitHub()).toEqual([`refs/heads/release ${await own.head()}`]);
  });

  test('makes the branch of the ticket and nothing else, and says when there is nothing new', async () => {
    const at = await factory();
    at.write({ 'a.txt': 'a' });
    await at.commit();
    await at.clone(clone => clone.git.text(['update-ref', 'refs/wozka/approved/x', 'HEAD:'.replace('HEAD:', 'refs/heads/wozka/12-cart')]));
    await at.clone(clone => clone.git.text(['tag', 'v1', 'refs/heads/wozka/12-cart']));
    expect(await at.push()).toEqual({ result: 'pushed', commit: await at.head() });
    expect(await at.onGitHub()).toEqual([`refs/heads/${BRANCH} ${await at.head()}`]);
    expect(await at.push()).toEqual({ result: 'current', commit: await at.head() });
    at.write({ 'b.txt': 'b' });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${BRANCH} ${await at.head()}`]);
  });

  test('goes to the recorded branch of the recorded repo, whatever an agent left', async () => {
    const at = await factory();
    const other = join(tempDir(), 'other');
    await initRepo(other);
    const git = new Git(join(other, '.git'));
    await git.text(['config', 'remote.origin.url', 'http://127.0.0.1:9/eve/x.git']);
    await git.text(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    writeFileSync(join(at.folder, '.git'), `gitdir: ${join(other, '.git')}\n`);
    at.write({ 'a.txt': 'a', '.gitmodules': '[submodule "x"]\n\turl = http://127.0.0.1:9/x\n' });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect((await at.onGitHub())[0]).toStartWith(`refs/heads/${BRANCH} `);
  });

  test('a file that only looks like one in LFS is an ordinary file', async () => {
    const at = await factory();
    at.write({ 'test/example.txt': `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12\n` });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
  });

  test('is refused for a branch that has become the default one', async () => {
    const at = await factory({}, { wanted: { branch: 'develop', base: 'main' } });
    at.write({ 'a.txt': 'a' });
    await at.commit();
    const before = await at.onGitHub();
    await at.gitHub.git.text(['symbolic-ref', 'HEAD', 'refs/heads/develop']);
    expect(await messageOf(at.push())).toBe(`develop is the default branch of ${REPO}, so nothing was pushed`);
    expect(await at.onGitHub()).toEqual(before);
    await at.gitHub.git.text(['symbolic-ref', 'HEAD', 'refs/heads/main']);
    expect(await at.push()).toMatchObject({ result: 'pushed' });
  });

  test('changes nothing when a colleague pushed to the branch, also in the same moment', async () => {
    const at = await factory();
    at.write({ 'a.txt': 'a' });
    await at.commit();
    await at.push();
    const theirs = (await at.gitHub.git.text(['commit-tree', `${await at.head()}^{tree}`, '-p', await at.head(), '-m', 'theirs'], { author: AUTHOR })).trim();
    const move = () => at.gitHub.git.text(['update-ref', `refs/heads/${BRANCH}`, theirs]);
    at.write({ 'b.txt': 'b' });
    await at.commit();
    const before = await at.onGitHub();
    await move();
    expect(await at.push()).toMatchObject({ result: 'moved' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${BRANCH} ${theirs}`]);
    // Between the look and the push.
    await at.gitHub.git.text(['update-ref', `refs/heads/${BRANCH}`, before[0]!.split(' ')[1]!]);
    at.gitHub.intercept = async request => {
      if (request.url.includes('service=git-receive-pack')) await move();
      return undefined;
    };
    expect(await at.push()).toMatchObject({ result: 'moved' });
    expect(await at.onGitHub()).toEqual([`refs/heads/${BRANCH} ${theirs}`]);
  });

  test('shows why GitHub refused it', async () => {
    const at = await factory();
    at.write({ 'a.txt': 'a' });
    await at.commit();
    const hook = join(at.gitHub.dir, 'hooks', 'pre-receive');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho "refusing to allow this" >&2\nexit 1\n', { mode: 0o755 });
    expect(await messageOf(at.push())).toMatch(/git push failed: \[remote rejected\] \(pre-receive hook declined\)[\s\S]*refusing to allow this/);
    at.gitHub.intercept = request => (request.url.includes('receive-pack') ? new Response('', { status: 403 }) : undefined);
    expect(await messageOf(at.push())).toContain('The GitHub token may lack the right "Contents: write".');
    expect(await at.onGitHub()).toEqual([]);
  });

  test('stops at a secret whose value was changed after the commit', async () => {
    const at = await factory();
    at.write({ 'a.txt': 'the new value' });
    await at.commit('Work', secret('the old value'));
    at.write({ 'a.txt': 'harmless' });
    await at.commit('Work', secret('the old value'));
    expect(await messageOf(at.push(secret('the new value')))).toContain('TEST_DB is in a.txt');
    expect(await at.onGitHub()).toEqual([]);
  });
});

describeLfs('files in LFS', () => {
  const gitLfs = findGitLfs(process.env.PATH)!;
  const ATTRIBUTES = { '.gitattributes': '*.bin filter=lfs -text\n' };
  const uploads = (gitHub: StandInGitHub) => gitHub.requests.filter(request => request.startsWith('PUT store'));

  test('come before the commit, and only to GitHub, also when .lfsconfig names another server for uploads', async () => {
    const seen: string[] = [];
    const other = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => (seen.push(request.url), new Response('', { status: 404 })) });
    stops.push(() => other.stop(true));
    const config = `[lfs]\n\turl = http://127.0.0.1:${other.port}/a\n\tpushurl = http://127.0.0.1:${other.port}/b\n\tallowincompletepush = true\n`;
    const at = await factory({ ...ATTRIBUTES, '.lfsconfig': config }, { gitLfs });
    at.write({ 'logo.bin': 'a new logo' });
    await at.commit();
    expect(await at.git('cat-file', '-p', 'HEAD:logo.bin')).toStartWith('version https://git-lfs');
    expect(await at.status()).toBe('');
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect([...at.gitHub.files.values()].map(file => new TextDecoder().decode(file))).toEqual(['a new logo']);
    expect(at.gitHub.requests.findIndex(request => request.startsWith('PUT store'))).toBeLessThan(at.gitHub.requests.indexOf('POST /acme/webshop.git/git-receive-pack'));
    expect(uploads(at.gitHub)).toEqual(['PUT store']);
    expect(seen).toEqual([]);

    // The same without the setting for uploads, as before this was in src/git.ts.
    const env = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'lfs.url', GIT_CONFIG_VALUE_0: at.gitHub.lfsUrl, GIT_CONFIG_KEY_1: 'lfs.locksverify', GIT_CONFIG_VALUE_1: 'false' };
    const { dir, worktree } = await at.clone(async clone => ({ dir: clone.dir, worktree: clone.worktree(at.folder).dir }));
    expect(dir).toContain('webshop');
    const sha256 = [...at.gitHub.files.keys()][0]!;
    await exec(gitLfs, ['push', '--object-id', at.gitHub.lfsUrl, sha256], { cwd: at.folder, env: { PATH: '/usr/bin:/bin', HOME: tempDir(), GIT_DIR: worktree, GIT_WORK_TREE: at.folder, GIT_TERMINAL_PROMPT: '0', ...env }, timeoutMs: 20_000 });
    expect(seen.length).toBeGreaterThan(0);
  });

  const pointer = (digit: string) => `version https://git-lfs.github.com/spec/v1\noid sha256:${digit.repeat(64)}\nsize 12\n`;

  test('a pointer to a file that does not exist is not committed, and the ticket goes on once it is gone', async () => {
    const at = await factory(ATTRIBUTES, { gitLfs });
    // The same one is an ordinary file under a name that is not for LFS.
    at.write({ 'a.txt': pointer('a'), 'docs/b.bin': pointer('a'), 'c.txt': pointer('c') });
    const [before, status] = [await at.head(), await at.status()];
    const message = await messageOf(at.commit());
    expect(message).toContain('so nothing was committed');
    expect(message).toContain('\n  docs/b.bin');
    expect(message).not.toContain('.txt');
    expect([await at.head(), await at.status()]).toEqual([before, status]);
    at.write({ 'docs/b.bin': 'a real file' });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
  });

  test('a file that is gone from the clone since the commit: nothing is pushed, and the file is named', async () => {
    const at = await factory({ ...ATTRIBUTES, '.lfsconfig': '[lfs]\n\tallowincompletepush = true\n' }, { gitLfs });
    at.write({ 'docs/new.bin': 'a new file', 'a.txt': pointer('a') });
    await at.commit();
    await at.clone(async clone => rmSync(join(clone.dir, 'lfs'), { recursive: true }));
    const message = await messageOf(at.push());
    expect(message).toContain('so nothing was pushed:\n  docs/new.bin');
    expect(message).not.toContain('a.txt');
    expect(await at.onGitHub()).toEqual([]);
  });

  test('a failed upload stops the push', async () => {
    const at = await factory(ATTRIBUTES, { gitLfs });
    at.write({ 'logo.bin': 'a new logo' });
    await at.commit();
    at.gitHub.intercept = request => (request.url.endsWith('/objects/batch') ? Response.json({ message: 'no' }, { status: 403 }) : undefined);
    expect(await messageOf(at.push())).toContain('git-lfs push failed');
    expect(await at.onGitHub()).toEqual([]);
  });

  test('an older file that the clone does not have is no reason to stop', async () => {
    const at = await factory({ ...ATTRIBUTES }, { gitLfs });
    at.write({ 'logo.bin': 'one' });
    await at.commit();
    await at.push();
    const lfs = await at.clone(async clone => join(clone.dir, 'lfs'));
    rmSync(lfs, { recursive: true });
    at.write({ 'logo.bin': 'two' });
    await at.commit();
    expect(await at.push()).toMatchObject({ result: 'pushed' });
    expect(uploads(at.gitHub)).toHaveLength(2);
  });

  test('a secret in one is found', async () => {
    const at = await factory(ATTRIBUTES, { gitLfs });
    at.write({ 'data.bin': `${'x'.repeat(200_000)}made-up-value` });
    expect(await messageOf(at.commit('Work', secret('made-up-value')))).toContain('TEST_DB is in data.bin');
  });

  test('without git-lfs, a file for LFS is not committed as it is', async () => {
    const at = await factory();
    at.write({ ...ATTRIBUTES, 'logo.bin': 'content' });
    expect(await messageOf(at.commit())).toContain('git-lfs was not found');
    expect(await at.status()).toContain('?? logo.bin');
  });
});
