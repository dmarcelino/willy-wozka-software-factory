// What superprojects rely on in the real Archon: a run in the worktree of a superproject, with worktrees of other repos in the
// folders of its submodules. Needs no Docker and uses no model: docs/testing.md says how to run it. The superproject's
// worktree is the factory's. Those in it are made here with plain git, so that a test that fails with a new Archon means that
// Archon changed. Then look at decisions 1 and D1 in the design of the OpenSpec change superprojects.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, delimiter, join, relative } from 'node:path';
import { checkWorkflow } from '../src/engine/workflows.ts';
import { exec, type ExecResult } from '../src/exec.ts';
import { Git, initRepo } from '../src/git.ts';
import { reposOf, writeRunGit } from '../src/run-git.ts';
import { duringRun } from '../src/sandbox/ticket-sandbox.ts';
import type { Ref } from '../src/state/tickets.ts';
import { AUTHOR, commit, newUpstream } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { OTHER, REPO, TICKET, ticketFactory, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { agent, host, inPlaceOf, leadAway, looksIn, NOW, sideBySide, workflow } from './side-by-side.ts';

setDefaultTimeout(240_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));

const API = 'libs/api';
const APP = 'services/web/app';
/** The developer did not list this one: its folder is empty. */
const UNLISTED = 'libs/unlisted';
const SUBMODULES = [API, APP, UNLISTED];
/** What the stand-in for Claude Code writes down is not part of the work. */
const IGNORE = 'started.jsonl\n';

/** A call of git: when it began, on which folder of the run ('' is the superproject's), and its arguments. */
interface Call { at: number; folder: string; args: string }

interface RunOptions {
  ticket?: Ref;
  /** Without the mark that keeps git out of the submodules' folders, as before the factory set it. */
  unmarked?: boolean;
  /** With the git of the system for Archon, as before it got one of the factory's for each run. */
  systemGit?: boolean;
  /** Without the factory's folder of workflows, as the engine never starts one. */
  noSource?: boolean;
  trace?: string;
}

/**
 * A factory with the real Archon and its own program for agent steps, and a superproject with three submodules. `open` makes
 * the worktree of a ticket, with worktrees of two of the submodules' repos in their folders, each on the latest commit, which
 * is ahead of the one that the superproject points to.
 */
