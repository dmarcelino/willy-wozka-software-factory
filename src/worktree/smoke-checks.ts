import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { carelessGit, Git, gitEnvironment, initRepo } from '../git.ts';
import { layoutOf } from '../layout.ts';
import { Outgoing } from '../outgoing/text.ts';
import { callRunGit, reposOf, writeRunGit } from '../run-git.ts';
import type { SmokeCheck } from '../smoke-test.ts';
import { openStore } from '../state/store.ts';
import { recordTicket } from '../state/tickets.ts';
import { Clone, type Remote } from './clone.ts';
import { commitWorktree, type CommitOptions, type CommitResult } from './commit.ts';
import { newBranch } from './names.ts';
import { pushWorktree } from './push.ts';
import { ensureWorktree, removeWorktree, updateWorktree, type WorktreeOptions } from './worktrees.ts';

// Both do what an agent could do in its worktree, and then use the worktree as the factory does. They
// need no sandbox: what is tested is the git of this machine, which no release brings along.

const REPO = 'github.com/example/smoke-test';
const TICKET = { tracker: REPO, key: '1' };
const TITLE = 'Smoke test';
const AUTHOR = { name: 'wozka', email: 'wozka@example.invalid' };

export const hostGit: SmokeCheck = {
  name: 'host git',
  timeoutMs: 120_000,
  async run({ scratch, signal }) {
    const place = join(scratch, 'host-git');
    const traps = new Traps(join(place, 'traps'));
    const upstream = await Upstream.make(join(place, 'upstream'), { '.gitattributes': '*.txt filter=planted\n', 'file.txt': 'one\n' });
    const planted = await traps.repo(
      {
        'core.hooksPath': traps.hooks('reference-transaction'),
        'core.fsmonitor': traps.program('monitor'),
        'core.sshCommand': traps.program('SSH command'),
        'diff.external': traps.program('diff program'),
        'filter.planted.clean': traps.program('filter'),
        'filter.planted.smudge': traps.program('filter'),
      },
      // As long as the file in the worktree, or git sees the change without reading it through the filter.
      { 'file.txt': 'old\n' }
    );
    // Git looks into a repo in the folder of a submodule, when it is at the commit that is recorded for it.
    const inside = await traps.repo({ 'filter.planted.clean': traps.program('submodule filter') }, { '.gitattributes': '*.txt filter=planted\n', 'file.txt': 'one\n' }, 'submodule');
    await upstream.addSubmodule('lib', inside);

    const { options, close } = factoryIn(place, () => ({ url: upstream.url, lfsUrl: `${upstream.url}/lfs`, protocol: 'file' }), signal);
    try {
      const { folder } = await ensureWorktree(options, TICKET, { repo: REPO, title: TITLE });
      writeFileSync(join(folder, '.git'), `gitdir: ${planted}\n`);

      const commit = ['-c', 'user.name=wozka', '-c', 'user.email=wozka@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'example'];
      for (const args of [['status'], ['diff'], commit, ['ls-remote', 'ssh://git.example.invalid/x']]) await carelessGit(folder, args);
      traps.assertAllRan(['hook', 'monitor', 'SSH command', 'diff program', 'filter']);

      // The git of the system with what Archon passes on. It follows the .git file, so only these two are stopped.
      traps.reset();
      for (const args of [['status'], commit]) await carelessGit(folder, args, gitEnvironment());
      traps.assertNoneRan("plain git with Archon's settings", ['hook', 'monitor']);

      // What Archon calls in a run.
      traps.reset();
      writeFileSync(join(folder, 'example.txt'), 'new\n');
      await assertRunGit(options, traps, join(place, 'run-git'), folder, REPO);
      rmSync(join(folder, 'example.txt'));

      traps.reset();
      await upstream.commit({ 'file.txt': 'two\n' });
      const use = async () => {
        await update(options, folder, 'file.txt', 'two\n');
        writeFileSync(join(folder, 'new.txt'), 'new\n');
        mkdirSync(join(folder, '.wozka', 'out'), { recursive: true });
        writeFileSync(join(folder, '.wozka', 'out', 'text.md'), 'For a step of the factory\n');
        await commitOf(options, ['new.txt']);
        cpSync(dirname(inside), join(folder, 'lib'), { recursive: true });
        writeFileSync(join(folder, 'lib', 'file.txt'), 'two\n');
        const refusal = await commitAll(options).then(({ result }) => result, (error: Error) => error.message);
        if (!refusal.includes('Submodules')) throw new Error(`A commit with a repo in the folder of a submodule was not refused: ${refusal}`);
        await remove(options, folder);
      };
      const failure = await use().then(() => undefined, (error: Error) => error);
      // First, because a program that ran is also what can make the rest fail.
      traps.assertNoneRan('the git of the factory');
      if (failure !== undefined) throw failure;

      // Last, because it changes the repo: this is what a commit of everything would have run.
      cpSync(dirname(inside), join(place, 'upstream', 'lib'), { recursive: true });
      writeFileSync(join(place, 'upstream', 'lib', 'file.txt'), 'two\n');
      await carelessGit(join(place, 'upstream'), ['add', '--all']);
      traps.assertAllRan(['submodule filter']);
    } finally {
      close();
    }
    await superproject(join(scratch, 'superproject'), signal);
  },
};

/** Calls the git of a run in the folder of a worktree. It starts nothing that was planted, and answers as the factory's own git does. */
async function assertRunGit(options: WorktreeOptions, traps: Traps, place: string, folder: string, repo: string): Promise<void> {
  const own = await writeRunGit(place, reposOf(options, TICKET));
  const calls = [['status', '--porcelain', '--ignore-submodules=none'], ['diff'], ['rev-parse', '--absolute-git-dir', 'HEAD']];
  const answers = [];
  for (const args of calls) answers.push({ args, ...(await callRunGit(own, folder, args)) });
  traps.assertNoneRan('the git of a run');
  const git = Clone.reader(options.layout, repo, options).worktree(folder);
  const expected = [];
  for (const args of calls) expected.push(await git.text(args));
  traps.assertNoneRan('the git of the factory');
  for (const [i, { args, code, stdout, stderr }] of answers.entries()) {
    if (code !== 0 || stdout !== expected[i]) throw new Error(`The git of a run gave another answer to git ${args[0]} than the factory's own: ${stdout}${stderr}`);
  }
}

const PART = 'github.com/example/part';
const OTHER = 'github.com/example/other';

/** The same for a ticket with a worktree in the folder of a submodule, and with a submodule that is not listed. */
async function superproject(place: string, signal: AbortSignal): Promise<void> {
  const traps = new Traps(join(place, 'traps'));
  const files = { '.gitattributes': '*.txt filter=planted\n', 'file.txt': 'one\n' };
  // At the commit that is recorded for both submodules, or git does not look into it.
  const planted = await traps.repo({ 'filter.planted.clean': traps.program('nested filter'), 'core.fsmonitor': traps.program('nested monitor') }, files);
  const part = await Upstream.make(join(place, 'part'), files);
  const upstream = await Upstream.make(join(place, 'upstream'), {
    'file.txt': 'one\n', '.gitmodules': ['lib', 'other'].map((name, i) => `[submodule "${name}"]\n\tpath = ${name}\n\turl = https://${[PART, OTHER][i]}.git\n`).join(''),
  });
  for (const name of ['lib', 'other']) await upstream.addSubmodule(name, planted);
  const plant = (folder: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.git'), `gitdir: ${planted}\n`);
    writeFileSync(join(folder, '.gitattributes'), files['.gitattributes']);
    writeFileSync(join(folder, 'file.txt'), 'two\n');
  };
  const look = ['status', '--porcelain', '--ignore-submodules=none'];

  // First, that git runs them when nothing keeps it from looking into the folder.
  for (const name of ['lib', 'other']) {
    traps.reset();
    plant(join(place, 'upstream', name));
    await carelessGit(join(place, 'upstream'), look);
    traps.assertAllRan(['nested filter', 'nested monitor']);
    rmSync(join(place, 'upstream', name), { recursive: true });
  }

  const remote = (repo: string): Remote => {
    const { url } = repo === PART ? part : upstream;
    return { url, lfsUrl: `${url}/lfs`, protocol: 'file' };
  };
  const { options, close } = factoryIn(place, remote, signal);
  try {
    const { folder } = await ensureWorktree(options, TICKET, { repo: REPO, title: TITLE, submodules: [{ repo: PART, readOnly: false }] });
    traps.reset();
    for (const name of ['lib', 'other']) plant(join(folder, name));
    await carelessGit(folder, look, gitEnvironment());
    traps.assertNoneRan("plain git with Archon's settings, in a superproject");
    await assertRunGit(options, traps, join(place, 'run-git'), folder, REPO);
    await assertRunGit(options, traps, join(place, 'run-git-lib'), join(folder, 'lib'), PART);

    const use = async () => {
      const refusal = await commitAll(options).then(({ result }) => result, (error: Error) => error.message);
      if (!refusal.includes('other')) throw new Error(`A commit with a repo in the folder of a submodule that is not listed was not refused: ${refusal}`);
      rmSync(join(folder, 'other'), { recursive: true });
      mkdirSync(join(folder, 'other'));
      const { commits = [] } = { commits: undefined, ...(await commitAll(options)) };
      if (commits.map(({ repo }) => repo).join() !== PART) throw new Error(`A commit of a change in a submodule should be in ${PART} alone. It is in: ${commits.map(({ repo }) => repo).join(', ') || 'none'}`);
      await remove(options, folder);
    };
    const failure = await use().then(() => undefined, (error: Error) => error);
    traps.assertNoneRan('the git of the factory, in a superproject');
    if (failure !== undefined) throw failure;
  } finally {
    close();
  }
}

export const gitLfs: SmokeCheck = {
  name: 'Git LFS',
  timeoutMs: 120_000,
  applies: ({ gitLfs }) => gitLfs !== undefined,
  async run({ scratch, signal, gitLfs }) {
    const place = join(scratch, 'lfs');
    const traps = new Traps(join(place, 'traps'));
    const server = lfsServer();
    try {
      const files = (content: string) => ({ 'file.bin': server.pointerTo(content) });
      const upstream = await Upstream.make(join(place, 'upstream'), {
        // Not `filter=lfs` here: the pointers are committed as they are.
        ...files('real one'),
        '.lfsconfig': `[lfs]\n\turl = ${server.planted}\n\tpushurl = ${server.planted}\n\tfetchexclude = *\n\tstandalonetransferagent = planted\n[lfs "customtransfer.planted"]\n\tpath = ${traps.file('transfer program')}\n`,
      });
      await upstream.commit({ '.gitattributes': '*.bin filter=lfs -text\n' });
      const planted = await traps.repo({
        'filter.lfs.clean': traps.program('filter'),
        'filter.lfs.smudge': traps.program('filter'),
        'lfs.url': server.planted,
      });

      const { options, close } = factoryIn(place, () => ({ url: upstream.url, lfsUrl: server.own, protocol: 'file' }), signal, gitLfs);
      try {
        const { folder } = await ensureWorktree(options, TICKET, { repo: REPO, title: TITLE });
        assertContent(folder, 'file.bin', 'real one');
        writeFileSync(join(folder, '.git'), `gitdir: ${planted}\n`);
        await carelessGit(folder, ['add', 'file.bin']);
        traps.assertAllRan(['filter']);

        traps.reset();
        await upstream.commit(files('real two'));
        await update(options, folder, 'file.bin', 'real two');
        // Without the file in the clone, git-lfs has to ask for it, with the .lfsconfig file in sight.
        await Clone.use(options.layout, REPO, options, async clone => {
          rmSync(join(clone.dir, 'lfs'), { recursive: true });
          rmSync(join(folder, 'file.bin'));
          await clone.worktree(folder).text(['checkout', '--', 'file.bin'], { network: true });
        });
        assertContent(folder, 'file.bin', 'real two');

        writeFileSync(join(folder, 'new.bin'), 'made here');
        await commitOf(options, ['new.bin']);
        const { result } = await pushWorktree({ ...options, ciOf: () => ({ accepted: new Set(), project: REPO, environmentWaits: async () => 'hidden' }) }, TICKET, []);
        if (result !== 'pushed') throw new Error(`A push ended as ${result}`);
        if (!server.has('made here')) throw new Error('The file of a commit was not uploaded before the push');
        // Once more with the .lfsconfig file in sight, which a push from the clone does not see.
        const sha256 = createHash('sha256').update('made here').digest('hex');
        await Clone.use(options.layout, REPO, options, clone => clone.worktree(folder).lfs(['push', '--object-id', server.own, sha256], { network: true }));
        await remove(options, folder);
        traps.assertNoneRan('the git of the factory');
      } finally {
        close();
      }
      if (server.plantedRequests() > 0) throw new Error('Git LFS connected to an address named in the repo or worktree');
    } finally {
      await server.stop();
    }
  },
};

const commitAll = (options: CommitOptions): Promise<CommitResult> => commitWorktree(options, TICKET, { author: AUTHOR, message: Outgoing.message('Example'), secrets: [] });

/** Commits, and compares what is in the commit. */
async function commitOf(options: CommitOptions, expected: readonly string[]): Promise<void> {
  const made = await commitAll(options);
  if (made.result !== 'committed') throw new Error(`A commit ended as ${made.result}`);
  const names = await Clone.reader(options.layout, REPO, options).git.text(['diff-tree', '-r', '--no-commit-id', '--name-only', '--ignore-submodules=all', made.commit]);
  if (names.trim() !== expected.join('\n')) throw new Error(`A commit should hold ${expected.join(', ')}. It holds:\n${names}`);
}

async function update(options: WorktreeOptions, folder: string, name: string, content: string): Promise<void> {
  const { result } = await updateWorktree(options, TICKET, AUTHOR);
  if (result !== 'updated') throw new Error(`Updating a worktree ended as ${result}`);
  assertContent(folder, name, content);
}

async function remove(options: WorktreeOptions, folder: string): Promise<void> {
  await removeWorktree(options, TICKET);
  if (existsSync(folder)) throw new Error('A worktree was still there after it was removed');
}

function assertContent(folder: string, name: string, expected: string): void {
  const content = readFileSync(join(folder, name), 'utf8');
  if (content !== expected) throw new Error(`The worktree should hold "${expected.trim()}" in ${name}. It holds:\n${content}`);
}

/** A factory of its own for the check, with one ticket. */
function factoryIn(place: string, remote: (repo: string) => Remote, signal: AbortSignal, gitLfs?: string) {
  const layout = layoutOf(join(place, 'factory'));
  mkdirSync(layout.home, { recursive: true });
  const store = openStore(layout);
  recordTicket(store, TICKET);
  const options: CommitOptions & WorktreeOptions = { layout, store, signal, gitLfs, remote, onStep: undefined };
  return { options, close: () => store.close() };
}

/** A repo in the place of one on GitHub. */
export class Upstream {
  readonly url: string;

  private constructor(private readonly dir: string) {
    this.url = `file://${encodeURI(dir)}`;
  }

  static async make(dir: string, files: Record<string, string>): Promise<Upstream> {
    mkdirSync(dir, { recursive: true });
    await initRepo(dir);
    const upstream = new Upstream(dir);
    await upstream.commit(files);
    return upstream;
  }

  /** The files go in as they are, without a filter. */
  async commit(files: Record<string, string>): Promise<void> {
    const git = new Git(join(this.dir, '.git'), { worktree: this.dir });
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(this.dir, name)), { recursive: true });
      writeFileSync(join(this.dir, name), content);
      const id = (await git.text(['hash-object', '-w', '--no-filters', join(this.dir, name)])).trim();
      await git.text(['update-index', '--add', '--cacheinfo', `100644,${id},${name}`]);
    }
    await git.text(['commit', '--quiet', '-m', 'example'], { author: AUTHOR });
  }

  /** A submodule in this folder, at the latest commit of a repo. */
  async addSubmodule(name: string, repo: string): Promise<void> {
    const git = new Git(join(this.dir, '.git'), { worktree: this.dir });
    const id = (await new Git(repo).text(['rev-parse', 'HEAD'])).trim();
    await git.text(['update-index', '--add', '--cacheinfo', `160000,${id},${name}`]);
    await git.text(['commit', '--quiet', '-m', 'example'], { author: AUTHOR });
  }
}

