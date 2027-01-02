import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { Git, GitError, initRepo, type Lfs, NETWORK_LIMIT_MS } from '../git.ts';
import { credentialStore } from '../credentials/store.ts';
import type { FolderEntry } from '../github/api.ts';
import { notValid, storedTokens, type Tokens } from '../github/token.ts';
import type { Layout } from '../layout.ts';
import { waitForLock } from '../lock.ts';
import { visibleName } from '../visible.ts';
import { checkedRepo, cloneFolder, ticketBranch } from './names.ts';
import { Told } from '../told.ts';

/** Where a repo and its LFS files come from. */
export interface Remote {
  url: string;
  lfsUrl: string;
  /** Only tests use another than HTTPS. */
  protocol?: 'file' | 'http';
}

export function onGitHub(repo: string): Remote {
  const url = `https://${checkedRepo(repo)}.git`;
  return { url, lfsUrl: `${url}/info/lfs` };
}

export const INSTALL_LFS = 'https://git-lfs.com';

/** The branches of a repo on its server. */
export interface RemoteBranches {
  /** The default branch, unless the repo is empty. */
  main: string | undefined;
  names: string[];
  /** The latest commit of each. */
  commits: ReadonlyMap<string, string>;
}

export type FileKind = 'file' | 'link' | 'submodule';

/** The files of one commit, read from the git data and not from a worktree. */
export interface RepoFiles {
  names: ReadonlyMap<string, FileKind>;
  /** The content of a file of at most `limit` bytes. Throws for a link, a larger file, and what is no UTF-8. */
  read(name: string, limit: number): Promise<string>;
}

export interface CloneOptions {
  remote?: ((repo: string) => Remote) | undefined;
  /** The user's git-lfs, by its full path. */
  gitLfs?: string | undefined;
  /** Where the GitHub token of a repo comes from. By default the credential store of the developer. */
  tokens?: Tokens | undefined;
  signal?: AbortSignal | undefined;
  /** How long to wait for another that uses the clone. */
  waitMs?: number | undefined;
}

/** A file of a commit that cannot be read as text. `why` goes on after its name, such as `is a link`. */
export class FileUnusable extends Error {
  constructor(name: string, repo: string, readonly why: string) {
    super(`${name} in ${repo} ${why}`);
  }
}

/** The server answers, and has no commit by that id any more. */
export class CommitGone extends Error {}

/**
 * The factory's own clone of a repo. It is bare, and it has no remote: the address goes along with each
 * call. With one in its configuration, Archon would take all worktrees for one project, at the folder of
 * the first ticket, and refuse every run once that worktree is gone. A test with the real Archon shows it.
 */
export class Clone {
  readonly git: Git;
  private readonly remote: Remote;

  private constructor(
    layout: Pick<Layout, 'credentials'>,
    readonly repo: string,
    readonly dir: string,
    { remote = onGitHub, gitLfs, tokens, signal }: CloneOptions
  ) {
    this.remote = remote(repo);
    const lfs: Lfs | undefined = gitLfs === undefined ? undefined : { program: gitLfs, url: this.remote.lfsUrl };
    const { url, protocol } = this.remote;
    // A token that the developer stored is only for GitHub, also when a test uses another server.
    const from = tokens ?? (url === onGitHub(repo).url ? storedTokens(credentialStore(layout)) : undefined);
    this.git = new Git(dir, { lfs, signal, protocol, signIn: from && { url, token: () => from(repo), refused: notValid(repo) } });
  }

  /** Does `work` while nothing else of the factory uses the clone. Makes the clone when there is none. */
  static async use<T>(layout: Pick<Layout, 'repos' | 'credentials'>, repo: string, options: CloneOptions, work: (clone: Clone) => Promise<T>): Promise<T> {
    const dir = cloneFolder(layout, repo);
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    const unlock = await waitForLock(`${dir}.lock`, `another ticket in ${repo}`, options.waitMs ?? NETWORK_LIMIT_MS, options.signal);
    try {
      // Doing this again on a clone that is there, complete or not, changes nothing.
      await initRepo(dir, { bare: true });
      return await work(new Clone(layout, repo, dir, options));
    } finally {
      unlock();
    }
  }

  /** The clone for reading what was fetched, also while another call uses it. Throws when there is none. */
  static reader(layout: Pick<Layout, 'repos' | 'credentials'>, repo: string, options: CloneOptions = {}): Clone {
    const dir = cloneFolder(layout, repo);
    if (!existsSync(dir)) throw new Error(`The factory has no clone of ${repo}`);
    return new Clone(layout, repo, dir, options);
  }

