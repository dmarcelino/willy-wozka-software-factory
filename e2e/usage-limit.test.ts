// A limit of the Claude plan with the real Archon and the compiled factory, and a script in the place of Claude Code that
// says what Claude Code says there by its types: nobody has seen it at a real limit. The second part is about Archon alone, with
// nothing of the factory between the two. Needs no Docker and uses no model: docs/testing.md says how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { RUN_CONFIG } from '../src/engine/archon-engine.ts';
import { initRepo } from '../src/git.ts';
import { latestRun } from '../src/state/runs.ts';
import { findTicket } from '../src/state/tickets.ts';
import { WORK_FAILED_COMMENT } from '../src/work/notices.ts';
import { tempDir } from '../test/helpers.ts';
import { REPO, ticketFactory, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';
import { bugfixFactory, FIX, REVIEW } from './bugfix-factory.ts';

setDefaultTimeout(300_000);

const CLAUDE = join(import.meta.dir, '..', 'test', 'stand-in-claude.py');

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** An agent that meets the five-hour limit, which resets then. `script` runs between the event and the error. */
const limitedUntil = (reset: string, script: string) => {
  const event = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse(reset) / 1000 }, uuid: 'example', session_id: 'example' };
  return `SAY{${JSON.stringify(event)}}SAY SH{${script}}SH ERROR{rate_limit}ERROR`;
};
/** In three hours, in whole seconds as Claude Code gives it. */
const inThreeHours = () => new Date((Math.floor(Date.now() / 1000) + 3 * 3600) * 1000).toISOString();

interface ArchonRun {
  workflow_name: string;
  status: string;
  working_path: string;
  metadata: Record<string, unknown> | null;
}
/** Archon's runs of a workflow, or all, in every status. */
const runsIn = async (archon: Archon, workflow?: string) => ((await archon.json(['workflow', 'runs', '--all'])).runs as ArchonRun[]).filter(run => workflow === undefined || run.workflow_name === workflow);

const lines = (path: string) => readFileSync(path, 'utf8').trim().split('\n').length;

describe('a limit of the plan during a bugfix', () => {
  test('in its second agent step: the run ends within a minute and waits, no run of Archon\'s is left open, and after the reset it goes on in the same worktree', async () => {
    const at = await bugfixFactory(stops);
    const { ref } = await at.routed();
    const comments = at.gitHub.comments.length;
    const reset = inThreeHours();
    const [fixes, met] = [join(at.marks, 'fixes'), join(at.marks, 'met')];
    at.commands({ 'bugfix.md': FIX(`echo fix >> '${fixes}'; `), 'review-change.md': `Review.\n\n${limitedUntil(reset, `touch '${met}'`)}\n` });
    await at.pass();
    const limited = latestRun(at.store, ref)!;
    expect(limited).toMatchObject({ workflow: 'bugfix', state: 'interrupted', reason: 'usage-limit', waitsUntil: reset });
    expect(Date.parse(limited.endedAt!) - statSync(met).mtimeMs).toBeLessThan(60_000);
    expect(at.store.transaction(db => db.query('SELECT name, used, resets_at FROM plan_limit').all())).toEqual([{ name: 'five_hour', used: 100, resets_at: reset }]);
    // Ended from outside, as for a cancel: neither waiting nor open.
    expect(await runsIn(at.archon, 'bugfix')).toMatchObject([{ status: 'failed', metadata: { stop_reason: { reason: 'process_terminated', signal: 'SIGINT' } } }]);
    expect((await runsIn(at.archon)).filter(({ status }) => ['paused', 'running', 'pending'].includes(status))).toEqual([]);
    // Nobody is told that anything failed. That runs are held is said once for all tickets.
    const ofTicket = () => at.err.filter(line => line.startsWith(`${REPO} #`));
    expect(ofTicket()).toEqual([]);
    expect(at.gitHub.comments).toHaveLength(comments);
    expect(findTicket(at.store, ref)?.stage).toBe('build');

    // Before the reset, nothing starts.
    await at.pass();
    expect(latestRun(at.store, ref)).toEqual(limited);
    expect(lines(fixes)).toBe(1);

    const past = new Date(Date.now() - 1_000).toISOString();
    at.store.transaction(db => {
      db.run('UPDATE plan_limit SET resets_at = ?', [past]);
      db.run('UPDATE run SET waits_until = ? WHERE id = ?', [past, limited.id]);
    });
    at.commands({ 'review-change.md': REVIEW });
    await at.pass();
    expect(latestRun(at.store, ref)).toMatchObject({ workflow: 'bugfix', state: 'succeeded', continues: limited.id, waitsUntil: null });
    expect(lines(fixes)).toBe(2);
    // The same folder for Archon, and what was committed before the limit is what is pushed.
    const worktree = realpathSync(at.worktreeOf(ref));
    expect((await runsIn(at.archon, 'bugfix')).map(({ status, working_path }) => ({ status, working_path })).sort((a, b) => a.status.localeCompare(b.status))).toEqual([
      { status: 'completed', working_path: worktree },
      { status: 'failed', working_path: worktree },
    ]);
    expect((await at.subjects(ref)).filter(subject => subject === 'Fix the cart total')).toHaveLength(1);
    expect(at.gitHub.pulls).toMatchObject([{ title: 'Fix the cart total', draft: false, state: 'open' }]);
    expect(findTicket(at.store, ref)?.stage).toBe('review');
    expect(ofTicket()).toEqual([]);
    expect(at.gitHub.comments.slice(comments).filter(({ body }) => body.startsWith(WORK_FAILED_COMMENT))).toEqual([]);
  });
});

