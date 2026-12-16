import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon, shorten } from './archon.ts';
import { restoreBackup } from './backup.ts';
import { exec } from './exec.ts';
import { archonProgram, git, initRepo, replaceLink, SYSTEM_PATH } from './layout.ts';
import type { Manifest } from './manifest.ts';

/** What a check gets to work with. All folders are scratch folders, never the factory's own. */
export interface SmokeContext {
  manifest: Manifest;
  /** The folder of the release under test. */
  release: string;
  /** An empty folder for this test only. */
  scratch: string;
  /** A copy of the factory's Archon data, on an update. */
  backup?: string | undefined;
  /** Ends when the check is out of time. Pass it to everything that can take long. */
  signal: AbortSignal;
  /** The Archon under test, with its data in the scratch folder `name`. */
  archon(name: string): Promise<Archon>;
}

export interface SmokeCheck {
  name: string;
  timeoutMs: number;
  /** Throws when the check fails. The message is what the user sees. */
  run(context: SmokeContext): Promise<void>;
  /** When present and false, the check is left out. */
  applies?(context: Pick<SmokeContext, 'backup'>): boolean;
}

export interface SmokeReport {
  ok: boolean;
  checks: { name: string; ok: boolean; durationMs: number; output?: string }[];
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
];

async function scratchRepo(scratch: string): Promise<string> {
  const repo = join(scratch, 'repo');
  if (existsSync(repo)) return repo;
  const workflows = join(repo, '.archon', 'workflows');
  mkdirSync(workflows, { recursive: true });
  for (const [name, source] of Object.entries(WORKFLOWS)) writeFileSync(join(workflows, `${name}.yaml`), source);
  await initRepo(repo);
  await git(repo, ['add', '--all']);
  // Archon wants at least one commit in a repo.
  const author = ['-c', 'user.name=wozka', '-c', 'user.email=wozka@example.invalid', '-c', 'commit.gpgSign=false'];
  await git(repo, [...author, 'commit', '--quiet', '--message', 'smoke test']);
  return repo;
}

/** Runs the checks in order. A failed check does not stop the later ones. */
export async function runSmokeTest(
  options: Pick<SmokeContext, 'manifest' | 'release' | 'scratch' | 'backup'>,
  checks: readonly SmokeCheck[] = SMOKE_CHECKS
): Promise<SmokeReport> {
  const report: SmokeReport = { ok: true, checks: [] };
  for (const check of checks) {
    if (check.applies?.(options) === false) continue;
    const started = performance.now();
    const limit = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let output: string | undefined;
    try {
      const context: SmokeContext = {
        ...options,
        signal: limit.signal,
        archon: name => scratchArchon(options, name, limit.signal),
      };
      await Promise.race([
        check.run(context),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`No result within ${check.timeoutMs / 1000} seconds`));
            limit.abort();
          }, check.timeoutMs);
        }),
      ]);
    } catch (error) {
      output = shorten((error as Error).message, 4000);
      report.ok = false;
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Math.round(performance.now() - started);
    report.checks.push({ name: check.name, ok: output === undefined, durationMs, ...(output !== undefined && { output }) });
  }
  return report;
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
