import { readdirSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { exec, type ExecResult, flow, SYSTEM_PATH } from './exec.ts';
import { type Author, gitEnvironment } from './git.ts';
import { codexProgram } from './layout.ts';
import { SESSION_VARIABLES, sessionOf } from './platform.ts';

export interface ArchonPlace {
  /** The full path of the Archon program. */
  program: string;
  /** Archon's data folder. */
  home: string;
  /** The empty git repo Archon is started in. Never a folder an agent can write to. */
  launch: string;
  tmp: string;
  /** What Archon starts as Claude Code. It runs that in a sandbox. */
  claude: string;
  /** What Archon starts as Codex, in a sandbox too. By default the one beside `claude`. */
  codex?: string | undefined;
  /** The developer's sbx, for those programs. */
  sbx?: string | undefined;
  /** The developer's git-lfs, for the steps that commit and push. Archon has another PATH. */
  gitLfs?: string | undefined;
  /** Whether the workflow of the run has a step for Codex. Only then does the program in its place run one. */
  runsCodex?: boolean | undefined;
  /** The folder with the factory's program, for workflows. By default the one of `claude`. */
  bin?: string | undefined;
  /** The folder with the git of a run, which Archon then finds before the system's: src/run-git.ts. */
  runGit?: string | undefined;
  /** Whose name the commits of a run get. Without one, no step can commit. */
  author?: Author | undefined;
}

/** The program in the place of Claude Code can wait for another step of its ticket, and starts a sandbox before it says anything. */
const FIRST_EVENT_MS = 24 * 60 * 60_000;

export interface ActiveRun {
  id: string;
  workflow: string;
  status: string;
}

export interface Hold {
  reason: string | null;
}

/** Archon, started and still running in the foreground. */
export interface RunningArchon {
  /** Its process, the one Archon records as the owner of the run. */
  pid: number;
  /** Sends a signal to it and everything in its process group. */
  signal(name: NodeJS.Signals): void;
  /** Its exit code, null when a signal ended it, and the end of what it wrote. */
  ended: Promise<{ code: number | null; output: string }>;
}

/** How much of what a run writes is kept, from its end. */
const OUTPUT_KEPT = 64_000;

/**
 * The only way the factory starts Archon. Archon gets an environment built from nothing and a
 * working folder the factory owns: Archon drops every variable that a `.env` in its working folder
 * names, its own settings included, so that folder must not be one somebody else can write to.
 */
export class Archon {
  constructor(
    private readonly place: ArchonPlace,
    private readonly signal?: AbortSignal
  ) {}

  environment(): Record<string, string> {
    const { username, homedir } = userInfo();
    return {
      // On Linux, for sbx and the keyring, which the steps of a run use too.
      ...sessionOf(process.env),
      HOME: process.env.HOME ?? homedir,
      USER: username,
      LOGNAME: username,
      LANG: 'en_US.UTF-8',
      PATH: this.place.runGit === undefined ? SYSTEM_PATH : `${this.place.runGit}${delimiter}${SYSTEM_PATH}`,
      TMPDIR: this.place.tmp,
      // For the bash of a step, which takes itself for the shell of a remote sign-in without it, and then reads the
      // developer's `~/.bashrc`: Archon gives it a socket as its input. On macOS the shell in between sets it.
      SHLVL: '1',
      ARCHON_HOME: this.place.home,
      // Its server would otherwise listen on every network of the machine, without a sign-in.
      HOST: '127.0.0.1',
      CLAUDE_BIN_PATH: this.place.claude,
      // Always set, also when no step uses Codex. Without it, Archon looks for one that the developer installed.
      CODEX_BIN_PATH: this.place.codex ?? codexProgram({ bin: dirname(this.place.claude) }),
      ARCHON_CLAUDE_FIRST_EVENT_TIMEOUT_MS: String(FIRST_EVENT_MS),
      // Archon itself does not know these. Always set, so that no settings file can be the one that does.
      WOZKA_SBX: this.place.sbx ?? '',
      WOZKA_CODEX: this.place.runsCodex === true ? 'yes' : '',
      WOZKA_GIT_LFS: this.place.gitLfs ?? '',
      WOZKA_BIN: this.place.bin ?? dirname(this.place.claude),
      WOZKA_AUTHOR_NAME: this.place.author?.name ?? '',
      WOZKA_AUTHOR_EMAIL: this.place.author?.email ?? '',
      DO_NOT_TRACK: '1',
      ARCHON_TELEMETRY_DISABLED: '1',
      // For the git it starts. That a changed `.git` file leads it nowhere during a run is up to `runGit`.
      ...gitEnvironment(),
    };
  }

  private assertLaunch(): void {
    const unexpected = readdirSync(this.place.launch).filter(name => name !== '.git' && name !== '.DS_Store');
    if (unexpected.length > 0) {
      throw new Error(`${this.place.launch} must stay empty but holds ${unexpected.join(', ')}. Archon was not started.`);
    }
  }

  /** Throws when the settings file in Archon's data sets something of the factory, because Archon would follow that file. */
  checkSettings(): void {
    const settings = join(this.place.home, '.env');
    // Those of the session also when it does not set them: the file would name another keyring or another sbx for the steps.
    const own = [...Object.keys(this.environment()), ...(process.platform === 'linux' ? SESSION_VARIABLES : [])];
    const overridden = namesIn(settings).filter(name => own.includes(name));
    if (overridden.length > 0) {
      throw new Error(`${settings} sets ${overridden.join(', ')}, which the factory sets itself. Archon was not started. Remove it from that file.`);
    }
  }

  async run(args: readonly string[], timeoutMs = 60_000): Promise<ExecResult> {
    this.assertLaunch();
    this.checkSettings();
    return await exec(this.place.program, args, {
      cwd: this.place.launch,
      env: this.environment(),
      timeoutMs,
      signal: this.signal,
    });
  }

  /**
   * Starts a command that runs until it ends, such as a run of a workflow, and does not wait for it. Archon gets its
   * own process group, as with `run`. Only the engine starts runs: docs/engine.md.
   */
  start(args: readonly string[]): RunningArchon {
    this.assertLaunch();
    this.checkSettings();
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-OUTPUT_KEPT);
    };
    const running = flow(this.place.program, args, { cwd: this.place.launch, env: this.environment(), onOutput: keep, onError: keep });
    running.end();
    if (running.pid === undefined) {
      // Its error ends `ended` too, and nobody waits for it.
      running.ended.catch(() => undefined);
      throw new Error('Archon could not be started.');
    }
    return { pid: running.pid, signal: running.signal, ended: running.ended.then(code => ({ code, output })) };
  }

  /** Runs a command that answers in JSON, and throws unless it succeeds with a JSON object. */
  async json(args: readonly string[], timeoutMs?: number): Promise<Record<string, unknown>> {
    const command = `archon ${args.slice(0, 2).join(' ')}`;
    const result = await this.run([...args, '--json'], timeoutMs);
    if (result.timedOut) throw new Error(`${command} did not answer in time`);
    let answer: unknown;
    try {
      answer = JSON.parse(result.stdout);
    } catch {
      throw new Error(`${command} gave an answer that cannot be read: ${shorten(result.stdout || result.stderr)}`);
    }
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) {
      throw new Error(`${command} gave an answer that cannot be read: ${shorten(result.stdout)}`);
    }
    const object = answer as Record<string, unknown>;
    if (result.code !== 0 || object.ok === false) {
      const refusal = object.refusal as { message?: unknown } | undefined;
      throw new Error(`${command} failed: ${shorten(String(object.error ?? refusal?.message ?? result.stderr))}`);
    }
    return object;
  }

  /** The runs that are running or about to start, in every project. */
  async activeRuns(): Promise<ActiveRun[]> {
    const active: ActiveRun[] = [];
    for (const status of ['running', 'pending']) {
      const answer = await this.json(['workflow', 'runs', '--all', '--status', status]);
      const count = (answer.counts as Record<string, unknown> | undefined)?.[status];
      if (!Array.isArray(answer.runs) || typeof count !== 'number') {
        throw new Error('archon workflow runs gave an answer without runs or counts');
      }
      const runs = (answer.runs as Record<string, unknown>[]).map(run => ({
        id: String(run.id),
        workflow: String(run.workflow_name),
        status,
      }));
      if (count > 0 && runs.length === 0) runs.push({ id: 'unknown', workflow: `${count} run(s)`, status });
      active.push(...runs);
    }
    return active;
  }

  /** The hold on the whole install, if there is one. */
  async installHold(): Promise<Hold | undefined> {
    const { holds } = await this.json(['hold', 'list']);
    if (!Array.isArray(holds)) throw new Error('archon hold list gave an answer without holds');
    const hold = (holds as Record<string, unknown>[]).find(entry => entry.id === 'install');
    return hold && { reason: typeof hold.reason === 'string' ? hold.reason : null };
  }

  /** Opens the data, which brings it up to this Archon's version. Throws when that fails. */
  async openData(): Promise<void> {
    await this.json(['workflow', 'runs', '--all']);
  }

  /** Stops new runs on the whole install. A hold that is already there stays as it is. */
  async setHold(reason: string): Promise<void> {
    await this.json(['hold', 'set', '--reason', reason]);
  }

  async liftHold(): Promise<void> {
    await this.json(['hold', 'lift']);
  }

  /** Copies Archon's data into a new folder under `to` and returns that folder. */
  async backup(to: string): Promise<string> {
    const answer = await this.json(['home', 'backup', '--to', to], 10 * 60_000);
    const check = (answer.database as Record<string, unknown> | undefined)?.quickCheck;
    if (typeof answer.path !== 'string' || check !== 'ok') throw new Error('archon home backup did not confirm the copy');
    return answer.path;
  }
}

/**
 * The variables Archon may read from a settings file, which win over its environment. Looks for
 * everything its reader (dotenv 17) takes for a name, also inside a value of several lines, so it can
 * name one too many but misses none.
 */
function namesIn(file: string): string[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`${file} cannot be read, so Archon was not started: ${(error as Error).message}`);
  }
  const names = text.replace(/\r\n?/g, '\n').matchAll(/^\s*(?:export\s+)?([\w.-]+)(?=\s*=|:\s)/gm);
  return [...new Set([...names].map(match => match[1]!))];
}

export function shorten(text: string, limit = 2000): string {
  const trimmed = text.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)} [...]` : trimmed;
}
