// `wozka spec start`, `hand-off` and `drop` (spec developer-spec, "The terminal route ..." and "A terminal spec is dropped"),
// against the stand-ins for sbx and GitHub. What `wozka watch` does with the event is in test/dispatch-work.test.ts. Escape
// tests are marked: each has its control.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, linkSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { HAND_OFF_MESSAGE, specCommand } from '../src/cli/spec.ts';
import { Git } from '../src/git.ts';
import { tryLock } from '../src/lock.ts';
import { findSpec } from '../src/spec/records.ts';
import { eventsOf, finishEvent } from '../src/state/events.ts';
import { endRun, recordRunIn } from '../src/state/runs.ts';
import { claimOf, linkedIssueOf, recordJiraTicketIn } from '../src/state/jira.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { recordThread } from '../src/state/threads.ts';
import { findTicket, moveTicket, recordTicket, recordTicketIn, type Ref } from '../src/state/tickets.ts';
import { findWorktree, worktreesOf } from '../src/state/worktrees.ts';
import { Clone } from '../src/worktree/clone.ts';
import { commitRaw } from './git-repos.ts';
import { exampleManifest, tempDir } from './helpers.ts';
import { standInGitHub, TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN, standInJira, type StandInJira } from './stand-in-jira.ts';
import type { SbxStandIn } from './stand-ins.ts';
import { API, PLATFORM } from './superproject-at.ts';
import { stopSuperproject, superprojectAtGitHub } from './superproject-at-github.ts';
import { inTerminal } from './terminal.ts';
import { jiraConfig, SITE, writeConfig } from './ticket-at-jira.ts';
import { REPO, ticketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(120_000);

const SPEC: Ref = { tracker: REPO, key: 'spec-export-orders' };
const BRANCH = 'wozka/spec-export-orders';
const CHANGE = 'openspec/changes/export-orders';
const COMPLETE = { [`${CHANGE}/proposal.md`]: '# Proposal\n\nExport the orders.\n', [`${CHANGE}/tasks.md`]: '## 1. Export\n\n- [ ] 1.1 Write the export\n' };
/** The subject of the base branch's only commit. */
const FIRST = 'change README.md';
const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');

/** A factory with the webshop in its machine configuration, GitHub's stand-in with the repo, and `wozka spec` in this process. */
async function specAt({ author = true, sbx, raw, jira }: { author?: boolean; sbx?: SbxStandIn; raw?: Record<string, string>; jira?: StandInJira } = {}) {
  const at = await ticketFactory(sbx === undefined ? {} : { sbx });
  // Files committed as they are, with no filter of git's.
  if (raw !== undefined) await commitRaw(at.upstream.dir, raw);
  const gitHub = await standInGitHub();
  await new Git(join(at.upstream.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', gitHub.dir, 'HEAD:refs/heads/main']);
  writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\n${author ? 'author:\n  name: Ana\n  email: ana@acme.example\n' : ''}`, { mode: 0o644 });
  const forgotten: string[] = [];
  const command = specCommand({
    remote: () => ({ url: gitHub.url, lfsUrl: gitHub.lfsUrl, protocol: 'http' }), tokens: async () => TOKEN, address: gitHub.address,
    ...(jira !== undefined && { jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address }),
    driver: at.driver, engine: { forget: async folders => (forgotten.push(...folders), []) },
  });
  const wozka = async (...args: string[]) => {
    const [out, err]: [string[], string[]] = [[], []];
    const context = { manifest: exampleManifest(), env: { PATH: '', WOZKA_HOME: at.layout.home }, out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
    const code = await runCli(['spec', ...args], context, [command]);
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const folder = join(at.layout.worktrees, REPO, SPEC.key);
  const git = () => new Git(Clone.reader(at.layout, REPO).worktreeData(folder)!, { worktree: folder });
  return {
    ...at, gitHub, wozka, forgotten, folder,
    write: (files: Record<string, string>) => writeFiles(folder, files),
    /** The subjects of the branch's commits, newest first. */
    log: async () => (await git().text(['log', '--format=%s'])).trim().split('\n'),
    head: async () => (await git().text(['rev-parse', 'HEAD'])).trim(),
    file: async (commit: string, name: string) => await git().text(['show', `${commit}:${name}`]),
    handedOver: () => eventsOf(at.store, SPEC).filter(({ kind }) => kind === 'handed-over'),
    onGitHub: async (branch: string) => (await gitHub.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).code === 0,
  };
}
type SpecAt = Awaited<ReturnType<typeof specAt>>;

/** The same, with `spec start` done. */
async function started(options: Parameters<typeof specAt>[0] = {}): Promise<SpecAt> {
  const at = await specAt(options);
  expect(await at.wozka('start', REPO, 'export-orders')).toMatchObject({ code: 0 });
  return at;
}

/** A run of the spec recorded as running, and the function that ends it as failed. */
function runOf(at: SpecAt): () => void {
  const run = at.store.transaction(db => recordRunIn(db, SPEC, null, 'story-build'));
  return () => endRun(at.store, run, 'failed');
}

describe('the terminal route starts a spec', () => {
  test('started: the folder of the worktree is printed, and wozka shell spec-export-orders opens its sandbox', async () => {
    const at = await specAt();
    const { code, out, err } = await at.wozka('start', REPO, 'export-orders');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out.split('\n')[0]).toBe(at.folder);
    expect(out).toContain('wozka shell spec-export-orders');
    expect(out).toContain('wozka spec hand-off export-orders');
    expect(findTicket(at.store, SPEC)?.stage).toBe('spec');
    expect(findWorktree(at.store, SPEC)).toMatchObject({ repo: REPO, branch: BRANCH, base: 'main', ownBranch: true, state: 'ready' });
    expect(readFileSync(join(at.folder, 'README.md'), 'utf8')).toBe('example\n');
    // Made, and stopped.
    const box = findSandbox(at.store, SPEC, 'work')!.name;
    expect(await at.driver.list()).toEqual([{ name: box, running: false }]);

    const env = { HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, PATH: `${dirname(at.sbx.program)}:/usr/bin:/bin`, TERM: 'dumb', PS1: '$ ' };
    const open = inTerminal([process.execPath, '--no-env-file', MAIN, 'shell', 'spec-export-orders'], '/', env);
    await open.until('Leave it with: exit');
    open.type('pwd > where; echo $STAND_IN_BOX >> where; exit');
    expect((await open.ended).code).toBe(0);
    expect(readFileSync(join(at.folder, 'where'), 'utf8')).toBe(`${at.folder}\n${box}\n`);
  });

  test('with --json: the ticket, its branch and its folder', async () => {
    const at = await specAt();
    const { code, out } = await at.wozka('start', REPO, 'export-orders', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ repo: REPO, ticket: SPEC.key, branch: BRANCH, folder: at.folder });
  });

  test('name in use: the command exits with an error and makes nothing, also for the name of a ticket that ended', async () => {
    const at = await started();
    const before = await at.driver.list();
    for (const name of ['export-orders', 'Export-Orders']) {
      const { code, out, err } = await at.wozka('start', REPO, name);
      expect({ code, out }).toEqual({ code: 1, out: '' });
      expect(err).toContain('Pick another name');
    }
    expect(await at.driver.list()).toEqual(before);

    const old: Ref = { tracker: REPO, key: 'spec-old-orders' };
    recordTicket(at.store, old);
    moveTicket(at.store, old, 'triage', 'ended');
    const { code, err } = await at.wozka('start', REPO, 'old-orders');
    expect(code).toBe(1);
    expect(err).toContain('has a ticket spec-old-orders already');
    expect(findTicket(at.store, old)?.stage).toBe('ended');
    expect(findWorktree(at.store, old)).toBeUndefined();
    expect(existsSync(join(at.layout.worktrees, REPO, 'spec-old-orders'))).toBe(false);
  });

  test('a repo not configured: the command exits with an error and makes nothing', async () => {
    const at = await specAt();
    const { code, out, err } = await at.wozka('start', 'github.com/acme/backoffice', 'export-orders');
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain('github.com/acme/backoffice is not a project of the machine configuration');
    expect(findTicket(at.store, { tracker: 'github.com/acme/backoffice', key: SPEC.key })).toBeUndefined();
    expect(existsSync(at.layout.repos)).toBe(false);
  });

  test('a sandbox that cannot be made: no worktree is left, and the ticket has ended', async () => {
    const at = await specAt({ sbx: { break: 'create' } });
    const { code, out, err } = await at.wozka('start', REPO, 'export-orders');
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain('The spec export-orders was not started');
    expect(findTicket(at.store, SPEC)?.stage).toBe('ended');
    expect(findWorktree(at.store, SPEC)).toBeUndefined();
    expect(findSandbox(at.store, SPEC, 'work')).toBeUndefined();
    expect(existsSync(at.folder)).toBe(false);
    expect(await Clone.reader(at.layout, REPO).git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`], { accept: [0, 1] })).toMatchObject({ code: 1 });
  });
});

