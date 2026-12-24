import { spawn } from 'node:child_process';
import { createReadStream, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { type Agent, AGENTS } from '../agents.ts';
import { layoutOf } from '../layout.ts';
import { runAgentStep } from '../sandbox/agent-step.ts';
import { runCodexStep } from '../sandbox/codex-step.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { openStore } from '../state/store.ts';
import { type Command, UsageError } from './command.ts';
import { self } from './self.ts';

const NAME = 'agent-step';

/**
 * What Archon starts in the place of Claude Code, and with `--agent codex` in the place of Codex: docs/sandboxes.md. Archon kills what it started a few seconds
 * after its last message, also when the sandbox is not stopped yet. So this only starts a second one, the keeper,
 * which Archon does not know. The keeper has the output, and Archon waits for the end of that.
 */
export const agentStep: Command = {
  name: NAME,
  summary: "Run Claude Code or Codex in the sandbox of the ticket whose folder it is for",
  internal: true,
  options: {
    home: { type: 'string', value: 'folder', help: "The factory's folder" },
    agent: { type: 'string', value: 'name', help: 'The agent to run: claude, the default, or codex' },
    keeper: { type: 'boolean', help: 'Set by this command for the second program it starts' },
  },
  async run(argv, { env }) {
    const end = argv.indexOf('--');
    if (end < 0) throw new UsageError("The arguments for the agent have to follow after '--'", NAME);
    const { values } = parseArgs({ args: argv.slice(0, end), options: { home: { type: 'string' }, agent: { type: 'string', default: 'claude' }, keeper: { type: 'boolean' } } });
    if (values.home === undefined || !isAbsolute(values.home)) throw new UsageError("--home has to name the factory's folder by its full path", NAME);
    const agent = AGENTS.find(name => name === values.agent);
    if (agent === undefined) throw new UsageError(`--agent has to be one of ${AGENTS.join(', ')}`, NAME);
    if (!values.keeper) return await startKeeper(argv);
    return await keep(realpathSync(values.home), agent, argv.slice(end + 1), env);
  },
};

/** Starts the keeper, tells it when to stop, and waits for it. The keeper also notices when this program is killed. */
function startKeeper(argv: readonly string[]): Promise<number> {
  const parent = process.ppid;
  const [program, ...first] = self();
  const keeper = spawn(program!, [...first, NAME, '--keeper', ...argv], { stdio: ['inherit', 'inherit', 'inherit', 'pipe'], detached: true });
  const line = keeper.stdio[3] as Writable;
  line.on('error', () => {});
  const stop = () => void line.write('stop\n');
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(name, stop);
  const watch = setInterval(() => {
    if (process.ppid !== parent) stop();
  }, 1_000);
  return new Promise((resolve, reject) => {
    keeper.once('error', reject);
    keeper.once('exit', code => {
      clearInterval(watch);
      line.destroy();
      resolve(code ?? 1);
    });
  });
}

async function keep(home: string, agent: Agent, args: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  const stopping = new AbortController();
  const line = createReadStream('', { fd: 3, autoClose: false });
  for (const event of ['data', 'end', 'error']) line.on(event, () => stopping.abort());
  // Only `stop` ends this: it has to leave the sandbox stopped.
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(name, () => stopping.abort());
  process.stdout.on('error', () => stopping.abort());
  const error = (text: string | Uint8Array) => void (text.length > 0 && process.stderr.write(text));
  let code = 1;
  try {
    const layout = layoutOf(home);
    const store = openStore(layout);
    const driver = new SbxDriver({ program: env.WOZKA_SBX || undefined });
    code = await (agent === 'codex' ? runCodexStep : runAgentStep)({
      layout, store, driver, args, env, error,
      cwd: process.cwd(),
      input: process.stdin,
      output: data => new Promise((resolve, reject) => void process.stdout.write(data, problem => (problem ? reject(problem) : resolve()))),
      stop: stopping.signal,
    });
    store.close();
  } catch (problem) {
    error(`Error: ${(problem as Error).message}\n`);
  }
  // Input and the line to the first program are still open, and would keep this one running.
  await new Promise(resolve => process.stderr.write('', resolve));
  process.exit(code);
}
