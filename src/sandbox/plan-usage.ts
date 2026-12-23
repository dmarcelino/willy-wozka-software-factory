import type { Claimed, PlanLimit } from '../state/plan.ts';
import { claudeEnvironment, Lines } from './claude-talk.ts';
import type { SandboxDriver } from './driver.ts';
import { BOX_HOME, CLAUDE } from './toolchain.ts';

// How much of the developer's Claude plan is used, asked of Claude Code in a ticket's sandbox, without a model:
// docs/usage.md. A process of its own, because the step's own has the variable set that leaves the figures out. What it
// answers comes from a sandbox, so src/state/plan.ts bounds it.

const TIME_LIMIT_MS = 15_000;
/** How long it gets to end by itself once it has answered. The sandbox is stopped after the step in any case. */
const LAST_MS = 2_000;
const FOLDER = `${BOX_HOME}/.wozka/plan-usage`;
/**
 * Starts Claude Code in an empty folder outside the worktree, so that no setting, hook or file of the repo takes part, and
 * with a configuration that holds only which account is signed in. Its usual one keeps the figures it last read, and gives
 * those again. The sign-in itself is the sandbox's own.
 */
const START = `
import json, os, shutil, sys
folder, *program = sys.argv[1:]
home, config, work = os.path.expanduser('~'), folder + '/config', folder + '/work'
shutil.rmtree(folder, ignore_errors=True)
os.makedirs(config)
os.mkdir(work)
try:
    account = json.load(open(home + '/.claude.json')).get('oauthAccount')
except Exception:
    account = None
json.dump({'oauthAccount': account}, open(config + '/.claude.json', 'w'))
os.symlink(home + '/.claude/.credentials.json', config + '/.credentials.json')
os.environ['CLAUDE_CONFIG_DIR'] = config
os.chdir(work)
os.execv(program[0], program)
`;
const ARGS = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--strict-mcp-config'];
const NAMES: Readonly<Record<PlanLimit, string>> = { five_hour: 'five_hour', weekly: 'seven_day' };

export interface AskOptions {
  driver: SandboxDriver;
  /** The environment Archon started the step with. */
  env: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal | undefined;
  timeLimitMs?: number | undefined;
}

/** Asks Claude Code in an opened sandbox for the two limits of the plan. Undefined when it does not answer, or in no known form. Never throws. */
export async function askPlanUse({ driver, env, signal, timeLimitMs = TIME_LIMIT_MS }: AskOptions, name: string): Promise<Partial<Record<PlanLimit, Claimed>> | undefined> {
  // Without it, Claude Code answers without figures. No other site is open for it than for a step.
  const { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: _, ...variables } = claudeEnvironment(env);
  let answered: (answer: unknown) => void;
  const answer = new Promise<unknown>(resolve => void (answered = resolve));
  const lines = new Lines(line => {
    const response = responseIn(line);
    if (response?.request_id === 'usage') answered(response.response);
  });
  const claude = driver.flow(name, ['/usr/bin/python3', '-I', '-c', START, FOLDER, CLAUDE, ...ARGS], {
    env: { ...variables, DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' },
    folder: BOX_HOME,
    onOutput: chunk => lines.push(chunk),
  });
  const ended = claude.ended.then(() => undefined, () => undefined);
  const stopped = new Promise<undefined>(resolve => {
    if (signal?.aborted) resolve(undefined);
    signal?.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(resolve => void (timer = setTimeout(() => resolve(undefined), timeLimitMs)));
  try {
    for (const [id, request] of [['start', { subtype: 'initialize' }], ['usage', { subtype: 'get_usage', skip_behaviors: true }]] as const) {
      void claude.write(`${JSON.stringify({ type: 'control_request', request_id: id, request })}\n`);
    }
    return claimedIn(await Promise.race([answer, ended, stopped, late]));
  } finally {
    clearTimeout(timer);
    claude.end();
    await Promise.race([ended, Bun.sleep(LAST_MS)]);
    claude.signal('SIGKILL');
  }
}

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields | undefined => (typeof value === 'object' && value !== null ? (value as Fields) : undefined);

function responseIn(line: string): Fields | undefined {
  try {
    const message = fieldsOf(JSON.parse(line));
    return message?.type === 'control_response' ? fieldsOf(message.response) : undefined;
  } catch {
    return undefined;
  }
}

function claimedIn(answer: unknown): Partial<Record<PlanLimit, Claimed>> | undefined {
  const limits = fieldsOf(fieldsOf(answer)?.rate_limits);
  if (limits === undefined) return undefined;
  const found = (Object.entries(NAMES) as [PlanLimit, string][]).flatMap(([name, field]) => {
    const limit = fieldsOf(limits[field]);
    return limit === undefined ? [] : [[name, { used: limit.utilization, resetsAt: limit.resets_at }] as const];
  });
  return found.length === 0 ? undefined : Object.fromEntries(found);
}
