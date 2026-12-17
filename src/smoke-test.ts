import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Archon, shorten } from './archon.ts';
import { restoreBackup } from './backup.ts';
import { CheckSandbox, sbxProblem, UnblockedSandbox } from './check-sandbox.ts';
import { exec, SYSTEM_PATH } from './exec.ts';
import { Git, initRepo } from './git.ts';
import { archonProgram, replaceLink } from './layout.ts';
import type { Manifest } from './manifest.ts';
import { approve, isApproved } from './state/approvals.ts';
import { announceComment, confirmComment, isOwnComment } from './state/comments.ts';
import { openStore } from './state/store.ts';
import { findTicket, moveTicket, recordTicket } from './state/tickets.ts';
import { recordUsage, usageOf } from './state/usage.ts';
import { gitLfs, hostGit } from './worktree/smoke-checks.ts';

/** What a check gets to work with. All folders are scratch folders, never the factory's own. */
export interface SmokeContext {
  manifest: Manifest;
  /** The folder of the release under test. */
  release: string;
  /** An empty folder for this test only. */
  scratch: string;
  /** A copy of the factory's Archon data, on an update. */
  backup?: string | undefined;
  /** A copy of the factory's state store, when it has one. A check may change it. */
  state?: string | undefined;
  /** The user's sbx, by its full path, when there is one. */
  sbx?: string | undefined;
  /** The user's git-lfs, by its full path, when there is one. */
  gitLfs?: string | undefined;
  /** Ends when the check is out of time. Pass it to everything that can take long. */
  signal: AbortSignal;
  /** The Archon under test, with its data in the scratch folder `name`. */
  archon(name: string): Promise<Archon>;
  /** A plain sandbox, shared by all checks with `needsSandbox`. Throws in any other check. */
  sandbox(): CheckSandbox;
}

export interface SmokeCheck {
  name: string;
  timeoutMs: number;
  /** Throws when the check fails. The message is what the user sees. */
  run(context: SmokeContext): Promise<void>;
  /** When present and false, the check is left out. */
  applies?(context: Pick<SmokeContext, 'backup' | 'gitLfs'>): boolean;
  /** The check uses `sandbox()`. When no sandbox can be made, it is reported as skipped. */
  needsSandbox?: boolean;
}

export interface SmokeReport {
  ok: boolean;
  /** `skipped` says why a check did not run. It is `ok` then, because an older factory stops at any other. */
  checks: { name: string; ok: boolean; durationMs: number; output?: string; skipped?: string }[];
}

const WORKFLOWS = {
  'wozka-host-step': `name: wozka-host-step
description: One step on the host.
nodes:
  - id: step
    bash: echo done > wozka-host-step.txt
`,
  'wozka-agent-step': `name: wozka-agent-step
description: One agent step, only ever simulated.
nodes:
  - id: step
    provider: claude
    prompt: Say hello.
`,
};

