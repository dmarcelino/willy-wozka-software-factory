import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Git, initRepo, type Lfs, NETWORK_LIMIT_MS } from '../git.ts';
import { visibleName } from '../guard/visible.ts';
import type { Layout } from '../layout.ts';
import { waitForLock } from '../lock.ts';
import { checkedRepo, cloneFolder, ticketBranch } from './names.ts';

/** Where a repo and its LFS files come from. */
export interface Remote {
  url: string;
  lfsUrl: string;
  protocol?: 'file';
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
  signal?: AbortSignal | undefined;
  /** How long to wait for another that uses the clone. */
  waitMs?: number | undefined;
}

/**
 * The factory's own clone of a repo. It is bare, and it has no remote: the address goes along with each
 * call. With one in its configuration, Archon would take all worktrees for one project, at the folder of
 * the first ticket, and refuse every run once that worktree is gone. A test with the real Archon shows it.
 */
export class Clone {
  readonly git: Git;
  private readonly remote: Remote;

  private constructor(
    readonly repo: string,
    readonly dir: string,
    { remote = onGitHub, gitLfs, signal }: CloneOptions
  ) {
    this.remote = remote(repo);
    const lfs: Lfs | undefined = gitLfs === undefined ? undefined : { program: gitLfs, url: this.remote.lfsUrl };
    this.git = new Git(dir, { lfs, signal, protocol: this.remote.protocol });
  }

  /** Does `work` while nothing else of the factory uses the clone. Makes the clone when there is none. */
  static async use<T>(layout: Pick<Layout, 'repos'>, repo: string, options: CloneOptions, work: (clone: Clone) => Promise<T>): Promise<T> {
    const dir = cloneFolder(layout, repo);
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
    const unlock = await waitForLock(`${dir}.lock`, `another ticket in ${repo}`, options.waitMs ?? NETWORK_LIMIT_MS, options.signal);
    try {
      // Doing this again on a clone that is there, complete or not, changes nothing.
      await initRepo(dir, { bare: true });
      return await work(new Clone(repo, dir, options));
    } finally {
      unlock();
    }
  }

  /** The clone for reading what was fetched, also while another call uses it. Throws when there is none. */
  static reader(layout: Pick<Layout, 'repos'>, repo: string, options: CloneOptions = {}): Clone {
    const dir = cloneFolder(layout, repo);
    if (!existsSync(dir)) throw new Error(`The factory has no clone of ${repo}`);
    return new Clone(repo, dir, options);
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
        if (names.get(name) !== 'file') throw new Error(`${name} in ${this.repo} is not a file`);
        const size = Number(await this.git.text(['cat-file', '-s', object]));
        if (size > limit) throw new Error(`${name} in ${this.repo} is larger than ${limit / 1000} kB`);
        const text = await this.git.text(['cat-file', 'blob', object]);
        // Otherwise two contents could look the same.
        if (text.includes('\uFFFD') || Buffer.byteLength(text) !== size) throw new Error(`${name} in ${this.repo} is not text in UTF-8`);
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
    return {
      main: lines.map(line => /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(line)?.[1]).find(name => name !== undefined),
      names: lines.map(line => /^[0-9a-f]+\trefs\/heads\/(\S+)$/.exec(line)?.[1]).filter(name => name !== undefined),
    };
  }

  /** Fetches the latest commit of each branch. */
  async fetch(...branches: string[]): Promise<void> {
    const refs = branches.map(name => `+refs/heads/${name}:${tracking(name)}`);
    await this.git.text(['fetch', '--quiet', '--no-tags', this.remote.url, ...refs], { network: true });
  }

  /** The commit a branch had on the server when it was last fetched. */
  fetched(branch: string): Promise<string> {
    return this.commitOf(tracking(branch));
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
    const rule = '^[[:space:]]*[^#[:space:]].*[[:space:]]filter=lfs([[:space:]]|$)';
    const found = await this.git.run(
      ['grep', '--quiet', '--extended-regexp', '-e', rule, commit, '--', ':(top,glob)**/.gitattributes'],
      { accept: [0, 1] }
    );
    if (found.code === 1) return;
    if (!this.git.hasLfs) {
      throw new Error(`${this.repo} keeps files in Git LFS, and git-lfs was not found on your PATH. Install it and try again: ${INSTALL_LFS}`);
    }
    await this.git.lfs(['fetch', ...(folder === undefined ? [] : [`--include=${folder}/**`]), this.remote.lfsUrl, commit], { network: true });
  }

  /**
   * Where git keeps its data on the worktree in `folder`. Found by the folder that data names: the name
   * of the data itself can differ, and the `.git` file in the worktree is not to be trusted.
   */
  worktreeData(folder: string): string | undefined {
    const all = join(this.dir, 'worktrees');
    if (!existsSync(all)) return undefined;
    // Git writes the folder without links in it.
    const parent = dirname(folder);
    const pointers = [folder, ...(existsSync(parent) ? [join(realpathSync(parent), basename(folder))] : [])].map(path => join(path, '.git'));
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

/** Gets the latest commit of a branch, or of the default one when none is named. Makes the clone when there is none. */
export async function fetchBase(layout: Pick<Layout, 'repos'>, repo: string, options: CloneOptions, named?: string): Promise<{ base: string; commit: string }> {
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

/** Whether `branch` is one the factory could have made for the ticket, with whatever title. */
export function isOfTicket(branch: string, key: string): boolean {
  const [name, own] = [branch.toLowerCase(), ticketBranch(key).toLowerCase()];
  return name === own || name.startsWith(`${own}-`);
}