  /** The files of a commit. */
  async files(commit: string): Promise<RepoFiles> {
    const names = new Map<string, FileKind>();
    for (const line of (await this.git.text(['ls-tree', '-r', '-z', commit])).split('\0')) {
      const [, mode, name] = /^(\d+) \w+ [0-9a-f]+\t([\s\S]+)$/.exec(line) ?? [];
      if (mode !== undefined) names.set(name!, kindOf(mode));
    }
    return {
      names,
      read: async (name, limit) => {
        const object = `${commit}:${name}`;
        if (names.get(name) !== 'file') throw new FileUnusable(name, this.repo, names.get(name) === 'link' ? 'is a link' : 'is not a file');
        const size = Number(await this.git.text(['cat-file', '-s', object], { exactNames: true }));
        if (size > limit) throw new FileUnusable(name, this.repo, `is larger than ${limit % 1024 === 0 ? `${limit / 1024} KB` : `${limit / 1000} kB`}`);
        const text = await this.git.text(['cat-file', 'blob', object], { exactNames: true });
        // Otherwise two contents could look the same.
        if (text.includes('\uFFFD') || Buffer.byteLength(text) !== size) throw new FileUnusable(name, this.repo, 'is not text in UTF-8');
        return text;
      },
    };
  }

  /**
   * What is in the root of a commit. With `folder`, the name of a folder in the root, every file in there and in the
   * folders below it. Names are full ones.
   */
  async entries(commit: string, folder?: string): Promise<{ name: string; kind: FileKind | 'folder' }[]> {
    const lines = (await this.git.text(['ls-tree', '-z', ...(folder === undefined ? [commit] : ['-r', commit, '--', `${folder}/`])])).split('\0');
    return lines.flatMap(line => {
      const [, mode, name] = /^(\d+) \w+ [0-9a-f]+\t([\s\S]+)$/.exec(line) ?? [];
      return mode === undefined ? [] : [{ name: name!, kind: mode === '040000' ? 'folder' as const : kindOf(mode) }];
    });
  }

  /** What is at a path of a commit, by the name of each entry, as GitHub's API tells it: `none` is there, or something `other` than a folder. */
  async folder(commit: string, path: string): Promise<FolderEntry[] | 'none' | 'other'> {
    const [own] = await this.listed(commit, path);
    if (own === undefined) return 'none';
    return own.type === 'dir' ? await this.listed(commit, `${path}/`) : 'other';
  }

  /** The entry of a path, or with a `/` at its end those of the folder. */
  async listed(commit: string, path: string): Promise<FolderEntry[]> {
    return (await this.git.text(['ls-tree', '-z', '-l', '--full-tree', commit, '--', path])).split('\0').flatMap(line => {
      const [, mode, sha, size, name] = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(line) ?? [];
      if (mode === undefined) return [];
      const kind = kindOf(mode);
      return [{ name: name!.slice(name!.lastIndexOf('/') + 1), type: mode === '040000' ? 'dir' : kind === 'link' ? 'symlink' : kind, size: size === '-' ? 0 : Number(size), sha: sha! }];
    });
  }

  /** The content of a file by its hash, or undefined when it is no text in UTF-8. */
  async textOf(sha: string): Promise<string | undefined> {
    const size = Number(await this.git.text(['cat-file', '-s', sha]));
    const text = await this.git.text(['cat-file', 'blob', sha]);
    return text.includes('\uFFFD') || Buffer.byteLength(text) !== size ? undefined : text;
  }

  /** Those of the names that the rules of a commit keep in LFS. */
  async inLfs(commit: string, names: readonly string[]): Promise<string[]> {
    if (names.length === 0) return [];
    // The rules are read from an index, because git before 2.41 cannot take them from a commit, and does not say so.
    const index = join(this.dir, 'wozka-rules-index');
    const remove = () => [index, `${index}.lock`].forEach(file => rmSync(file, { force: true }));
    const found: string[] = [];
    remove();
    try {
      await this.git.text(['read-tree', commit], { index });
      for (let i = 0; i < names.length; i += 100) {
        // `<name>`, `filter` and the value, for each.
        const rules = (await this.git.text(['check-attr', '--cached', '-z', 'filter', '--', ...names.slice(i, i + 100)], { index, exactNames: true })).split('\0');
        for (let j = 0; j + 2 < rules.length; j += 3) if (rules[j + 2] === 'lfs') found.push(rules[j]!);
      }
    } finally {
      remove();
    }
    return found;
  }