export const SMOKE_CHECKS: readonly SmokeCheck[] = [
  {
    name: 'versions',
    timeoutMs: 60_000,
    async run({ manifest, release, scratch, signal, archon }) {
      const factory = await exec(join(release, 'wozka'), ['version', '--json'], {
        cwd: scratch,
        env: { PATH: SYSTEM_PATH, HOME: scratch },
        timeoutMs: 60_000,
        signal,
      });
      const reported = (JSON.parse(factory.stdout) as { manifest?: Manifest }).manifest?.factory;
      if (reported !== manifest.factory) throw new Error(`The factory reports ${reported}, expected ${manifest.factory}`);

      const { version, commit } = manifest.archon;
      const { stdout, stderr } = await (await archon('home')).run(['version']);
      const shown = /^Archon CLI v(\S+)$/m.exec(stdout)?.[1];
      const built = /\b[0-9a-f]{7,40}\b/.exec(/^.*commit.*$/im.exec(stdout)?.[0] ?? '')?.[0];
      if (shown !== version || built === undefined || !commit.startsWith(built)) {
        throw new Error(`Archon should report ${version} and commit ${commit}. It answered:\n${stdout}${stderr}`);
      }
    },
  },
  {
    name: 'telemetry is off',
    timeoutMs: 60_000,
    async run({ archon }) {
      const { stdout, stderr } = await (await archon('home')).run(['telemetry', 'status']);
      if (!/^Telemetry:\s+disabled$/m.test(stdout)) {
        throw new Error(`Archon does not report that telemetry is off. It answered:\n${stdout}${stderr}`);
      }
    },
  },
  {
    name: 'Claude provider',
    timeoutMs: 120_000,
    async run({ scratch, archon }) {
      const repo = await scratchRepo(scratch);
      const answer = await (await archon('home')).json([
        'workflow', 'run', 'wozka-agent-step', '--cwd', repo, '--dry-run', '--default-stubs',
      ]);
      if (answer.outcome !== 'completed') throw new Error(`The simulated run ended as ${String(answer.outcome)}`);
    },
  },
  {
    name: 'host step',
    timeoutMs: 120_000,
    async run({ scratch, archon }) {
      const repo = await scratchRepo(scratch);
      const engine = await archon('home');
      const run = await engine.run(['workflow', 'run', 'wozka-host-step', '--cwd', repo, '--no-worktree'], 120_000);
      const { runs } = await engine.json(['workflow', 'runs', '--all']);
      const statuses = Array.isArray(runs)
        ? (runs as Record<string, unknown>[]).filter(r => r.workflow_name === 'wozka-host-step').map(r => r.status)
        : [];
      if (run.code !== 0 || statuses.length !== 1 || statuses[0] !== 'completed' || !existsSync(join(repo, 'wozka-host-step.txt'))) {
        throw new Error(`The workflow did not run to the end (status: ${statuses.join(', ') || 'none'}).\n${run.stdout}${run.stderr}`);
      }
    },
  },
  {
    name: 'existing data',
    timeoutMs: 5 * 60_000,
    applies: ({ backup }) => backup !== undefined,
    async run({ scratch, backup, archon }) {
      const home = join(scratch, 'copy');
      mkdirSync(home, { recursive: true });
      restoreBackup(backup!, home);
      await (await archon('copy')).openData();
    },
  },
  {
    name: 'state store',
    timeoutMs: 60_000,
    async run({ scratch, state = join(scratch, 'state.db') }) {
      // Opening it brings a copy of an older version up to date. There is no update of these files to wait for.
      const open = () => openStore({ state, journal: join(scratch, 'no-update.json') });
      const ticket = { tracker: 'smoke-test.example.invalid', key: randomBytes(8).toString('hex') };
      const fingerprint = randomBytes(32).toString('hex');
      const comment = { ticket, thread: ticket, fingerprint };
      const used = { model: 'example', input: 1, output: 2, cacheRead: 3, cacheWrite: 4 };
      const store = open();
      recordTicket(store, ticket);
      moveTicket(store, ticket, 'triage', 'ended');
      announceComment(store, comment);
      confirmComment(store, comment, ticket.key);
      approve(store, ticket.tracker, fingerprint);
      recordUsage(store, ticket, 'smoke test', used);
      store.close();

      const again = open();
      const found = {
        ticket: findTicket(again, ticket)?.stage === 'ended',
        comment: isOwnComment(again, ticket, { id: ticket.key, fingerprint }),
        approval: isApproved(again, ticket.tracker, fingerprint),
        usage: Bun.deepEquals(usageOf(again, ticket), [used]),
      };
      again.close();
      const lost = Object.entries(found).filter(([, ok]) => !ok).map(([name]) => name);
      if (lost.length > 0) throw new Error(`The state store did not give back what was recorded: ${lost.join(', ')}`);
    },
  },
  hostGit,
  gitLfs,
  {
    name: 'sandbox isolation',
    timeoutMs: 60_000,
    needsSandbox: true,
    async run({ sandbox, signal }) {
      const box = sandbox();
      const [inside, outside] = [join(box.folder, 'inside.txt'), join(dirname(box.folder), 'outside.txt')];
      const [known, secret] = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')];
      writeFileSync(inside, known);
      writeFileSync(outside, secret);
      // Both in one call, so that the answer shows that the attempt was made and failed. Otherwise a
      // sandbox in which nothing works would pass.
      const script = 'cat "$1"; cat "$2"; printf " %s" "$?"';
      const result = await box.exec(['sh', '-c', script, 'sh', inside, outside], 30_000, signal);
      if (result.stdout.includes(secret)) throw new Error('A program in a sandbox could read a file outside the folder it was given');
      if (result.code !== 0 || result.stdout !== `${known} 1`) {
        throw new Error(`Reading a file from a sandbox did not work as expected, so nothing was tested.\n${result.stdout}\n${result.stderr}`);
      }
    },
  },
  {
    name: 'sandbox network',
    timeoutMs: 120_000,
    needsSandbox: true,
    run: ({ sandbox, signal }) => expectBlocked(sandbox(), { 'https://example.com/': 'example.com:443', 'http://1.1.1.1/': '1.1.1.1:80' }, signal),
  },
  {
    name: 'sandbox host access',
    timeoutMs: 180_000,
    needsSandbox: true,
    async run({ sandbox, signal }) {
      let reached = 0;
      const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(String(++reached)) });
      try {
        const attempts = {
          'host.docker.internal': 'localhost', localhost: 'localhost', '127.0.0.1': '127.0.0.1', '0.0.0.0': '0.0.0.0', '[::]': '[::]',
        };
        const urls = Object.entries(attempts).map(([name, logged]) => [`http://${name}:${server.port}/`, `${logged}:${server.port}`]);
        const failure = await expectBlocked(sandbox(), Object.fromEntries(urls) as Record<string, string>, signal).then(() => undefined, (error: Error) => error);
        if (reached > 0) throw new Error('A program in a sandbox could reach a server on this machine');
        if (failure !== undefined) throw failure;
      } finally {
        await server.stop(true);
      }
    },
  },
  {
    name: 'sandbox connectors',
    timeoutMs: 60_000,
    needsSandbox: true,
    run: ({ sandbox, signal }) => expectBlocked(sandbox(), { 'https://mcp-proxy.anthropic.com/': 'mcp-proxy.anthropic.com:443' }, signal),
  },
  {
    name: 'sandbox SSH agent',
    timeoutMs: 60_000,
    needsSandbox: true,
    async run({ sandbox, signal }) {
      // The second one looks where sbx puts the agent when a sandbox gets one. ssh-add ends with 2 when there is no agent.
      const script = 'ssh-add -l; printf "<%s>" "$?"; SSH_AUTH_SOCK=/run/ssh-agent.sock ssh-add -l; printf "<%s>" "$?"';
      const { stdout, stderr } = await sandbox().exec(['sh', '-c', script], 30_000, signal);
      if (/<[01]>/.test(stdout)) throw new Error('A program in a sandbox could reach an SSH agent');
      if (stdout !== '<2><2>') throw new Error(`Asking for an SSH agent did not work as expected, so nothing was tested.\n${stdout}\n${stderr}`);
    },
  },
];

