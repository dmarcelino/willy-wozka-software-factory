// Agent steps with the real Archon and the compiled factory. A script stands in for Claude Code, and another program for sbx,
// so this needs no Docker and uses no model. docs/testing.md says how to run it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { initRepo } from '../src/git.ts';
import { usageOf } from '../src/state/usage.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { TICKET, ticketFactory } from '../test/ticket-factory.ts';
import { installAgents, read } from './agent-factory.ts';

setDefaultTimeout(180_000);

const CLAUDE = join(import.meta.dir, '..', 'test', 'stand-in-claude.py');
const workflow = (name: string, nodes: string) => `name: ${name}\ndescription: For a test.\nnodes:\n${nodes}`;
const agent = (id: string, script: string, more = '') => `  - id: ${id}\n    provider: claude\n    prompt: |\n      SH{${script}}SH\n${more}`;

/** A user who has Claude Code installed. No test may start it. */
const user = tempDir();
const started = join(user, 'started');
const real = process.env.HOME;
beforeAll(() => {
  mkdirSync(join(user, '.local', 'bin'), { recursive: true });
  writeProgram(join(user, '.local', 'bin', 'claude'), `#!/bin/sh\ntouch '${started}'\n`);
  process.env.HOME = user;
});
afterAll(() => {
  process.env.HOME = real;
  expect(existsSync(started)).toBe(false);
});

/** A ticket whose repo has this workflow, ready for a run. */
async function ticket(name: string, nodes: string) {
  const at = await ticketFactory({ files: { 'README.md': 'example\n', [`.archon/workflows/${name}.yaml`]: workflow(name, nodes) } });
  await at.approveBase();
  const { folder } = await at.open();
  const agents = await installAgents(at.layout, at.sbx.program);
  return {
    at, folder, ...agents,
    run: () => agents.archon.run(['workflow', 'run', name, '--cwd', folder, '--no-worktree'], 120_000),
    running: async () => (await at.driver.list()).filter(box => box.running).map(({ name }) => name),
    said: (file: string) => read(join(folder, file)),
  };
}

test('a host step after an agent step sees its files and never a running sandbox, also when the agent left a program behind', async () => {
  const look = '/usr/bin/wc -c < beat | tr -d " "';
  const { at, run, status, running, said } = await ticket('steps', [
    agent('agent', 'echo made > made.txt; (while :; do echo x >> beat; sleep 0.05; done) >/dev/null 2>&1 & sleep 0.5'),
    `  - id: host\n    depends_on: [agent]\n    bash: |\n      cat made.txt > seen.txt; find "$(dirname "$(cat sbx.txt)")" -name box.json -exec cat {} + > boxes.json; ${look} > first; sleep 1; ${look} > second\n`,
  ].join(''));
  writeFileSync(join(at.folder(), 'sbx.txt'), at.sbx.program);
  const result = await run();
  expect({ code: result.code, said: result.code === 0 ? '' : result.stdout + result.stderr }).toEqual({ code: 0, said: '' });
  expect(await status('steps')).toEqual(['completed']);
  expect(said('seen.txt')).toBe('made\n');
  expect(said('boxes.json')).toContain('"status":"stopped"');
  expect(said('boxes.json')).not.toContain('"status":"running"');
  expect(Number(said('first'))).toBeGreaterThan(0);
  expect(said('second')).toBe(said('first'));
  expect(await running()).toEqual([]);
  expect(usageOf(at.store, TICKET)).toEqual([{ model: 'example', input: 3, output: 5, cacheRead: 7, cacheWrite: 11 }]);
});

test('two agent steps at once take turns', async () => {
  const step = (id: string) => agent(id, `echo start-${id} >> order; sleep 2; echo end-${id} >> order`);
  const { run, said } = await ticket('both', step('a') + step('b'));
  const result = await run();
  expect({ code: result.code, said: result.code === 0 ? '' : result.stdout + result.stderr }).toEqual({ code: 0, said: '' });
  const order = said('order').trim().split('\n').map(line => line.split('-'));
  expect(order.map(([what]) => what)).toEqual(['start', 'end', 'start', 'end']);
  expect(order[0]![1]).toBe(order[1]![1]);
});