describe('the terminal route hands a spec over', () => {
  test('handed over: the files are committed as the author, the check passes, and a handed-over event waits for wozka watch', async () => {
    const at = await started();
    at.write(COMPLETE);
    const { code, out, err } = await at.wozka('hand-off', 'export-orders');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, FIRST]);
    const head = await at.head();
    expect(await at.file(head, `${CHANGE}/tasks.md`)).toBe(COMPLETE[`${CHANGE}/tasks.md`]!);
    expect((await new Git(Clone.reader(at.layout, REPO).dir).text(['log', '-1', '--format=%an <%ae>', head])).trim()).toBe('Ana <ana@acme.example>');
    expect(findSpec(at.store, SPEC)).toEqual({ repo: REPO, branch: BRANCH, ownBranch: false, pushedCommit: head, change: 'export-orders', thenWorkflow: 'story-build', closed: false, byDeveloper: true });
    expect(at.handedOver()).toEqual([expect.objectContaining({ tracker: REPO, ticket: SPEC, thread: SPEC.key, state: 'new', via: 'terminal', commit: head, actor: null })]);
    expect(out).toContain(`the change export-orders, at commit ${head.slice(0, 12)}`);
    // Nothing reached GitHub but the fetch of the base branch.
    expect(at.gitHub.requests.filter(request => !request.includes('git-upload-pack') && !request.includes('/info/refs'))).toEqual([]);
  });

  test('with --json: the change, the commit, and whether wozka watch runs', async () => {
    const at = await started();
    at.write(COMPLETE);
    const { code, out } = await at.wozka('hand-off', `${REPO}/export-orders`, '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ repo: REPO, ticket: SPEC.key, change: 'export-orders', commit: await at.head(), committed: true, again: false, watching: false });
  });

  test('escape: a file outside the spec is named, and nothing is committed', async () => {
    const at = await started();
    at.write({ ...COMPLETE, '.github/workflows/ci.yaml': 'on: push\n' });
    const { code, out, err } = await at.wozka('hand-off', 'export-orders');
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain('outside it:\n  .github/workflows/ci.yaml\nNothing was committed');
    expect(err).not.toContain('tasks.md');
    expect(await at.log()).toEqual([FIRST]);
    expect(at.handedOver()).toEqual([]);
    expect(findSpec(at.store, SPEC)).toBeUndefined();

    // Control: without that file the spec is committed.
    rmSync(join(at.folder, '.github'), { recursive: true });
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, FIRST]);
    expect(at.handedOver()).toHaveLength(1);
  });

  test('escape: a link in the spec to a file of the home folder is named, and nothing is committed', async () => {
    const at = await started();
    const home = tempDir();
    writeFileSync(join(home, 'secret.txt'), 'only for this machine\n');
    at.write(COMPLETE);
    symlinkSync(join(home, 'secret.txt'), join(at.folder, CHANGE, 'notes.md'));
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(`links or no plain files:\n  ${CHANGE}/notes.md\nNothing was committed`);
    expect(await at.log()).toEqual([FIRST]);
    expect(at.handedOver()).toEqual([]);

    // The same for a second name of that file, and for a link in the place of a folder.
    rmSync(join(at.folder, CHANGE, 'notes.md'));
    linkSync(join(home, 'secret.txt'), join(at.folder, CHANGE, 'notes.md'));
    symlinkSync(home, join(at.folder, CHANGE, 'more'));
    const second = await at.wozka('hand-off', 'export-orders');
    expect(second.code).toBe(1);
    expect(second.err).toContain(`  ${CHANGE}/more\n  ${CHANGE}/notes.md\n`);
    expect(await at.log()).toEqual([FIRST]);

    // Control: a real file is committed.
    rmSync(join(at.folder, CHANGE, 'notes.md'));
    rmSync(join(at.folder, CHANGE, 'more'));
    writeFileSync(join(at.folder, CHANGE, 'notes.md'), 'Notes of the developer\n');
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(await at.file(await at.head(), `${CHANGE}/notes.md`)).toBe('Notes of the developer\n');
  });

  test('escape: a changed .git file is named, left as it is, and nothing is committed', async () => {
    const at = await started();
    const gitFile = join(at.folder, '.git');
    const made = readFileSync(gitFile, 'utf8');
    at.write(COMPLETE);
    writeFileSync(gitFile, 'gitdir: /planted\n');
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(`The file ${gitFile} is not as the factory made it`);
    expect(err).toContain('Nothing was committed');
    expect(readFileSync(gitFile, 'utf8')).toBe('gitdir: /planted\n');
    writeFileSync(gitFile, made);
    expect(await at.log()).toEqual([FIRST]);
    expect(at.handedOver()).toEqual([]);

    // Control: with the file as the factory made it, the spec is committed.
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, FIRST]);
  });

  test('a failed check: the commit is kept, no event is recorded, and the command says what is missing', async () => {
    const at = await started();
    at.write({ [`${CHANGE}/proposal.md`]: COMPLETE[`${CHANGE}/proposal.md`]! });
    const { code, out, err } = await at.wozka('hand-off', 'export-orders');
    expect({ code, out }).toEqual({ code: 1, out: '' });
    expect(err).toContain('Spec export-orders cannot be built yet:\n  - The change has no `tasks.md`.');
    expect(err).toContain('What was committed stays on the branch');
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, FIRST]);
    expect(at.handedOver()).toEqual([]);
    expect(findSpec(at.store, SPEC)).toBeUndefined();

    // Fixed: checked again, and handed over.
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, HAND_OFF_MESSAGE, FIRST]);
    expect(at.handedOver()).toHaveLength(1);
  });

  test('a commit made by hand in the worktree that changes code: the check names its files, and nothing is handed over', async () => {
    const at = await started();
    at.write({ 'src/export.ts': 'export {};\n' });
    const git = new Git(Clone.reader(at.layout, REPO).worktreeData(at.folder)!, { worktree: at.folder });
    await git.text(['add', 'src/export.ts']);
    await git.text(['commit', '--quiet', '--message', 'Add the export'], { author: { name: 'Ana', email: 'ana@acme.example' } });
    at.write(COMPLETE);
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('The branch also changes files outside openspec/: src/export.ts.');
    expect(at.handedOver()).toEqual([]);
    expect(findSpec(at.store, SPEC)).toBeUndefined();
  });

  test('handed over again after a failed build: what changed since is committed, checked again with no open task needed, and a new event is recorded', async () => {
    const at = await started();
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    const first = await at.head();
    const [handed] = at.handedOver();
    finishEvent(at.store, handed!.id);
    runOf(at)();

    // The build ticked every task before it failed: that is no problem now.
    at.write({ [`${CHANGE}/tasks.md`]: '- [x] 1.1 Write the export, as CSV\n' });
    await Bun.sleep(5);
    const { code, out } = await at.wozka('hand-off', 'export-orders', '--json');
    expect(code).toBe(0);
    const second = await at.head();
    expect(second).not.toBe(first);
    expect(JSON.parse(out)).toMatchObject({ commit: second, committed: true, again: true, change: 'export-orders' });
    expect(await at.log()).toEqual([HAND_OFF_MESSAGE, HAND_OFF_MESSAGE, FIRST]);
    expect(findSpec(at.store, SPEC)).toMatchObject({ pushedCommit: second, change: 'export-orders', byDeveloper: true });
    expect(at.handedOver().map(({ state, commit }) => [state, commit])).toEqual([['done', first], ['new', second]]);

    // Nothing new to commit: only the event.
    await Bun.sleep(5);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0, out: expect.stringContaining('Nothing new was to commit') });
    expect(findSpec(at.store, SPEC)?.pushedCommit).toBe(second);
    expect(at.handedOver()).toHaveLength(3);
  });

  test('escape: handed over again with a spec the first check refuses: the commit is kept, nothing is handed over, and the problems are said', async () => {
    const at = await started();
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    const first = await at.head();
    finishEvent(at.store, at.handedOver()[0]!.id);
    runOf(at)();

    rmSync(join(at.folder, CHANGE, 'proposal.md'));
    at.write({ 'openspec/changes/import-orders/proposal.md': '# Proposal\n', [`${CHANGE}/data.txt`]: 'x'.repeat(2 * 1024 * 1024) });
    const refused = await at.wozka('hand-off', 'export-orders');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('cannot be built yet');
    expect(refused.err).toContain('2 changes');
    expect(refused.err).toContain('What was committed stays on the branch.');
    const kept = await at.head();
    expect(kept).not.toBe(first);
    expect(findSpec(at.store, SPEC)?.pushedCommit).toBe(first);
    expect(at.handedOver().map(({ state }) => state)).toEqual(['done']);

    // A spec that is now some other change is refused too.
    rmSync(join(at.folder, 'openspec/changes/import-orders'), { recursive: true });
    rmSync(join(at.folder, CHANGE), { recursive: true });
    at.write({ 'openspec/changes/import-orders/proposal.md': '# Proposal\n', 'openspec/changes/import-orders/tasks.md': '- [ ] 1.1 Import\n' });
    const other = await at.wozka('hand-off', 'export-orders');
    expect(other.code).toBe(1);
    expect(other.err).toContain('The spec is now the change import-orders, and was export-orders.');
    expect(at.handedOver().map(({ state }) => state)).toEqual(['done']);

    // Control: fixed, it is handed over.
    rmSync(join(at.folder, 'openspec/changes/import-orders'), { recursive: true });
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(findSpec(at.store, SPEC)?.pushedCommit).toBe(await at.head());
    expect(at.handedOver().map(({ state }) => state)).toEqual(['done', 'new']);
  });

  test('a file that only looks changed is not named, and not committed', async () => {
    const at = await started({ raw: { '.gitattributes': '*.txt text\n', 'windows.txt': 'a\r\nb\r\n' } });
    at.write({ ...COMPLETE, 'windows.txt': 'a\r\nb\r\n' });
    // Git shows it as changed as soon as it has to look.
    expect(await new Git(Clone.reader(at.layout, REPO).worktreeData(at.folder)!, { worktree: at.folder }).text(['status', '--porcelain'])).toContain('windows.txt');
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    const names = await new Git(Clone.reader(at.layout, REPO).dir).text(['show', '--format=', '--name-only', await at.head()]);
    expect(names.trim().split('\n').sort()).toEqual(Object.keys(COMPLETE).sort());
  });

  test('handed over again after a build that failed part way: only the files under openspec/ are committed, and the build\'s files stay', async () => {
    const at = await started();
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    const first = await at.head();
    finishEvent(at.store, at.handedOver()[0]!.id);
    runOf(at)();

    // The failed build left its code, which no commit took.
    at.write({ 'src/orders.ts': 'export const orders = [];\n', [`${CHANGE}/tasks.md`]: '- [ ] 1.1 Write the export, as CSV\n' });
    const { code, out, err } = await at.wozka('hand-off', 'export-orders');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('stay in the worktree for the build:\n  src/orders.ts');
    const second = await at.head();
    expect(second).not.toBe(first);
    expect((await new Git(Clone.reader(at.layout, REPO).dir).text(['show', '--format=', '--name-only', second])).trim()).toBe(`${CHANGE}/tasks.md`);
    expect(readFileSync(join(at.folder, 'src/orders.ts'), 'utf8')).toBe('export const orders = [];\n');
    expect(at.handedOver().map(({ state, commit }) => [state, commit])).toEqual([['done', first], ['new', second]]);

    // Escape: a link under openspec/ is still refused then.
    symlinkSync('/etc/hosts', join(at.folder, CHANGE, 'hosts.md'));
    const linked = await at.wozka('hand-off', 'export-orders');
    expect(linked.code).toBe(1);
    expect(linked.err).toContain(`links or no plain files:\n  ${CHANGE}/hosts.md`);
    expect(await at.head()).toBe(second);
  });

  test('the code pull request is open: the command refuses and says to comment on the pull request instead', async () => {
    const at = await started();
    recordThread(at.store, { tracker: REPO, key: '7' }, SPEC, 'pull-request', '2026-12-01T10:00:00Z');
    at.write(COMPLETE);
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(`has its code pull request already: https://${REPO}/pull/7. Comment on it to ask for a change. Nothing was committed.`);
    expect(await at.log()).toEqual([FIRST]);
    expect(at.handedOver()).toEqual([]);
  });

  test('wozka watch is not running: the command says that the build starts when it runs; control: it says when it runs', async () => {
    const at = await started();
    at.write(COMPLETE);
    expect((await at.wozka('hand-off', 'export-orders')).out).toContain('wozka watch is not running: the build starts when it runs.');
    const unlock = tryLock(at.layout.watchLock)!;
    try {
      at.write({ [`${CHANGE}/design.md`]: '# Design\n' });
      const { code, out } = await at.wozka('hand-off', 'export-orders');
      expect(code).toBe(0);
      expect(out).toContain('wozka watch runs, and starts its build.');
    } finally {
      unlock();
    }
  });

  test('refused while a run is active, committing nothing; control: once it ended', async () => {
    const at = await started();
    at.write(COMPLETE);
    const end = runOf(at);
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(`A run of ticket ${REPO}/${SPEC.key} is active`);
    expect(await at.log()).toEqual([FIRST]);
    end();
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
  });

  test('refused without an author in the machine configuration, committing nothing', async () => {
    const at = await started({ author: false });
    at.write(COMPLETE);
    const { code, err } = await at.wozka('hand-off', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('The factory has no author for its commits');
    expect(await at.log()).toEqual([FIRST]);
    expect(at.handedOver()).toEqual([]);
  });

  test('a spec the factory does not have', async () => {
    const at = await started();
    expect(await at.wozka('hand-off', 'import-orders')).toMatchObject({ code: 1, err: expect.stringContaining('The factory has no open spec import-orders') });
  });
});

