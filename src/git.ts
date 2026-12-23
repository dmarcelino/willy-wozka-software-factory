import { dirname, join } from 'node:path';
import { exec, type ExecResult, findProgram, flow, SYSTEM_PATH } from './exec.ts';
import { basicHeader, withoutToken } from './github/token.ts';

// The only file that starts git or git-lfs, next to the program that src/run-git.ts writes for a run. A test checks that.
// What these settings are for, and what they do not cover: decisions 1 and 2 in the design of the OpenSpec change
// worktree-manager.
export const SYSTEM_GIT = '/usr/bin/git';

/** A call that connects to a server, and waiting for another that does. */
export const NETWORK_LIMIT_MS = 30 * 60_000;
const LOCAL_LIMIT_MS = 5 * 60_000;

const SETTINGS: Readonly<Record<string, string>> = {
  'core.hooksPath': '/dev/null',
  'core.fsmonitor': 'false',
  'submodule.recurse': 'false',
  'fetch.recurseSubmodules': 'false',
  // Nothing may still be running, and hold a lock, when a call has ended.
  'gc.autoDetach': 'false',
  'maintenance.autoDetach': 'false',
};

/** Makes every git that gets it ignore the settings of the user and the machine, run no hooks and ask nothing. */
export function gitEnvironment(more: Readonly<Record<string, string>> = {}): Record<string, string> {
  const settings = Object.entries({ ...SETTINGS, ...more });
  return {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(settings.length),
    ...Object.fromEntries(settings.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

/** The user's git-lfs, and the only address LFS files may come from. */
export interface Lfs {
  program: string;
  url: string;
}

export const findGitLfs = (path?: string): string | undefined => findProgram('git-lfs', path);

export interface Author {
  name: string;
  email: string;
}

export interface GitOptions {
  /** The folder with the files. Git then does not look at the `.git` file in it. */
  worktree?: string | undefined;
  lfs?: Lfs | undefined;
  /** The one kind of address git may connect to. Only tests use another than HTTPS. */
  protocol?: 'https' | 'http' | 'file' | undefined;
  /** Ends the running call. */
  signal?: AbortSignal | undefined;
  signIn?: SignIn | undefined;
}

/** How to sign in at one address and those below it. */
export interface SignIn {
  url: string;
  /** Read again for each call that connects. Without one, the call is made without signing in. */
  token: () => Promise<string | undefined>;
  /** What to do when the server does not take the token. */
  refused?: string | undefined;
}

export interface CallOptions {
  /** The exit codes that are no failure. By default only 0. */
  accept?: readonly number[];
  author?: Author;
  /** The call connects to a server, so it can take long. */
  network?: boolean;
  /** The arguments name files as they are in the repo. Git on a Mac otherwise changes accents in them, and does not find the file. */
  exactNames?: boolean;
  /** Another index than the one of the worktree. */
  index?: string;
  /** The commit whose .gitattributes files count, where there is no worktree. Only git 2.41 and later look at it. */
  attributesFrom?: string;
}

/** Git or git-lfs failed. The message holds what it said, which can be a server's words. The operation is the factory's: `git fetch`. */
export class GitError extends Error {
  constructor(message: string, readonly operation: string, readonly code?: number | undefined) {
    super(message);
  }

  /** For a call whose failure the caller describes: `said` is what git said. */
  static of(command: string, said: string, code: number | null): GitError {
    return new GitError(`git ${command} failed: ${said}`, `git ${command}`, code ?? undefined);
  }
}

/** Git on one repo, named by its git folder. The folder must not be one an agent can write to. */
export class Git {
  constructor(
    readonly dir: string,
    private readonly options: GitOptions = {}
  ) {}

  get hasLfs(): boolean {
    return this.options.lfs !== undefined;
  }

  /** The same repo, with the worktree whose git data is in `dir`. */
  at(dir: string, worktree: string): Git {
    return new Git(dir, { ...this.options, worktree });
  }

  /** Runs git and returns what it printed. Throws what git said when it fails. */
  async text(args: readonly string[], options: CallOptions = {}): Promise<string> {
    return (await this.run(args, options)).stdout;
  }

  async run(args: readonly string[], options: CallOptions = {}): Promise<ExecResult> {
    return await this.start(SYSTEM_GIT, [...this.place(), ...args], nameOf(args), options);
  }

  private place(): string[] {
    const { worktree } = this.options;
    return [`--git-dir=${this.dir}`, ...(worktree === undefined ? [] : [`--work-tree=${worktree}`])];
  }

  /** Runs the user's git-lfs on the repo. */
  async lfs(args: readonly string[], options: CallOptions = {}): Promise<string> {
    const { lfs } = this.options;
    if (lfs === undefined) throw new Error('git-lfs is not installed');
    return (await this.start(lfs.program, args, `git-lfs ${args[0]}`, options, { GIT_DIR: this.dir })).stdout;
  }

  /** Runs a git that works through `input`, and hands over what it prints as it comes. For what is too large to keep. */
  async feed(args: readonly string[], input: string, onOutput: (chunk: Buffer) => void | Promise<void> = () => {}, options: Pick<CallOptions, 'index' | 'exactNames'> = {}): Promise<void> {
    const { signal } = this.options;
    const name = nameOf(args);
    let said = '';
    const git = flow(SYSTEM_GIT, [...this.place(), ...args], { cwd: this.dir, env: this.environment(options, undefined), onOutput, onError: chunk => void (said += chunk) });
    const limit = AbortSignal.timeout(LOCAL_LIMIT_MS);
    const end = signal === undefined ? limit : AbortSignal.any([signal, limit]);
    const stop = () => git.signal('SIGKILL');
    end.addEventListener('abort', stop, { once: true });
    if (end.aborted) stop();
    try {
      void git.write(input).then(() => git.end());
      const code = await git.ended;
      if (end.aborted) throw new GitError(`${name} was stopped in ${this.dir}`, name);
      if (code !== 0) throw new GitError(`${name} failed in ${this.dir}: ${said.trim() || `exit code ${code}`}`, name, code ?? undefined);
    } catch (error) {
      stop();
      throw error;
    } finally {
      end.removeEventListener('abort', stop);
    }
  }

  private environment({ author, exactNames = false, attributesFrom, index }: CallOptions, token: string | undefined): Record<string, string> {
    const { lfs, protocol = 'https', signIn } = this.options;
    return {
      PATH: SYSTEM_PATH,
      // Not the user's: it can hold credentials in a .netrc.
      HOME: this.dir,
      LC_ALL: 'C',
      GIT_ALLOW_PROTOCOL: protocol,
      ...gitEnvironment({
        ...(lfs && lfsSettings(lfs)),
        ...(exactNames && { 'core.precomposeunicode': 'false' }),
        // Not in the arguments, which every program on the machine can read.
        ...(token !== undefined && { [`http.${signIn!.url}.extraHeader`]: basicHeader(token), 'http.followRedirects': 'false' }),
      }),
      ...(author && authorVariables(author)),
      // Not the option --attr-source: an older git refuses that one, and ignores this.
      ...(attributesFrom !== undefined && { GIT_ATTR_SOURCE: attributesFrom }),
      ...(index !== undefined && { GIT_INDEX_FILE: index }),
    };
  }

  private async start(
    program: string,
    args: readonly string[],
    name: string,
    options: CallOptions,
    more: Record<string, string> = {}
  ): Promise<ExecResult> {
    const { accept = [0], network = false } = options;
    const { signal, signIn } = this.options;
    const timeoutMs = network ? NETWORK_LIMIT_MS : LOCAL_LIMIT_MS;
    const token = network ? await signIn?.token() : undefined;
    const result = await exec(program, args, {
      cwd: this.dir,
      env: { ...this.environment(options, token), ...more },
      timeoutMs,
      signal,
      // Git removes its lock files when it is asked to end, but not when it is killed.
      graceMs: 5_000,
    });
    if (result.timedOut) {
      const why = signal?.aborted ? 'was stopped' : `did not end within ${timeoutMs / 60_000} minutes`;
      throw new GitError(`${name} ${why} in ${this.dir}`, name);
    }
    if (result.code === null || !accept.includes(result.code)) {
      // After a refusal, git asks for a name, and only says that it cannot.
      const refused = token !== undefined && signIn?.refused !== undefined && /could not read Username|Authentication (?:failed|required)/i.test(result.stderr);
      throw new GitError(withoutToken(`${name} failed in ${this.dir}: ${result.stderr.trim() || `exit code ${result.code}`}${refused ? `\n${signIn.refused}` : ''}`, token), name, result.code ?? undefined);
    }
    return { ...result, stdout: withoutToken(result.stdout, token), stderr: withoutToken(result.stderr, token) };
  }
}

const nameOf = (args: readonly string[]): string => `git ${args.find(arg => !arg.startsWith('-'))}`;

/**
 * On every call, also in a repo without LFS: without the filter, git takes a real file for a change of
 * its pointer. The empty values undo what a repo's .lfsconfig leaves out, which would stay a pointer
 * without an error.
 */
function lfsSettings({ program, url }: Lfs): Record<string, string> {
  return {
    'filter.lfs.process': `'${program.replaceAll("'", `'\\''`)}' filter-process`,
    'filter.lfs.required': 'true',
    'lfs.url': url,
    // Otherwise a repo's .lfsconfig can send uploads to its own address, and let one pass that is not complete.
    'lfs.pushurl': url,
    'lfs.allowincompletepush': 'false',
    'lfs.locksverify': 'false',
    'lfs.fetchexclude': '',
    'lfs.fetchinclude': '',
  };
}

function authorVariables({ name, email }: Author): Record<string, string> {
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/** The folder with the programs that git starts for itself. */
export async function programsOfGit(): Promise<string> {
  const { code, stdout, stderr } = await exec(SYSTEM_GIT, ['--exec-path'], { cwd: '/', env: { PATH: SYSTEM_PATH, ...gitEnvironment() }, timeoutMs: LOCAL_LIMIT_MS });
  if (code !== 0) throw new GitError(`git --exec-path failed: ${stderr.trim()}`, 'git --exec-path', code ?? undefined);
  return stdout.trimEnd();
}

/** An empty repo without hooks or templates, with its files in `dir`, or bare when there are none. */
export async function initRepo(dir: string, { bare = false } = {}): Promise<void> {
  const args = ['init', '--quiet', '--template=', '--initial-branch=main', ...(bare ? ['--bare'] : []), dir];
  const env = { PATH: SYSTEM_PATH, HOME: dirname(dir), ...gitEnvironment() };
  const result = await exec(SYSTEM_GIT, args, { cwd: dirname(dir), env, timeoutMs: LOCAL_LIMIT_MS });
  if (result.code !== 0) throw new GitError(`git init failed in ${dir}: ${result.stderr.trim()}`, 'git init', result.code ?? undefined);
}

/**
 * Git as a careless program in `dir` would run it: it follows the `.git` file there. Only for showing
 * that a trap works before testing that the factory does not step into it.
 */
export function carelessGit(dir: string, args: readonly string[], more: Record<string, string> = {}): Promise<ExecResult> {
  const env = { PATH: SYSTEM_PATH, HOME: join(dir, '..'), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...more };
  return exec(SYSTEM_GIT, args, { cwd: dir, env, timeoutMs: 30_000 });
}