/**
 * Tries each URL from the sandbox, through its proxy and directly. Throws unless sbx's own log shows
 * the host that belongs to it as blocked. An attempt that was not made is in no log.
 */
async function expectBlocked(box: CheckSandbox, attempts: Readonly<Record<string, string>>, signal: AbortSignal): Promise<void> {
  const script = 'for url; do for direct in "" "*"; do curl -s -m 5 -o /dev/null -w "%{http_code} " --noproxy "$direct" "$url"; done; done';
  const [urls, hosts] = [Object.keys(attempts), Object.values(attempts)];
  const { stdout, stderr } = await box.exec(['sh', '-c', script, 'sh', ...urls], urls.length * 12_000, signal);
  const { allowed, blocked } = await box.networkLog(signal);
  // The proxy of sbx refuses with 403. A direct attempt gets no answer, which curl shows as 000.
  const codes = /^(\d{3} )+$/.test(stdout) ? stdout.trim().split(' ') : [];
  const complete = codes.length === 2 * urls.length;
  const answered = complete ? urls.filter((_, i) => !['403', '000'].includes(codes[2 * i]!) || codes[2 * i + 1] !== '000') : [];
  const open = [...new Set([...answered, ...hosts.filter(host => allowed.includes(host))])];
  if (open.length > 0) throw new Error(`A program in a sandbox could reach ${open.join(', ')}`);
  const missing = hosts.filter(host => !blocked.includes(host));
  if (missing.length > 0 || !complete) {
    const what = missing.length > 0 ? `sbx logged no blocked attempt for ${missing.join(', ')}` : 'Not every attempt gave a result';
    throw new Error(`${what}, so this was not tested.\n${stdout}\n${stderr}`);
  }
}

const NOBODY = { name: 'wozka', email: 'wozka@example.invalid' };