/** Programs that leave a mark when something runs them. */
class Traps {
  private readonly marks: string;
  private readonly names = new Set<string>();

  constructor(private readonly dir: string) {
    this.marks = join(dir, 'marks');
    mkdirSync(this.marks, { recursive: true });
  }

  file(name: string): string {
    this.names.add(name);
    const file = join(this.dir, name.replaceAll(' ', '-'));
    // A filter has to hand the file on. Another program that waits for input would wait for ever.
    writeFileSync(file, `#!/bin/sh\n: > ${quoted(join(this.marks, name))}\n${name.endsWith('filter') ? 'cat' : ''}\n`, { mode: 0o755 });
    return file;
  }

  /** As a command for a setting that git gives to a shell. Not started directly: macOS takes a moment to look at each new program. */
  program(name: string): string {
    return `/bin/sh ${quoted(this.file(name))}`;
  }

  hooks(hook: string): string {
    const folder = join(this.dir, 'hooks');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, hook), `#!/bin/sh\nexec ${this.program('hook')} < /dev/null\n`, { mode: 0o755 });
    return folder;
  }

  /** A repo with these settings. Returns its git folder. */
  async repo(settings: Record<string, string>, files: Record<string, string> = {}, name = 'repo'): Promise<string> {
    const dir = join(this.dir, name);
    await Upstream.make(dir, { 'other.txt': 'other\n', ...files });
    const git = new Git(join(dir, '.git'));
    // On the branch the factory expects, or it stops before anything planted can run.
    await git.text(['branch', '-m', newBranch(TICKET.key, TITLE)]);
    for (const [key, value] of Object.entries(settings)) await git.text(['config', key, value]);
    return join(dir, '.git');
  }

  assertAllRan(names: Iterable<string> = this.names): void {
    const ran = readdirSync(this.marks);
    const missing = [...names].filter(name => !ran.includes(name));
    if (missing.length > 0) throw new Error(`Plain git did not run what was planted (${missing.join(', ')}), so nothing was tested`);
  }

  assertNoneRan(who: string, names: Iterable<string> = this.names): void {
    const ran = readdirSync(this.marks).filter(name => [...names].includes(name));
    if (ran.length > 0) throw new Error(`In a worktree an agent had changed, ${who} ran what was planted: ${ran.join(', ')}`);
  }

  reset(): void {
    for (const name of readdirSync(this.marks)) rmSync(join(this.marks, name));
  }
}