describe('Archon itself at a limit, with nothing of the factory between it and Claude Code', () => {
  test("with the engine's file for each run, the run fails by itself at once; control: without the file, Archon waits for the reset and keeps the folder", async () => {
    const { layout, sbx } = await ticketFactory();
    await installAgents(layout, sbx.program);
    const archon = new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: CLAUDE });
    const reset = inThreeHours();
    const source = tempDir();
    const config = join(source, 'run-config.yaml');
    const agent = (name: string) => `name: ${name}\ndescription: For a test.\nnodes:\n  - id: a\n    provider: claude\n    prompt: |\n      ${limitedUntil(reset, 'true')}\n`;
    writeFiles(source, { '.archon/workflows/fails.yaml': agent('fails'), '.archon/workflows/waits.yaml': agent('waits'), 'run-config.yaml': RUN_CONFIG });
    const start = async (name: string, more: string[] = []) => {
      const folder = join(tempDir(), name);
      mkdirSync(folder);
      await initRepo(folder);
      const args = ['workflow', 'run', name, '--cwd', folder, '--no-worktree', '--workflow-source', source, ...more];
      const run = archon.start(args);
      let ended = false;
      stops.push(async () => {
        run.signal('SIGKILL');
        await run.ended;
      });
      return { ...run, args, since: Date.now(), ended: run.ended.finally(() => void (ended = true)), hasEnded: () => ended };
    };
    // Side by side, so that the machine is as busy for one as for the other.
    const [fails, waits] = [await start('fails', ['--config', config]), await start('waits')];
    expect((await fails.ended).code).toBe(1);
    const took = Date.now() - fails.since;
    expect(took).toBeLessThan(60_000);
    expect(await runsIn(archon, 'fails')).toMatchObject([{ status: 'failed', metadata: { stop_reason: { reason: 'node_error' } } }]);

    const paused = { status: 'paused', metadata: { pause_cause: 'quota', wait: { kind: 'quota', nodeId: 'a', resumeAt: reset } } };
    while (!waits.hasEnded() && (await runsIn(archon, 'waits'))[0]?.status !== 'paused' && Date.now() - waits.since < 60_000) await Bun.sleep(100);
    // Twice as long as the other one needed.
    await Bun.sleep(Math.max(0, waits.since + 2 * took - Date.now()));
    expect(waits.hasEnded()).toBe(false);
    expect(await runsIn(archon, 'waits')).toMatchObject([paused]);
    // Ended from outside only now, it stays paused, and no other run gets its folder.
    waits.signal('SIGINT');
    expect(await waits.ended).toMatchObject({ code: null });
    expect(await runsIn(archon, 'waits')).toMatchObject([paused]);
    const next = await archon.run([...waits.args, '--no-wait']);
    expect(next.code).toBe(1);
    expect(next.stdout + next.stderr).toContain('Workflow already active on this path (paused): waits');
    expect(Bun.spawnSync(['/usr/bin/pgrep', '-f', layout.home]).stdout.toString()).toBe('');
  });
});