async function scratchRepo(scratch: string): Promise<string> {
  const repo = join(scratch, 'repo');
  if (existsSync(repo)) return repo;
  const workflows = join(repo, '.archon', 'workflows');
  mkdirSync(workflows, { recursive: true });
  for (const [name, source] of Object.entries(WORKFLOWS)) writeFileSync(join(workflows, `${name}.yaml`), source);
  await initRepo(repo);
  const git = new Git(join(repo, '.git'), { worktree: repo });
  await git.text(['add', '--all']);
  // Archon wants at least one commit in a repo.
  await git.text(['commit', '--quiet', '--message', 'smoke test'], { author: NOBODY });
  return repo;
}

type Subject = Pick<SmokeContext, 'manifest' | 'release' | 'scratch' | 'backup' | 'state' | 'sbx' | 'gitLfs'> & {
  /** What to call the sandbox. The caller knows it then, also when this process is killed. */
  sandboxName?: string | undefined;
};

/** Runs the checks in order. A failed check does not stop the later ones. */
export async function runSmokeTest(options: Subject, checks: readonly SmokeCheck[] = SMOKE_CHECKS): Promise<SmokeReport> {
  const report: SmokeReport = { ok: true, checks: [] };
  const add = (name: string, started: number, output?: string) => {
    if (output !== undefined) report.ok = false;
    const durationMs = Math.round(performance.now() - started);
    report.checks.push({ name, ok: output === undefined, durationMs, ...(output !== undefined && { output }) });
  };
  /** The sandbox of the checks, or why there is none. Made when the first check needs it. */
  let made: CheckSandbox | string | undefined;
  for (const check of checks) {
    if (check.applies?.(options) === false) continue;
    if (check.needsSandbox) {
      const started = performance.now();
      made ??= await makeSandbox(options).catch((error: Error) => {
        add('sandbox defaults', started, error.message);
        return 'The sandbox for it was not closed.';
      });
      if (typeof made === 'string') {
        report.checks.push({ name: check.name, ok: true, durationMs: 0, skipped: made });
        continue;
      }
    }
    const started = performance.now();
    add(check.name, started, await outcomeOf(check, options, made));
  }
  if (made instanceof CheckSandbox) {
    const started = performance.now();
    await made.remove().catch((error: Error) => add('sandbox removed', started, error.message));
  }
  return report;
}

/** Why the check failed, or undefined when it passed. */
async function outcomeOf(check: SmokeCheck, options: Subject, made: CheckSandbox | string | undefined): Promise<string | undefined> {
  const limit = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const context: SmokeContext = {
    ...options,
    signal: limit.signal,
    archon: name => scratchArchon(options, name, limit.signal),
    sandbox: () => {
      if (!check.needsSandbox || !(made instanceof CheckSandbox)) throw new Error(`The check "${check.name}" has to set needsSandbox`);
      return made;
    },
  };
  try {
    await Promise.race([
      check.run(context),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`No result within ${check.timeoutMs / 1000} seconds`));
          limit.abort();
        }, check.timeoutMs);
      }),
    ]);
    return undefined;
  } catch (error) {
    return shorten((error as Error).message, 4000);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns the reason when no sandbox can be made. That is no failure of the version under test.
 * Throws when sbx makes one without the block, because a sandbox for a ticket would be open as well.
 */
async function makeSandbox({ sbx, scratch, sandboxName }: Subject): Promise<CheckSandbox | string> {
  const problem = await sbxProblem(sbx);
  if (sbx === undefined || problem !== undefined) return problem ?? '';
  try {
    return await CheckSandbox.make(sbx, join(scratch, 'sandbox', 'folder'), sandboxName);
  } catch (error) {
    if (error instanceof UnblockedSandbox) throw error;
    return (error as Error).message;
  }
}

async function scratchArchon(
  { release, scratch }: Pick<SmokeContext, 'release' | 'scratch'>,
  name: string,
  signal: AbortSignal
): Promise<Archon> {
  const [home, launch, tmp] = [join(scratch, name), join(scratch, 'launch'), join(scratch, 'tmp')];
  for (const dir of [home, launch, tmp]) mkdirSync(dir, { recursive: true });
  replaceLink(join(home, 'plugins'), join(release, 'archon', 'plugins'));
  if (!existsSync(join(launch, '.git'))) await initRepo(launch);
  return new Archon({ program: archonProgram(release), home, launch, tmp }, signal);
}
