// A ticket with a run, whose agent steps are started from source as Archon starts them, and a Claude plan that the stand-in
// for Claude Code tells of. For test/plan-usage.test.ts and test/usage-steps.test.ts. All figures are made up.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordRunIn, runOf } from '../src/state/runs.ts';
import type { Ref } from '../src/state/tickets.ts';
import { launchStep, prompt, TALK, type Step } from './step.ts';
import { TICKET, ticketFactory } from './ticket-factory.ts';

const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
export const inHours = (hours: number): string => new Date(Date.now() + hours * 3_600_000).toISOString();

interface Start {
  args: string[];
  env: Record<string, string>;
  cwd: string;
}
const linesOf = (path: string): Start[] => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Start) : []);

/** With `codex`, the sandbox has Codex too. */
export async function stepAt({ codex = false }: { codex?: boolean } = {}) {
  const at = await ticketFactory({ sbx: { openai: 'key' } });
  await at.open(TICKET, { codex });
  /** Records a run as running, as an admission does. */
  const begin = (ticket: Ref = TICKET, workflow = 'bugfix') => at.store.transaction(db => recordRunIn(db, ticket, null, workflow));
  const run = begin();
  const home = () => at.sbx.homeOf(at.name());
  const answer = (value: unknown) => writeFileSync(join(home(), 'usage.json'), JSON.stringify(value));
  const launch = (env: Record<string, string> = {}, cwd = at.folder()) => {
    const started = launchStep([process.execPath, '--no-env-file', MAIN, 'agent-step', '--home', at.layout.home, '--', ...TALK], cwd, { WOZKA_SBX: at.sbx.program, ...env });
    started.send({ type: 'control_request', request_id: 'a', request: { subtype: 'initialize' } });
    return started;
  };
  return {
    ...at, run, begin, answer, launch,
    /** What the plan says from now on. */
    plan: (limits: Record<string, { utilization: unknown; resets_at: unknown }>) => answer({ rate_limits: limits }),
    /** The run as it is recorded. */
    recorded: (id = run) => runOf(at.store, id)!,
    /** Each time the figures were asked for, and each start in the worktree. */
    asked: () => linesOf(join(home(), 'asked.jsonl')),
    starts: () => linesOf(join(at.folder(), 'started.jsonl')),
    /** One step with one prompt, up to the end of what it says. When its run waits for a limit, it is ended as the engine does. */
    step: async (text: string, { env, cwd, ofRun = run }: { env?: Record<string, string>; cwd?: string; ofRun?: number } = {}): Promise<Step> => {
      const started = launch(env, cwd);
      started.send(prompt(text));
      let done = false;
      void started.done.then(() => (done = true));
      void started.until(({ subtype }) => subtype === 'session_state_changed').then(() => started.child.stdin.end(), () => {});
      while (!done) {
        if (runOf(at.store, ofRun)?.waitsUntil !== null) started.child.kill('SIGTERM');
        await Bun.sleep(50);
      }
      return await started.done;
    },
  };
}
export type StepAt = Awaited<ReturnType<typeof stepAt>>;