describe('a terminal spec is dropped', () => {
  test('dropped before it was handed over: the ticket ends, its worktree, sandbox and local branch are gone, and GitHub is not asked', async () => {
    const at = await started();
    at.write(COMPLETE);
    const { code, out, err } = await at.wozka('drop', 'export-orders');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain('Spec export-orders was dropped');
    expect(findTicket(at.store, SPEC)?.stage).toBe('ended');
    expect(findWorktree(at.store, SPEC)).toBeUndefined();
    expect(existsSync(at.folder)).toBe(false);
    expect(await at.driver.list()).toEqual([]);
    expect(await Clone.reader(at.layout, REPO).git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`], { accept: [0, 1] })).toMatchObject({ code: 1 });
    expect(at.gitHub.requests.filter(request => request.startsWith('DELETE'))).toEqual([]);
    expect(at.forgotten).toEqual([]);
    // Ended: its name is not used again, and it cannot be dropped twice.
    expect(await at.wozka('drop', 'export-orders')).toMatchObject({ code: 1 });
    expect(await at.wozka('start', REPO, 'export-orders')).toMatchObject({ code: 1 });
  });

  test('after a failed build that pushed its branch: the branch is deleted on GitHub, and Archon forgets its folder', async () => {
    const at = await started();
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    const head = await at.head();
    await Clone.use(at.layout, REPO, { remote: () => ({ url: at.gitHub.url, lfsUrl: at.gitHub.lfsUrl, protocol: 'http' }), tokens: async () => TOKEN }, clone => clone.push(head, BRANCH));
    expect(await at.onGitHub(BRANCH)).toBe(true);
    runOf(at)();
    const { code, out } = await at.wozka('drop', 'export-orders', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ repo: REPO, ticket: SPEC.key, result: 'ended', branch: 'deleted' });
    expect(await at.onGitHub(BRANCH)).toBe(false);
    expect(await at.onGitHub('main')).toBe(true);
    expect(at.forgotten).toEqual([at.folder]);
    expect(findSpec(at.store, SPEC)?.closed).toBe(true);
    expect(at.handedOver().map(({ state }) => state)).toEqual(['done']);
  });

  test('pull request open: the command refuses and says to close the pull request instead', async () => {
    const at = await started();
    recordThread(at.store, { tracker: REPO, key: '7' }, SPEC, 'pull-request', '2026-12-01T10:00:00Z');
    const { code, err } = await at.wozka('drop', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('Close the pull request to end the spec. Nothing was removed.');
    expect(findTicket(at.store, SPEC)?.stage).toBe('spec');
    expect(existsSync(at.folder)).toBe(true);
  });

  test('refused while a run is active; control: once it ended', async () => {
    const at = await started();
    const end = runOf(at);
    const { code, err } = await at.wozka('drop', 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('is active');
    expect(existsSync(at.folder)).toBe(true);
    expect(findTicket(at.store, SPEC)?.stage).toBe('spec');
    end();
    expect(await at.wozka('drop', 'export-orders')).toMatchObject({ code: 0 });
    expect(existsSync(at.folder)).toBe(false);
  });
});

describe('the docs', () => {
  test('the commands in docs/stories.md: every `wozka spec` command shown exists, with the arguments of its usage', async () => {
    const doc = readFileSync(join(import.meta.dir, '..', 'docs', 'stories.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## A spec you wrote yourself'), doc.indexOf("## The OpenSpec CLI's version"));
    const shown = [...section.matchAll(/^wozka spec (.+)$/gm)].map(([, rest]) => rest!.trim().split(/\s+/));
    const usages = [...section.matchAll(/`wozka spec ([a-z-]+)((?: <[a-z]+>)*)`/g)].map(([, action, args]) => [action!, ...args!.trim().split(' ').filter(Boolean)]);
    expect(shown.map(([action]) => action)).toEqual(['start', 'hand-off', 'drop']);
    expect(usages).toEqual([['start', '<repo>', '<name>'], ['hand-off', '<name>'], ['drop', '<name>']]);
    const lines: string[] = [];
    const help = (await runCli(['help', 'spec'], { manifest: exampleManifest(), env: { PATH: '', WOZKA_HOME: tempDir() }, out: line => lines.push(line), err: () => {} }, [specCommand()]), lines.join('\n'));
    for (const [action, ...args] of usages) {
      // The help lists the action with exactly these arguments.
      expect(help).toMatch(new RegExp(`^ {2}${action} ${args.join(' ')} {2,}\\S`, 'm'));
      // Each example gives as many arguments as the usage names.
      expect(shown.find(([shownAction]) => shownAction === action)!.length - 1).toBe(args.length);
    }
  });
});

// Spec required-tickets, "Linking an existing issue" and "A spec from the terminal".
describe('a spec from the terminal and Jira', () => {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });
  const AUTHOR_LINES = 'author:\n  name: Ana\n  email: ana@acme.example\n';
  const REQUIRED = '    tickets: { required: true, type: Task }\n';
  /** The webshop in a project with the Jira project PLAT, which holds PLAT-7. `more` are lines of its entry. */
  async function withJira(more = '') {
    const jira = await standInJira({ site: SITE });
    stops.push(jira.stop);
    const at = await specAt({ jira });
    writeConfig(at.layout.config, jiraConfig(more) + AUTHOR_LINES);
    const issue = jira.act.create({ project: 'PLAT', key: 'PLAT-7', by: 'bob', summary: 'Export orders' });
    return { ...at, jira, issue };
  }
  const nothingMade = async (at: SpecAt) => {
    // A worktree belongs to a ticket that is recorded.
    expect(findTicket(at.store, SPEC)).toBeUndefined();
    expect(existsSync(at.folder)).toBe(false);
    expect(await at.driver.list()).toEqual([]);
  };

  test('--ticket: linked, no issue is created, and the command prints its key; its commit names it', async () => {
    const at = await withJira(REQUIRED);
    const { code, out, err } = await at.wozka('start', REPO, 'export-orders', '--ticket', 'plat-7');
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toContain(`https://${SITE}/browse/PLAT-7`);
    expect(linkedIssueOf(at.store, SPEC)).toEqual({ site: SITE, issueId: at.issue.id, key: 'PLAT-7' });
    expect(at.jira.issues).toHaveLength(1);
    expect(at.jira.writes()).toEqual([]);
    at.write(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(await at.file(await at.head(), 'openspec/changes/export-orders/tasks.md')).toContain('Write the export');
    const git = new Git(Clone.reader(at.layout, REPO).worktreeData(at.folder)!, { worktree: at.folder });
    expect((await git.text(['log', '-1', '--format=%B'])).trimEnd().split('\n')).toEqual([HAND_OFF_MESSAGE, '', 'Ticket: PLAT-7']);
  });

  test('escape: no sandbox can start: no issue is left behind in Jira, however often it is tried; control: one that can creates one', async () => {
    const at = await withJira(REQUIRED);
    at.sbx.change({ claudeSignIn: false });
    for (const name of ['one', 'two']) expect((await at.wozka('start', REPO, name)).err).toContain('Nobody is signed in to Claude');
    expect(at.jira.issues).toHaveLength(1);
    await nothingMade(at);
    at.sbx.change({ claudeSignIn: true });
    expect((await at.wozka('start', REPO, 'export-orders')).code).toBe(0);
    expect(at.jira.issues).toHaveLength(2);
  });

  test('stopped while sbx is checked: nothing is recorded, and no issue is created', async () => {
    const at = await withJira(REQUIRED);
    const before = process.listenerCount('SIGINT');
    const starting = at.wozka('start', REPO, 'export-orders');
    while (process.listenerCount('SIGINT') === before) await Bun.sleep(1);
    process.emit('SIGINT');
    expect(await starting).toMatchObject({ code: 1, err: expect.stringContaining('was stopped. Nothing was made') });
    expect(at.jira.issues).toHaveLength(1);
    await nothingMade(at);
  });

  test('--ticket works in a project that does not require tickets, and --json names the issue', async () => {
    const at = await withJira();
    const { code, out } = await at.wozka('start', REPO, 'export-orders', '--ticket', 'PLAT-7', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ repo: REPO, ticket: SPEC.key, branch: BRANCH, folder: at.folder, issue: 'PLAT-7' });
  });

  test('a key that Jira does not show, one of another project, and one that moved there: an error, and nothing is made; control: PLAT-7 is linked', async () => {
    const at = await withJira(REQUIRED);
    at.jira.act.create({ project: 'SHOP', key: 'SHOP-4', by: 'bob' });
    const moved = at.jira.act.create({ project: 'PLAT', key: 'PLAT-8', by: 'bob' });
    at.jira.act.moveProject(moved.id, 'SHOP', 'bob');
    for (const [key, why] of [['PLAT-999', 'shows no issue PLAT-999'], ['SHOP-4', 'is not of the Jira project PLAT'], ['PLAT-8', 'PLAT-8 is now SHOP-']] as const) {
      const { code, err } = await at.wozka('start', REPO, 'export-orders', '--ticket', key);
      expect(code).toBe(1);
      expect(err).toContain(why);
      await nothingMade(at);
    }
    expect(at.jira.writes()).toEqual([]);
    expect(await at.wozka('start', REPO, 'export-orders', '--ticket', 'PLAT-7')).toMatchObject({ code: 0 });
  });

  test('an issue that is worked on, as a ticket or linked to another spec: an error that names the work, and nothing is made; control: once that has ended it is linked', async () => {
    const at = await withJira();
    const own: Ref = { tracker: SITE, key: 'PLAT-7' };
    at.store.transaction(db => {
      recordTicketIn(db, own);
      recordJiraTicketIn(db, own, { issueId: at.issue.id, repo: REPO });
    });
    const start = (name: string) => at.wozka('start', REPO, name, '--ticket', 'PLAT-7');
    const ticket = await start('export-orders');
    expect(ticket.code).toBe(1);
    expect(ticket.err).toContain(`PLAT-7 is worked on already, by ticket PLAT-7 of ${SITE}`);
    await nothingMade(at);
    moveTicket(at.store, own, 'triage', 'ended');
    expect(await start('export-orders')).toMatchObject({ code: 0 });
    const linked = await start('other');
    expect(linked.code).toBe(1);
    expect(linked.err).toContain(`PLAT-7 is worked on already, by ticket ${SPEC.key} of ${REPO}`);
    expect(findTicket(at.store, { tracker: REPO, key: SPEC.key.replace('export-orders', 'other') })).toBeUndefined();
    moveTicket(at.store, SPEC, 'spec', 'ended');
    expect(await start('other')).toMatchObject({ code: 0 });
  });

  test('a repo whose project has no tracker, a text that is no key, and --ticket with another action', async () => {
    const at = await specAt();
    const none = await at.wozka('start', REPO, 'export-orders', '--ticket', 'PLAT-7');
    expect(none.code).toBe(1);
    expect(none.err).toContain('has no Jira tracker');
    await nothingMade(at);
    expect(await at.wozka('start', REPO, 'export-orders', '--ticket', 'seven')).toMatchObject({ code: 2 });
    expect(await at.wozka('hand-off', 'export-orders', '--ticket', 'PLAT-7')).toMatchObject({ code: 2 });
  });

  test('without --ticket in a project that requires tickets: an issue is created and its key printed; control: without the requirement none is', async () => {
    const at = await withJira(REQUIRED);
    const { code, out } = await at.wozka('start', REPO, 'export-orders');
    expect(code).toBe(0);
    const made = at.jira.issues.find(({ key }) => key !== 'PLAT-7')!;
    expect(made.summary).toBe('export-orders');
    expect(out).toContain(`https://${SITE}/browse/${made.key}`);
    expect(linkedIssueOf(at.store, SPEC)?.key).toBe(made.key);
    writeConfig(at.layout.config, jiraConfig() + AUTHOR_LINES);
    expect(await at.wozka('start', REPO, 'other')).toMatchObject({ code: 0 });
    expect(at.jira.issues).toHaveLength(2);
  });

  test('a field is missing: named, nothing is made, and the same name can be used once it is corrected', async () => {
    const at = await withJira(REQUIRED);
    at.jira.projects.get('PLAT')!.types.find(({ name }) => name === 'Task')!.fields.push({ id: 'customfield_10011', name: 'Team', required: true, hasDefault: false });
    const { code, err } = await at.wozka('start', REPO, 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('tickets.fields.customfield_10011');
    await nothingMade(at);
    writeConfig(at.layout.config, jiraConfig('    tickets: { required: true, type: Task, fields: { customfield_10011: Shop } }\n') + AUTHOR_LINES);
    expect(await at.wozka('start', REPO, 'export-orders')).toMatchObject({ code: 0 });
  });

  test('no answer after Jira created it: the same command again finds the issue, and starts the spec with it', async () => {
    const at = await withJira(REQUIRED);
    at.jira.intercept = async (request, body) => {
      if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/issue')) return undefined;
      const { fields } = JSON.parse(body) as { fields: { summary: string; description: unknown } };
      at.jira.act.create({ project: 'PLAT', by: 'ana', summary: fields.summary, description: fields.description });
      return new Response('nothing readable', { status: 502 });
    };
    const { code, err } = await at.wozka('start', REPO, 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain('Run the same command again later');
    expect(claimOf(at.store, SPEC)).toBeDefined();
    expect(findWorktree(at.store, SPEC)).toBeUndefined();
    at.jira.intercept = undefined;
    expect(await at.wozka('start', REPO, 'export-orders')).toMatchObject({ code: 0 });
    expect(at.jira.issues).toHaveLength(2);
    expect(findWorktree(at.store, SPEC)?.state).toBe('ready');
    // And then its name is in use, as that of any spec.
    expect(await at.wozka('start', REPO, 'export-orders')).toMatchObject({ code: 1 });
  });
});

describe('in a superproject', () => {
  afterEach(stopSuperproject);
  const EXPORT: Ref = { tracker: PLATFORM, key: 'spec-export-orders' };

  /** `wozka spec` in this process for a superproject with two listed submodules. */
  async function inSuperproject() {
    const at = await superprojectAtGitHub({ opened: false });
    at.config([API, 'github.com/acme/platform-app'], 'author:\n  name: Ana\n  email: ana@acme.example\n');
    const { remote, tokens, address, driver } = at.options;
    const command = specCommand({ remote, tokens, address, driver, engine: { forget: async () => [] } });
    const wozka = async (...args: string[]) => {
      const [out, err]: [string[], string[]] = [[], []];
      const context = { manifest: exampleManifest(), env: { PATH: '', WOZKA_HOME: at.layout.home }, out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
      const code = await runCli(['spec', ...args], context, [command]);
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    return { ...at, wozka, put: (files: Record<string, string>) => at.write(files, EXPORT) };
  }
  const start = async (at: Awaited<ReturnType<typeof inSuperproject>>) => expect(await at.wozka('start', PLATFORM, 'export-orders')).toMatchObject({ code: 0 });
  const handedOver = (at: Awaited<ReturnType<typeof inSuperproject>>) => eventsOf(at.store, EXPORT).filter(({ kind }) => kind === 'handed-over');

  test('started: the folder it prints holds the code of the listed submodules', async () => {
    const at = await inSuperproject();
    const { code, out } = await at.wozka('start', PLATFORM, 'export-orders');
    expect(code).toBe(0);
    const folder = out.split('\n')[0]!;
    expect(readFileSync(join(folder, 'libs/api/src/api.ts'), 'utf8')).toBe('latest\n');
    expect(existsSync(join(folder, 'services/app/app.ts'))).toBe(true);
    expect(worktreesOf(at.store, EXPORT).map(({ path }) => path)).toEqual(['', 'libs/api', 'services/app']);
  });

  test("a submodule's repo: nothing is made, and its superproject is named", async () => {
    const at = await inSuperproject();
    const { code, err } = await at.wozka('start', API, 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(`wozka spec start ${PLATFORM} export-orders`);
    expect(findTicket(at.store, { tracker: API, key: 'spec-export-orders' })).toBeUndefined();
    expect(findTicket(at.store, EXPORT)).toBeUndefined();
  });

  test('a submodule without a token that is private: nothing is made, and it is named', async () => {
    const at = await inSuperproject();
    at.without.add(API);
    const { code, err } = await at.wozka('start', PLATFORM, 'export-orders');
    expect(code).toBe(1);
    expect(err).toContain(API);
    expect(findTicket(at.store, EXPORT)).toBeUndefined();
  });

  test('escape: a change in a submodule is named and nothing is handed over; control: without it the spec is handed over', async () => {
    const at = await inSuperproject();
    await start(at);
    at.put({ ...COMPLETE, 'libs/api/orders.ts': 'mine\n' });
    const refused = await at.wozka('hand-off', 'export-orders');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('libs/api/orders.ts');
    expect(handedOver(at)).toEqual([]);
    at.put({ 'libs/api/orders.ts': 'one\ntwo\nthree\n' });
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    expect(handedOver(at)).toHaveLength(1);
  });

  test('escape: a commit made by hand in a submodule is named, and nothing is handed over', async () => {
    const at = await inSuperproject();
    await start(at);
    at.put({ ...COMPLETE, 'libs/api/orders.ts': 'mine\n' });
    const git = at.git('libs/api', EXPORT);
    await git.text(['commit', '--quiet', '-am', 'by hand'], { author: { name: 'Ana', email: 'ana@acme.example' } });
    const refused = await at.wozka('hand-off', 'export-orders');
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('libs/api/orders.ts');
    expect(handedOver(at)).toEqual([]);
  });

  test('handed over again after a failed build: what the build left in a submodule stays there for the next one', async () => {
    const at = await inSuperproject();
    await start(at);
    at.put(COMPLETE);
    expect(await at.wozka('hand-off', 'export-orders')).toMatchObject({ code: 0 });
    finishEvent(at.store, handedOver(at)[0]!.id);
    at.put({ 'libs/api/orders.ts': 'half\n', [`${CHANGE}/proposal.md`]: '# Proposal\n\nExport the orders as CSV.\n' });
    const again = await at.wozka('hand-off', 'export-orders');
    expect(again).toMatchObject({ code: 0, out: expect.stringContaining('libs/api/orders.ts') });
    expect(await at.git('libs/api', EXPORT).text(['status', '--porcelain'])).toBe(' M orders.ts\n');
    expect(handedOver(at)).toHaveLength(2);
  });

  test('dropped: the worktree of each repo and its local branch are gone', async () => {
    const at = await inSuperproject();
    await start(at);
    expect(await at.wozka('drop', 'export-orders')).toMatchObject({ code: 0 });
    expect(worktreesOf(at.store, EXPORT)).toEqual([]);
    expect(existsSync(at.folder('', EXPORT))).toBe(false);
    for (const repo of [PLATFORM, API]) expect(await at.clone(repo).text(['for-each-ref', 'refs/heads/'])).toBe('');
  });
});