  /**
   * Writes some files of a commit into the new folder `folder`, exactly as a worktree would have them: with its
   * rules for line endings, and real files for those in Git LFS.
   */
  async writeFiles(commit: string, names: readonly string[], folder: string): Promise<void> {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const git = this.git.at(this.dir, folder);
    const index = `${folder}.index`;
    // Most repos have none among these files, and then nothing has to be downloaded or installed.
    const pointers = await this.git.run(['--literal-pathspecs', 'grep', '--quiet', '-e', '^version https://git-lfs', commit, '--', ...topOf(names)], { accept: [0, 1] });
    if (pointers.code === 0) for (const top of topOf(names)) await this.fetchLfs(commit, top);
    try {
      await git.text(['read-tree', commit], { index });
      for (let i = 0; i < names.length; i += 100) await git.text(['checkout-index', '--quiet', '--', ...names.slice(i, i + 100)], { index, exactNames: true });
    } finally {
      rmSync(index, { force: true });
    }
  }

  async remoteBranches(...wanted: string[]): Promise<RemoteBranches> {
    const patterns = [...wanted.map(name => `refs/heads/${name}`), 'refs/heads/wozka/*'];
    const answer = await this.git.text(['ls-remote', '--symref', this.remote.url, 'HEAD', ...patterns], { network: true });
    const lines = answer.split('\n');
    const commits = new Map(lines.flatMap(line => {
      const [, commit, name] = /^([0-9a-f]+)\trefs\/heads\/(\S+)$/.exec(line) ?? [];
      return name === undefined ? [] : [[name, commit!] as const];
    }));
    return { main: lines.map(line => /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line)?.[1]).find(name => name !== undefined), names: [...commits.keys()], commits };
  }

  /** Fetches the latest commit of each branch. */
  async fetch(...branches: string[]): Promise<void> {
    const refs = branches.map(name => `+refs/heads/${name}:${tracking(name)}`);
    await this.git.text(['fetch', '--quiet', '--no-tags', this.remote.url, ...refs], { network: true });
  }

  /**
   * Fetches the latest commit of one ref of the server: a branch as `refs/heads/<name>`, or the head of a pull request as
   * `refs/pull/<n>/head`, which GitHub keeps also for one from a fork. Nothing else.
   */
  async fetchRef(ref: string): Promise<void> {
    const branch = branchOf(ref);
    if (branch !== undefined) return await this.fetch(branch);
    await this.git.text(['fetch', '--quiet', '--no-tags', this.remote.url, `+${ref}:${pullTracking(ref)}`], { network: true });
  }

  /**
   * Brings one commit into the clone: from `ref` when the server's ref still holds it, or else by its id, which the server
   * may refuse once nothing leads to it. Keeps it under a ref of its own, so that it stays. Throws `CommitGone`, naming the
   * commit, when the server answers and it is not there after that: design decision 2 of developer-spec. Any other error,
   * such as a lost connection, says nothing about the commit.
   */
  async fetchCommit(ref: string, commit: string): Promise<void> {
    if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) throw new Error('This is not a commit, so nothing was fetched');
    const kept = `refs/wozka/commits/${commit}`;
    if (await this.hasRef(kept)) return;
    await this.fetchRef(ref);
    if ((await this.fetchedRef(ref)) !== commit) {
      // A server that no longer has it, or refuses a fetch by id, answers with an error: said below by the commit.
      await this.git.run(['fetch', '--quiet', '--no-tags', this.remote.url, `${commit}:${kept}`], { network: true, accept: [0, 1, 128] });
      if (await this.hasRef(kept)) return;
      // Git answers a lost connection as it answers a missing commit. The server that answers now refused the commit.
      await this.git.text(['ls-remote', this.remote.url, ref], { network: true });
      throw new CommitGone(`Commit ${commit} is no longer on GitHub: ${ref.startsWith('refs/pull/') ? 'the pull request' : 'its branch'} moved on and nothing leads to it any more. Nothing was made from it.`);
    }
    await this.git.text(['update-ref', kept, commit]);
  }

  /** The commit a ref had on the server when `fetchRef` last fetched it. */
  fetchedRef(ref: string): Promise<string> {
    const branch = branchOf(ref);
    return branch === undefined ? this.commitOf(pullTracking(ref)) : this.fetched(branch);
  }

  /** The commit a branch had on the server when it was last fetched. */
  fetched(branch: string): Promise<string> {
    return this.commitOf(tracking(branch));
  }

  /** The same for a branch that may never have been fetched or pushed. Also of one that is gone from the server since. */
  async lastKnown(branch: string): Promise<string | undefined> {
    return (await this.hasRef(tracking(branch))) ? await this.fetched(branch) : undefined;
  }

  /**
   * Pushes a commit to a branch, and nothing else. Never by force: `moved` means that the branch has commits there that
   * this one does not have. Upload its LFS files first.
   */
  async push(commit: string, branch: string): Promise<'pushed' | 'moved'> {
    const { code, stdout, stderr } = await this.git.run(['push', '--porcelain', this.remote.url, `${commit}:refs/heads/${branch}`], { network: true, accept: [0, 1, 128] });
    if (code === 0) {
      await this.git.text(['update-ref', tracking(branch), commit]);
      return 'pushed';
    }
    const refusal = stdout.split('\n').find(line => line.startsWith('!'));
    if (refusal !== undefined && /\t\[rejected\] \((?:fetch first|non-fast-forward)\)$/.test(refusal)) return 'moved';
    const right = /\b403\b/.test(stderr) ? ' The GitHub token may lack the right "Contents: write".' : '';
    throw GitError.of('push', `${[refusal?.split('\t').slice(2).join(' '), stderr.trim()].filter(Boolean).join('\n')}${right}`, code);
  }

  /**
   * Deletes a branch on GitHub, and only while it is at `commit`: GitHub compares it itself. `moved` means that it is at
   * another one. Only for a branch that the factory made.
   */
  async deleteBranchAt(branch: string, commit: string): Promise<'deleted' | 'moved'> {
    const ref = `refs/heads/${branch}`;
    const { code, stdout, stderr } = await this.git.run(['push', '--porcelain', `--force-with-lease=${ref}:${commit}`, this.remote.url, `:${ref}`], { network: true, accept: [0, 1, 128] });
    if (code === 0) {
      await this.deleteRef(tracking(branch));
      return 'deleted';
    }
    const refusal = stdout.split('\n').find(line => line.startsWith('!'));
    if (refusal !== undefined && /\t\[rejected\] \(stale info\)$/.test(refusal)) return 'moved';
    throw GitError.of('push', [refusal?.split('\t').slice(2).join(' '), stderr.trim()].filter(Boolean).join('\n'), code);
  }

  /** Sends LFS files to GitHub, by their SHA-256. Each has to be in the clone. */
  async uploadLfs(files: readonly string[]): Promise<void> {
    // By their ids and not by the commit. For that, git-lfs wants every older file too, and the clone holds only the latest.
    for (let i = 0; i < files.length; i += 100) await this.git.lfs(['push', '--object-id', this.remote.lfsUrl, ...files.slice(i, i + 100)], { network: true });
  }

  /** Where the content of an LFS file is when the clone has it. */
  lfsFile(sha256: string): string | undefined {
    const file = join(this.dir, 'lfs', 'objects', sha256.slice(0, 2), sha256.slice(2, 4), sha256);
    return existsSync(file) ? file : undefined;
  }

  async commitOf(ref: string): Promise<string> {
    return (await this.git.text(['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  }

  async hasRef(ref: string): Promise<boolean> {
    return (await this.git.run(['show-ref', '--quiet', '--verify', ref], { accept: [0, 1] })).code === 0;
  }

  /** Does nothing when it is not there. Git itself fails then when another ref is in the way, such as `feature` for `feature/a`. */
  async deleteRef(ref: string): Promise<void> {
    if (await this.hasRef(ref)) await this.git.text(['update-ref', '-d', ref]);
  }

  /** The branches in the clone. Each was made for a worktree. */
  async branches(): Promise<string[]> {
    return (await this.git.text(['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'])).split('\n').filter(name => name !== '');
  }

  /**
   * Throws when the commit has two names that this disk takes for one. Only one of the files would be there,
   * without an error from git.
   */
  async assertNamesFit(commit: string): Promise<void> {
    // Git tried this out on the disk when it made the clone.
    const setting = await this.git.run(['config', '--type=bool', 'core.ignoreCase'], { accept: [0, 1] });
    if (setting.stdout.trim() !== 'true') return;
    const seen = new Map<string, string>();
    for (const name of (await this.git.text(['ls-tree', '-r', '-z', '--name-only', commit])).split('\0')) {
      const folded = name.normalize('NFC').toLowerCase();
      const other = seen.get(folded);
      if (other !== undefined) {
        throw new Error(`${this.repo} has two files that this disk cannot keep apart: ${visibleName(other)} and ${visibleName(name)}. Rename one of them in the repo.`);
      }
      seen.set(folded, name);
    }
  }

  /**
   * Downloads the LFS files of a commit, so that no connection is needed when its files are written.
   * Throws when the commit uses LFS and a file cannot be had. With `folder`, only those in that folder of the root.
   */
  async fetchLfs(commit: string, folder?: string): Promise<void> {
    if (!(await this.usesLfs(commit))) return;
    await this.git.lfs(['fetch', ...(folder === undefined ? [] : [`--include=${folder}/**`]), this.remote.lfsUrl, commit], { network: true });
  }

  /** Whether a commit keeps files in LFS. Throws when it does and there is no git-lfs. */
  async usesLfs(commit: string): Promise<boolean> {
    const rule = '^[[:space:]]*[^#[:space:]].*[[:space:]]filter=lfs([[:space:]]|$)';
    const found = await this.git.run(
      ['grep', '--quiet', '--extended-regexp', '-e', rule, commit, '--', ':(top,glob)**/.gitattributes'],
      { accept: [0, 1] }
    );
    if (found.code === 1) return false;
    if (!this.git.hasLfs) {
      throw new Told(`${this.repo} keeps files in Git LFS, and git-lfs was not found on your PATH. Install it and try again: ${INSTALL_LFS}`);
    }
    return true;
  }

  /**
   * Where git keeps its data on the worktree in `folder`. Found by the folder that data names: the name
   * of the data itself can differ, and the `.git` file in the worktree is not to be trusted.
   */
  worktreeData(folder: string): string | undefined {
    const all = join(this.dir, 'worktrees');
    if (!existsSync(all)) return undefined;
    // Git writes the folder without links in it.
    // Of what is there of it: an agent can have deleted the folders above a submodule's.
    let parent = dirname(folder);
    while (!existsSync(parent)) parent = dirname(parent);
    const pointers = [folder, join(realpathSync(parent), relative(parent, folder))].map(path => join(path, '.git'));
    return readdirSync(all)
      .map(name => join(all, name))
      .find(data => {
        const file = join(data, 'gitdir');
        return existsSync(file) && pointers.includes(readFileSync(file, 'utf8').trim());
      });
  }

  /** Git for writing files into a folder that is no worktree. Files in LFS stay pointers. */
  withoutLfs(folder: string): Git {
    return new Git(this.dir, { worktree: folder });
  }

  /** Git on the worktree in `folder`. */
  worktree(folder: string): Git {
    const data = this.worktreeData(folder);
    if (data === undefined) throw new Error(`Git has no data on the worktree ${folder}`);
    return this.git.at(data, folder);
  }
}

/** What the `.git` file of a worktree holds. `data` is where the clone keeps its data on that worktree. */
export const gitFileFor = (data: string): string => `gitdir: ${realpathSync(data)}\n`;

/** Gets the latest commit of a branch, or of the default one when none is named. Makes the clone when there is none. */
export async function fetchBase(layout: Pick<Layout, 'repos' | 'credentials'>, repo: string, options: CloneOptions, named?: string): Promise<{ base: string; commit: string }> {
  return await Clone.use(layout, repo, options, async clone => {
    const base = named ?? (await clone.remoteBranches()).main;
    if (base === undefined) throw new Error(`${repo} has no default branch. It may be empty.`);
    await clone.fetch(base);
    return { base, commit: await clone.fetched(base) };
  });
}

const kindOf = (mode: string): FileKind => (mode === '120000' ? 'link' : mode === '160000' ? 'submodule' : 'file');

/** The folders of the root that names are in. */
const topOf = (names: readonly string[]): string[] => [...new Set(names.map(name => name.split('/')[0]!))];

/**
 * Where the clone keeps the latest commit of a branch on the server. Not under the name of the branch: git
 * cannot keep `feature` and `feature/a` side by side, also when the first is long gone.
 */
const tracking = (branch: string): string => `refs/remotes/origin/${createHash('sha256').update(branch).digest('hex')}`;

/** The branch of `refs/heads/<name>`, or undefined for the head of a pull request. Throws for any other ref. */
function branchOf(ref: string): string | undefined {
  if (PULL_HEAD.test(ref)) return undefined;
  if (ref.startsWith('refs/heads/') && ref.length > 'refs/heads/'.length) return ref.slice('refs/heads/'.length);
  throw new Error(`"${ref}" is neither a branch nor the head of a pull request, so it was not fetched`);
}

const PULL_HEAD = /^refs\/pull\/([1-9]\d{0,9})\/head$/;

/** Where the clone keeps the head of a pull request: apart from the branches, so that no branch name can be the same. */
const pullTracking = (ref: string): string => `refs/remotes/pull/${PULL_HEAD.exec(ref)![1]}`;

/** Whether `branch` is one the factory could have made for the ticket, with whatever title. */
export function isOfTicket(branch: string, key: string): boolean {
  const [name, own] = [branch.toLowerCase(), ticketBranch(key).toLowerCase()];
  return name === own || name.startsWith(`${own}-`);
}