/** Serves LFS files under one address, and counts what comes in under another. */
function lfsServer() {
  const files = new Map<string, string>();
  let planted = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { origin, pathname } = new URL(request.url);
      if (pathname.startsWith('/planted')) planted++;
      if (request.method === 'PUT') {
        files.set(pathname.slice('/file/'.length), await request.text());
        return new Response();
      }
      if (pathname.startsWith('/file/')) return new Response(files.get(pathname.slice('/file/'.length)));
      const { operation, objects } = (await request.json()) as { operation: string; objects: { oid: string; size: number }[] };
      const answer = objects.map(({ oid, size }) => ({ oid, size, authenticated: true, actions: { [operation]: { href: `${origin}/file/${oid}` } } }));
      return Response.json({ transfer: 'basic', objects: answer }, { headers: { 'content-type': 'application/vnd.git-lfs+json' } });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  return {
    own: `${origin}/own`,
    planted: `${origin}/planted`,
    plantedRequests: () => planted,
    has: (content: string) => [...files.values()].includes(content),
    /** Adds a file, and returns what git keeps in its place. */
    pointerTo(content: string): string {
      const oid = createHash('sha256').update(content).digest('hex');
      files.set(oid, content);
      return `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${Buffer.byteLength(content)}\n`;
    },
    stop: () => server.stop(true),
  };
}

const quoted = (path: string): string => `'${path.replaceAll("'", `'\\''`)}'`;