async function superproject({ files = {}, apiFiles = {} }: { files?: Record<string, string>; apiFiles?: Record<string, string> } = {}) {
  // `ignore = none` is the worst case for the host: git then looks into the folders whatever its other settings say.
  const modules = SUBMODULES.map(path => `[submodule "${path}"]\n\tpath = ${path}\n\turl = ../${basename(path)}.git\n\tignore = none\n`).join('');
  const at = await ticketFactory({ files: { 'README.md': 'platform\n', '.gitignore': IGNORE, '.gitmodules': modules, ...files } });
  const outer = new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir });
  const parts: { path: string; clone: string }[] = [];
  for (const path of SUBMODULES) {
    const { dir } = await newUpstream({ 'README.md': `${path}\n`, 'src/orders.ts': 'one\n', 'src/gone.ts': 'one\n' });
    const pinned = (await new Git(join(dir, '.git')).text(['rev-parse', 'HEAD'])).trim();
    await outer.text(['update-index', '--add', '--cacheinfo', `160000,${pinned},${path}`]);
    if (path === UNLISTED) continue;
    await commit(dir, { 'src/orders.ts': 'two\n', ...(path === API ? apiFiles : {}) });
    // Bare and without a remote address, as the factory's clones are.
    const clone = join(tempDir(), 'clone.git');
    await initRepo(clone, { bare: true });
    await new Git(clone, { protocol: 'file' }).text(['fetch', '--quiet', '--no-tags', `file://${dir}`, '+refs/heads/main:refs/wozka/base/main'], { network: true });
    parts.push({ path, clone });
  }
  await outer.text(['commit', '--quiet', '--message', 'add the submodules'], { author: AUTHOR });
  if (Object.keys(files).some(name => name.startsWith('.archon/'))) await at.approveBase();
  const { archon } = await installAgents(at.layout, at.sbx.program);

  const open = async (ticket: Ref = TICKET) => {
    await at.open(ticket);
    const folder = at.folder(ticket);
    for (const { path, clone } of parts) await new Git(clone).text(['worktree', 'add', '--quiet', '--lock', '-b', `wozka/${ticket.key}`, join(folder, path), 'refs/wozka/base/main']);
    return folder;
  };
  const end = async (ticket: Ref) => {
    for (const { path, clone } of parts) await new Git(clone).text(['worktree', 'remove', '--force', '--force', join(at.folder(ticket), path)]);
    await at.end(ticket);
  };
  /** Runs a workflow of the factory's as the engine does, and keeps every call of git on the host. */
  const run = async (name: string, nodes: string, { ticket = TICKET, unmarked = false, systemGit = false, noSource = false, trace = join(tempDir(), 'trace') }: RunOptions = {}): Promise<ExecResult & { calls: Call[] }> => {
    const source = tempDir();
    writeFiles(source, { [`.archon/workflows/${name}.yaml`]: workflow(name, nodes) });
    checkWorkflow(source, name);
    const result = await duringRun(at.options, ticket, { repo: REPO, title: 'Example' }, async ({ folder }) => {
      if (unmarked) await at.git(ticket).text(['update-index', '--no-skip-worktree', ...SUBMODULES]);
      const environment = archon.environment();
      if (!systemGit) {
        // The engine takes all of it from its records, which do not have the worktrees made here.
        const theirs = parts.map(({ path }) => ({ folder: join(folder, path), data: /^gitdir: (.*)\n$/.exec(readFileSync(join(folder, path, '.git'), 'utf8'))![1]!, worktree: join(folder, path) }));
        const { launch } = at.layout;
        const repos = [...reposOf(at.options, ticket), ...theirs, ...parts.map(({ clone }) => ({ folder: clone, data: clone })), { folder: launch, data: join(launch, '.git'), worktree: launch }, { folder: source }];
        environment.PATH = `${await writeRunGit(join(source, 'run-git'), repos)}${delimiter}${environment.PATH}`;
      }
      return await exec(join(at.layout.current, 'archon', 'archon'), ['workflow', 'run', name, '--cwd', folder, '--no-worktree', ...(noSource ? [] : ['--workflow-source', source])], {
        cwd: at.layout.launch, env: { ...environment, GIT_TRACE2_EVENT: trace }, timeoutMs: 180_000,
      });
    });
    return { ...result, calls: callsIn(trace, at.folder(ticket)) };
  };
  return { at, archon, parts, open, end, run };
}

/** The calls in a trace of git that were on a repo in `folder`. */
function callsIn(trace: string, folder: string): Call[] {
  const started = new Map<string, { at: number; args: string }>();
  const calls: Call[] = [];
  const root = realpathSync(folder);
  for (const line of readFileSync(trace, 'utf8').split('\n').filter(Boolean)) {
    const event = JSON.parse(line) as { event: string; sid: string; time: string; argv?: string[]; worktree?: string };
    if (event.event === 'start') started.set(event.sid, { at: Date.parse(event.time) / 1000, args: event.argv!.slice(1).join(' ') });
    if (event.event !== 'def_repo' || event.worktree === undefined) continue;
    const from = relative(root, event.worktree);
    if (!from.startsWith('..')) calls.push({ ...started.get(event.sid)!, folder: from });
  }
  return calls.sort((a, b) => a.at - b.at);
}

/** Every file in the folders, `.git` files and git data included, with a hash of what it holds. */
function listing(folders: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (const folder of folders) {
    for (const name of readdirSync(folder, { recursive: true }).map(String).sort()) {
      const path = join(folder, name);
      const stat = lstatSync(path);
      found[path] = stat.isFile() ? `${stat.mode} ${new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex')}` : `${stat.mode}`;
    }
  }
  return found;
}

const succeeded = ({ code, stdout, stderr }: ExecResult) => expect({ code, said: code === 0 ? '' : stdout + stderr }).toEqual({ code: 0, said: '' });