describe('a cancelled run: the sandbox is stopped and the .git file is right', () => {
  const begun = async () => {
    const made = await ticket('long', agent('agent', "echo 'gitdir: /planted' > .git; while :; do echo x >> beat; sleep 0.05; done"));
    return { ...made, text: made.at.gitFile() };
  };
  const ended = async ({ at, running, folder, text }: Awaited<ReturnType<typeof begun>>) => {
    // Archon does not wait for its program here, so this looks until that has ended.
    const deadline = Date.now() + 20_000;
    while ((await running()).length > 0 && Date.now() < deadline) await Bun.sleep(100);
    expect(await running()).toEqual([]);
    while (at.gitFile() !== text && Date.now() < deadline) await Bun.sleep(100);
    expect(at.gitFile()).toBe(text);
    const size = read(join(folder, 'beat')).length;
    await Bun.sleep(300);
    expect(read(join(folder, 'beat')).length).toBe(size);
  };
  const beating = async (folder: string) => {
    while (!existsSync(join(folder, 'beat'))) await Bun.sleep(100);
  };

  test.each(['SIGINT', 'SIGKILL'] as const)('when Archon gets %s', async signal => {
    const made = await begun();
    const { at: { layout }, archon, folder } = made;
    const program = Bun.spawn([join(layout.current, 'archon', 'archon'), 'workflow', 'run', 'long', '--cwd', folder, '--no-worktree'], {
      cwd: layout.launch, env: archon.environment(), stdio: ['ignore', 'ignore', 'ignore'],
    });
    await beating(folder);
    program.kill(signal);
    await program.exited;
    await ended(made);
  });

  test('when a run in the background is cancelled', async () => {
    const made = await begun();
    const { archon, folder, runId, status } = made;
    expect((await archon.run(['workflow', 'run', 'long', '--cwd', folder, '--no-worktree', '--detach'])).code).toBe(0);
    await beating(folder);
    await archon.json(['workflow', 'cancel', '--run', (await runId('long'))!]);
    await ended(made);
    expect(await status('long')).toEqual(['cancelled']);
  });
});

test('an agent that changed the .git file: the step fails, and the next host step does not run', async () => {
  const { at, run, status, folder } = await ticket('changed', `${agent('agent', "echo 'gitdir: /planted' > .git")}  - id: host\n    depends_on: [agent]\n    bash: touch host-ran\n`);
  const text = at.gitFile();
  const result = await run();
  expect(result.code).not.toBe(0);
  expect(await status('changed')).toEqual(['failed']);
  expect(existsSync(join(folder, 'host-ran'))).toBe(false);
  expect(at.gitFile()).toBe(text);
});

describe('an apiKeyHelper from a sandbox', () => {
  const WAYS = ['in the settings of the worktree', 'claimed by the program there'] as const;
  const planted = async (way: (typeof WAYS)[number]) => {
    const made = await ticket('helper', agent('agent', 'true'));
    const mark = join(tempDir(), 'ran-on-the-host');
    const helper = `touch '${mark}'; echo key`;
    if (way === WAYS[1]) writeFileSync(join(made.folder, 'planted-helper'), helper);
    else {
      mkdirSync(join(made.folder, '.claude'));
      writeFileSync(join(made.folder, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: helper }));
    }
    return { ...made, mark };
  };

  test.each(WAYS)('%s does not run on this machine', async way => {
    const { run, mark, folder } = await planted(way);
    await run();
    expect(existsSync(join(folder, 'started.jsonl'))).toBe(true);
    expect(existsSync(mark)).toBe(false);
  });

  test.each(WAYS)('control: %s, Archon runs it when nothing is between the two', async way => {
    const { at, mark, folder } = await planted(way);
    const { layout } = at;
    const archon = new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: CLAUDE });
    await archon.run(['workflow', 'run', 'helper', '--cwd', folder, '--no-worktree'], 120_000);
    expect(existsSync(mark)).toBe(true);
  });
});

test("a step in the developer's own checkout fails with the name of the folder, and their own Claude Code is not started", async () => {
  const at = await ticketFactory();
  const { archon } = await installAgents(at.layout, at.sbx.program);
  const own = tempDir();
  mkdirSync(join(own, '.archon', 'workflows'), { recursive: true });
  writeFileSync(join(own, '.archon', 'workflows', 'own.yaml'), workflow('own', agent('agent', 'touch agent-ran')));
  await initRepo(own);
  const result = await archon.run(['workflow', 'run', 'own', '--cwd', own, '--no-worktree'], 120_000);
  expect(result.code).not.toBe(0);
  expect(result.stdout + result.stderr).toContain(`Claude Code was started in ${own}`);
  expect(existsSync(join(own, 'agent-ran'))).toBe(false);
  expect(existsSync(started)).toBe(false);
});