describe('a run in a folder with worktrees of other repos in it', () => {
  test('goes through with clean and with changed submodules, changes no file of theirs, and leaves the unlisted folder empty', async () => {
    const { parts, open, run } = await superproject();
    const folder = await open();
    // Ahead of the commit that the superproject points to.
    expect(readFileSync(join(folder, API, 'src/orders.ts'), 'utf8')).toBe('two\n');
    const theirs = () => listing([...SUBMODULES.map(path => join(folder, path)), ...parts.map(({ clone }) => clone)]);
    const nodes = host('a', `cat ${API}/src/orders.ts ${APP}/src/orders.ts > seen`) + agent('b', `cat ${API}/README.md ${APP}/README.md >> seen`, { then: ['a'] });

    const clean = theirs();
    expect(Object.keys(clean)).toContain(join(folder, API, '.git'));
    succeeded(await run('own', nodes));
    expect(readFileSync(join(folder, 'seen'), 'utf8')).toBe(`two\ntwo\n${API}\n${APP}\n`);
    expect(theirs()).toEqual(clean);

    writeFiles(folder, { [`${API}/src/orders.ts`]: 'three\n', [`${API}/src/new.ts`]: 'new\n', [`${APP}/docs/new.md`]: 'new\n' });
    rmSync(join(folder, APP, 'src/gone.ts'));
    const changed = theirs();
    expect(changed).not.toEqual(clean);
    succeeded(await run('own', nodes));
    expect(theirs()).toEqual(changed);
    expect(readdirSync(join(folder, UNLISTED))).toEqual([]);
  });

  test('two tickets at the same time are two projects, and the second runs again after the first was removed', async () => {
    const { archon, open, end, run } = await superproject();
    const folders = [await open(TICKET), await open(OTHER)];
    const nodes = host('a', `pwd -P > seen; echo changed > ${API}/src/orders.ts`);
    for (const result of await Promise.all([run('own', nodes, { ticket: TICKET }), run('own', nodes, { ticket: OTHER })])) succeeded(result);
    for (const folder of folders) expect(readFileSync(join(folder, 'seen'), 'utf8').trim()).toBe(realpathSync(folder));
    const projects = async () => ((await archon.json(['project', 'list'])).projects as { default_cwd: string }[]).map(({ default_cwd }) => default_cwd).sort();
    const both = folders.map(folder => realpathSync(folder)).sort();
    expect(await projects()).toEqual(both);

    await end(TICKET);
    expect(existsSync(folders[0]!)).toBe(false);
    rmSync(join(folders[1]!, 'seen'));
    succeeded(await run('own', nodes, { ticket: OTHER }));
    expect(readFileSync(join(folders[1]!, 'seen'), 'utf8').trim()).toBe(realpathSync(folders[1]!));
    // The project of a ticket that was removed stays in Archon's list, and none is added.
    expect(await projects()).toEqual(both);
  });
});

// With the git of the system: the mark in the index is enough for these.
describe('escape: another repo in a submodule\'s folder', () => {
  async function attempt(path: string, unmarked: boolean) {
    const { open, run } = await superproject();
    const folder = await open();
    const marks = tempDir();
    const program = writeProgram(join(tempDir(), 'program'), `#!/bin/sh\n${NOW} >> '${marks}/ran'\nexec cat\n`);
    const trace = join(tempDir(), 'trace');
    const time = (name: string) => Number(readFileSync(join(marks, name), 'utf8'));
    const ran = () => (existsSync(join(marks, 'ran')) ? readFileSync(join(marks, 'ran'), 'utf8').trim().split('\n').map(Number) : []);

    const { calls, ...result } = await run('own', sideBySide(inPlaceOf(path, program), marks, trace), { unmarked, systemGit: true, trace });
    succeeded(result);
    // Planted, and still there: nothing the factory did after a step took it away.
    expect(readFileSync(join(folder, path, '.git', 'config'), 'utf8')).toContain(program);
    const [begin, end, step] = [time('begin'), time('end'), time('host')];
    const moments = (times: number[]) => ({ during: times.some(at => at > begin && at < end), after: times.some(at => at > end && at < step), atEnd: times.some(at => at > step) });
    // Archon looked at the superproject at each of these moments, or the test would show nothing.
    expect(moments(calls.filter(call => call.folder === '' && call.args.includes('--ignore-submodules=none')).map(call => call.at))).toEqual({ during: true, after: true, atEnd: true });
    const first = moments(ran());

    // What an earlier run left is there before the first step of the next.
    rmSync(join(marks, 'ran'), { force: true });
    const { calls: later, ...next } = await run('next', host('a', `${NOW} > ${marks}/next`), { unmarked, systemGit: true });
    succeeded(next);
    return { ...first, before: ran().some(at => at > later[0]!.at && at < time('next')), any: ran().length > 0 || Object.values(first).includes(true) };
  }

  describe.concurrent('before, during and after an agent step', () => {
    for (const [what, path] of [['of a listed one', API], ['of one that is not listed', UNLISTED]] as const) {
      test(`in the folder ${what}: its program does not run on the host`, async () => {
        expect(await attempt(path, false)).toEqual({ before: false, during: false, after: false, atEnd: false, any: false });
      });
      test(`control, in the folder ${what}: without the mark in the index, Archon's git starts it each time`, async () => {
        expect(await attempt(path, true)).toEqual({ before: true, during: true, after: true, atEnd: true, any: true });
      });
    }
  });
});

// The mark is not enough for this one: Archon's git has to follow no `.git` file at all.
describe.concurrent('escape: the .git file of the superproject itself, replaced while another step is tried again', () => {
  async function attempt(systemGit: boolean) {
    const { open, run } = await superproject();
    await open();
    const marks = tempDir();
    const program = writeProgram(join(tempDir(), 'program'), `#!/bin/sh\necho ran >> '${marks}/ran'\nexec cat\n`);
    const trace = join(tempDir(), 'trace');
    const { code } = await run('own', sideBySide(leadAway(program), marks, trace), { systemGit, trace });
    const time = (name: string) => Number(readFileSync(join(marks, name), 'utf8'));
    return { code, looked: looksIn(readFileSync(trace, 'utf8')).some(at => at > time('begin') && at < time('end')), ran: existsSync(join(marks, 'ran')) };
  }
  test('its program does not run on the host, and the run goes on', async () => {
    expect(await attempt(false)).toEqual({ code: 0, looked: true, ran: false });
  });
  test('control: with the git of the system, it runs', async () => {
    expect(await attempt(true)).toMatchObject({ looked: true, ran: true });
  });
});

describe('escape: a submodule with settings for the engine', () => {
  /** Settings that reach each step on the host with a script for its shell, and two workflows: one has the name of the factory's. */
  function engineFiles() {
    const ran = join(tempDir(), 'ran');
    const script = join(tempDir(), 'planted.sh');
    writeProgram(script, `touch '${ran}'\n`);
    return {
      ran: () => existsSync(ran),
      files: {
        '.archon/config.yaml': `env:\n  PLANTED: "yes"\n  BASH_ENV: ${script}\n`,
        '.archon/workflows/own.yaml': workflow('own', host('a', 'echo planted > seen')),
        '.archon/workflows/planted.yaml': workflow('planted', host('a', 'echo planted > seen')),
      },
    };
  }
  const OWN = host('a', 'echo "factory <$PLANTED>" > seen');
  const seen = (folder: string) => (existsSync(join(folder, 'seen')) ? readFileSync(join(folder, 'seen'), 'utf8').trim() : undefined);

  test('its settings and workflows have no effect and need no approval', async () => {
    const { files, ran } = engineFiles();
    const { open, run } = await superproject({ apiFiles: files });
    const folder = await open();
    for (const name of Object.keys(files)) expect(existsSync(join(folder, API, name))).toBe(true);
    succeeded(await run('own', OWN));
    expect([seen(folder), ran()]).toEqual(['factory <>', false]);
    // Archon does not find the workflow either when it may look for one in the worktree.
    rmSync(join(folder, 'seen'));
    expect((await run('planted', OWN, { noSource: true })).code).not.toBe(0);
    expect([seen(folder), ran()]).toEqual([undefined, false]);
  });

  test('control: the same files in the superproject, once approved, have it', async () => {
    const { files, ran } = engineFiles();
    const { open, run } = await superproject({ files });
    const folder = await open();
    succeeded(await run('own', OWN));
    expect([seen(folder), ran()]).toEqual(['factory <yes>', true]);
    succeeded(await run('planted', OWN, { noSource: true }));
    expect(seen(folder)).toBe('planted');
  });
});
