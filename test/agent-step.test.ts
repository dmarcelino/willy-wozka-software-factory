import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import pins from '../pins.json';
import { runAgentStep } from '../src/sandbox/agent-step.ts';
import { claudeArguments, claudeEnvironment, continued, isTalk, Lines, Talk, usageIn } from '../src/sandbox/claude-talk.ts';
import type { SandboxDriver } from '../src/sandbox/driver.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { openTriage } from '../src/sandbox/ticket-sandbox.ts';
import { moveTicket } from '../src/state/tickets.ts';
import { usageOf } from '../src/state/usage.ts';
import { initRepo } from '../src/git.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { withWork } from '../src/sandbox/ticket-sandbox.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { Git } from '../src/git.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { isIdle, isResult, launchStep, type Message, prompt, type Step, TALK } from './step.ts';
import { OTHER, REPO, TICKET, ticketFactory, type TicketFactory } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
/** Starts the program from source, as Archon does with that of a release. */
const launch = (at: TicketFactory, args: readonly string[], { cwd = at.folder(), env = {} }: { cwd?: string; env?: Record<string, string> } = {}) =>
  launchStep([process.execPath, '--no-env-file', MAIN, 'agent-step', '--home', at.layout.home, '--', ...args], cwd, { WOZKA_SBX: at.sbx.program, ...env });

/** One step with one prompt. */
async function step(at: TicketFactory, text: string, more: { args?: string[]; cwd?: string; env?: Record<string, string> } = {}): Promise<Step> {
  const running = launch(at, [...TALK, ...(more.args ?? [])], more);
  running.send({ type: 'control_request', request_id: 'a', request: { subtype: 'initialize' } });
  running.send(prompt(text));
  await running.until(isIdle).catch(() => {});
  running.child.stdin.end();
  return await running.done;
}
const starts = (folder: string) => readFileSync(join(folder, 'started.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; env: Record<string, string>; cwd: string });
const running = async (at: TicketFactory) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
const untilFile = async (path: string) => {
  while (!existsSync(path)) await Bun.sleep(50);
};

describe('a step', () => {
  let at: TicketFactory;
  beforeEach(async () => {
    at = await ticketFactory();
    await at.open();
  });

  test('runs in the sandbox of the ticket, in the same folder, and its output comes as it is said', async () => {
    const { code, messages, stderr } = await step(at, 'SH{echo made > made.txt; echo $STAND_IN_BOX}SH');
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(readFileSync(join(at.folder(), 'made.txt'), 'utf8')).toBe('made\n');
    expect(messages.find(({ type }) => type === 'result')).toMatchObject({ result: `${at.name()}\n` });
    expect(messages.map(({ type }) => type)).toEqual(['control_response', 'system', 'assistant', 'result', 'system']);
    expect(await running(at)).toEqual([]);
  });

  test('passes in only what the factory names, and the bypass mode is replaced', async () => {
    await step(at, 'x', { env: { GH_TOKEN: 'made-up', ANTHROPIC_API_KEY: 'made-up', CLAUDE_CODE_OAUTH_TOKEN: 'made-up', SOMETHING: 'made-up', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } });
    const [{ args, env, cwd }] = starts(at.folder()) as [ReturnType<typeof starts>[0]];
    expect(args).toEqual(['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode=auto']);
    expect(cwd).toBe(at.folder());
    expect(env).toMatchObject({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' });
    expect(JSON.stringify(env)).not.toContain('made-up');
    expect(env.SOMETHING).toBeUndefined();
    expect(env.WOZKA_SBX).toBeUndefined();
  });

  test('a file of this machine in the arguments is refused before anything starts', async () => {
    const file = join(tempDir(), 'mcp.json');
    writeFileSync(file, '{}');
    const { code, stderr } = await step(at, 'x', { args: ['--mcp-config', file] });
    expect(code).toBe(1);
    expect(stderr).toContain(`with the file ${file} of this machine`);
    expect(existsSync(join(at.folder(), 'started.jsonl'))).toBe(false);
  });

  test('the output stays open until the sandbox is stopped, also when the program Archon knows is killed', async () => {
    for (const kill of [false, true]) {
      rmSync(join(at.folder(), 'beat'), { force: true });
      const step = launch(at, TALK);
      step.send(prompt(`SH{(while :; do echo x >> beat; sleep 0.05; done) >/dev/null 2>&1 & sleep 0.3}SH`));
      await (kill ? step.until(isResult) : step.until(isIdle));
      // Archon ends the step at that line, so nothing may run any more.
      if (!kill) expect(await running(at)).toEqual([]);
      step.child.stdin.end();
      if (kill) step.child.kill('SIGKILL');
      await step.done;
      const size = readFileSync(join(at.folder(), 'beat')).length;
      expect(await running(at)).toEqual([]);
      await Bun.sleep(300);
      expect(readFileSync(join(at.folder(), 'beat')).length).toBe(size);
    }
  });

  test('that changed the .git file fails, and the file is right before the output ends', async () => {
    const [text, name] = [at.gitFile(), at.name()];
    const { code, stderr, messages } = await step(at, `SH{echo 'gitdir: /planted' > .git}SH`);
    expect(code).toBe(1);
    expect(messages.filter(isResult)).toHaveLength(1);
    // Archon would take the step for done at this line.
    expect(messages.filter(isIdle)).toEqual([]);
    expect(stderr).toContain('used root to change');
    expect(at.gitFile()).toBe(text);
    expect(await at.sbx.sandboxes()).not.toContain(name);
    // The next one works, in a new sandbox.
    expect((await step(at, 'x')).code).toBe(0);
    expect(at.name()).not.toBe(name);
  });

  test("Claude Code's own failure is passed on", async () => {
    expect((await step(at, 'EXIT{7}EXIT')).code).toBe(7);
  });

  test('two at once take turns, and the question about plugins is answered meanwhile', async () => {
    expect(JSON.parse((await launch(at, ['plugin', 'list', '--json']).done).stdout)).toEqual([{ id: 'example@stand-in' }]);
    const times = (name: string) => `SH{echo start-${name} >> order; sleep 1; echo end-${name} >> order}SH`;
    await Promise.all([step(at, times('a')), step(at, times('b'))]);
    const order = readFileSync(join(at.folder(), 'order'), 'utf8').trim().split('\n').map(line => line.split('-'));
    expect(order.map(([what]) => what)).toEqual(['start', 'end', 'start', 'end']);
    expect(order[0]![1]).toBe(order[1]![1]);

    const long = launch(at, TALK);
    long.send(prompt('SH{touch long; while [ -e long ]; do sleep 0.1; done}SH'));
    await untilFile(join(at.folder(), 'long'));
    const starts0 = starts(at.folder()).length;
    const { code, stdout } = await launch(at, ['plugin', 'list', '--json']).done;
    expect([code, JSON.parse(stdout)]).toEqual([0, [{ id: 'example@stand-in' }]]);
    expect(starts(at.folder())).toHaveLength(starts0);
    rmSync(join(at.folder(), 'long'));
    await long.until(isIdle);
    long.child.stdin.end();
    expect((await long.done).code).toBe(0);
  });

  test('the question about plugins is answered also when the sandbox was made again for the step that has it now', async () => {
    expect((await launch(at, ['plugin', 'list', '--json']).done).code).toBe(0);
    // It fails its check, and its sandbox goes.
    expect((await step(at, "SH{echo 'gitdir: /planted' > .git}SH")).code).toBe(1);
    const long = launch(at, TALK);
    long.send(prompt('SH{touch long; while [ -e long ]; do sleep 0.1; done}SH'));
    await untilFile(join(at.folder(), 'long'));
    // Archon asks before it tries the first one again, and gives that step up for good after a minute.
    const asked = launch(at, ['plugin', 'list', '--json']);
    const answer = await Promise.race([asked.done, Bun.sleep(40_000)]);
    rmSync(join(at.folder(), 'long'));
    await long.until(isIdle);
    long.child.stdin.end();
    await Promise.all([long.done, asked.done]);
    expect(answer?.stdout).toBe('[{"id": "example@stand-in"}]\n');
  });

  test('anything that is no talk is passed on as it is', async () => {
    const { code, stdout } = await launch(at, ['--version']).done;
    expect([code, stdout]).toEqual([0, `${pins.claude.version} (Claude Code)\n`]);
  });
});

describe('where there is no ticket, nothing runs', () => {
  test("in the developer's own checkout, with a program for Claude Code on this machine", async () => {
    const at = await ticketFactory();
    await at.open();
    const own = tempDir();
    await initRepo(own);
    for (const cwd of [own, at.layout.worktrees, at.layout.home]) {
      const { code, stdout, stderr } = await step(at, 'x', { cwd });
      expect([code, stdout]).toEqual([1, '']);
      expect(stderr).toContain(`Claude Code was started in ${cwd}. That is not the worktree of an open ticket`);
      expect(existsSync(join(cwd, 'started.jsonl'))).toBe(false);
    }
  });

  test('in the worktree of a ticket that has ended', async () => {
    const at = await ticketFactory();
    await at.open();
    moveTicket(at.store, TICKET, 'triage', 'ended');
    expect((await step(at, 'x')).stderr).toContain('not the worktree of an open ticket');
  });

  test('when sbx does not run, and when it is not there', async () => {
    const at = await ticketFactory();
    await at.open();
    expect(await step(at, 'x', { env: { WOZKA_SBX: '' } })).toMatchObject({ code: 1, stderr: expect.stringContaining('No sandbox can be used.') });
    at.sbx.change({ service: 'unavailable' });
    expect(await step(at, 'x')).toMatchObject({ code: 1, stderr: expect.stringContaining('sbx is not ready') });
    expect(existsSync(join(at.folder(), 'started.jsonl'))).toBe(false);
  });

  test('when nobody is signed in to Claude', async () => {
    const at = await ticketFactory();
    await at.open();
    at.sbx.change({ claudeSignIn: false });
    expect((await step(at, 'x')).stderr).toContain('sbx run claude');
  });
});

describe('a triage', () => {
  test('runs in the light sandbox, and its tokens count for the ticket', async () => {
    const at = await ticketFactory();
    const { folder } = await openTriage(at.options, TICKET, { repo: REPO });
    // The stand-in isolates nothing, so the program can write its notes there.
    const { code, stderr } = await step(at, 'SH{cat README.md}SH', { cwd: folder });
    expect([code, stderr]).toEqual([0, '']);
    expect(usageOf(at.store, TICKET)).toEqual([{ model: 'example', input: 3, output: 5, cacheRead: 7, cacheWrite: 11 }]);
    expect(await running(at)).toEqual([]);
  });
});

describe('cancelling', () => {
  test.each(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL'] as const)('with %s in the middle of the work: what the agent started has ended, and .git is checked', async signal => {
    const at = await ticketFactory();
    await at.open();
    const text = at.gitFile();
    const step = launch(at, TALK);
    step.send(prompt(`SH{echo 'gitdir: /planted' > .git; while :; do echo x >> beat; sleep 0.05; done}SH`));
    await untilFile(join(at.folder(), 'beat'));
    const asked = performance.now();
    step.child.kill(signal);
    const { code } = await step.done;
    expect(code).not.toBe(0);
    expect(performance.now() - asked).toBeLessThan(8_000);
    expect(at.gitFile()).toBe(text);
    expect(await running(at)).toEqual([]);
    const size = readFileSync(join(at.folder(), 'beat')).length;
    await Bun.sleep(300);
    expect(readFileSync(join(at.folder(), 'beat')).length).toBe(size);
  });

  test.each([['--version'], TALK])('escape: before the call that starts the agent has come to sbx: it does not start the stopped sandbox again (%s)', async (...args) => {
    const at = await ticketFactory();
    await at.open();
    at.sbx.change({ claude: writeProgram(join(tempDir(), 'claude'), '#!/bin/sh\nexec sleep 60\n') });
    const late = new SbxDriver({ program: writeProgram(join(tempDir(), 'sbx'), `#!/bin/sh\nsleep 2\nexec '${at.sbx.program}' "$@"\n`) });
    const stop = new AbortController();
    const driver: SandboxDriver = Object.create(at.driver, {
      flow: {
        value: (...call: Parameters<SandboxDriver['flow']>) => {
          stop.abort();
          return late.flow(...call);
        },
      },
    });
    const code = await runAgentStep({ layout: at.layout, store: at.store, driver, args, env: {}, cwd: at.folder(), stop: stop.signal, input: Readable.from([]), output: async () => {}, error: () => {} });
    expect(code).toBe(143);
    expect(await running(at)).toEqual([]);
    await Bun.sleep(3_000);
    expect(await running(at)).toEqual([]);
  });

  test('when Archon itself is gone', async () => {
    const at = await ticketFactory();
    await at.open();
    // A shell in the place of Archon, which is killed and leaves the program behind.
    const archon = spawn('/bin/sh', ['-c', 'sleep 40 | "$@" > /dev/null 2>&1 & wait', 'sh', process.execPath, '--no-env-file', MAIN, 'agent-step', '--home', at.layout.home, '--', '--version'], {
      cwd: at.folder(), env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', WOZKA_SBX: at.sbx.program }, stdio: 'ignore',
    });
    at.sbx.change({ claude: '/usr/bin/yes' });
    while ((await running(at)).length === 0) await Bun.sleep(50);
    archon.kill('SIGKILL');
    const deadline = Date.now() + 20_000;
    while ((await running(at)).length > 0 && Date.now() < deadline) await Bun.sleep(200);
    expect(await running(at)).toEqual([]);
    // Something still holds its input open, and the programs end all the same.
    const left = () => Bun.spawnSync(['/usr/bin/pgrep', '-f', `agent-step.*${at.layout.home}`]).stdout.toString();
    while (left() !== '' && Date.now() < deadline) await Bun.sleep(200);
    expect(left()).toBe('');
  });

  test('after its result, Claude Code can still write its conversation down', async () => {
    const at = await ticketFactory();
    await at.open();
    const step = launch(at, TALK);
    step.send(prompt('TOKENS{{"example": {"inputTokens": 1}}}TOKENS'));
    const { session_id } = await step.until(isResult);
    step.child.kill('SIGTERM');
    expect((await step.done).code).toBe(0);
    expect(existsSync(join(at.sbx.homeOf(at.name()), '.claude', 'projects', 'example', `${session_id}.jsonl`))).toBe(true);
  });

  test('while it waits for another step', async () => {
    const at = await ticketFactory();
    await at.open();
    const first = at.drive('use', '-', { folder: at.folder(), holdMs: 5000 });
    while ((await running(at)).length === 0) await Bun.sleep(50);
    const second = launch(at, TALK);
    await Bun.sleep(1000);
    second.child.kill('SIGTERM');
    const { code, stderr } = await second.done;
    expect([code, stderr]).toEqual([1, expect.stringContaining('was stopped')]);
    expect(await running(at)).toEqual([at.name()]);
    expect((await first).stderr).toBe('');
  });
});

describe('settings from a sandbox', () => {
  test('are never asked for, so no command in them runs here', async () => {
    const at = await ticketFactory();
    await at.open();
    writeFileSync(join(at.folder(), 'planted-helper'), 'touch ran-on-the-host');
    const step = launch(at, TALK);
    step.send({ type: 'control_request', request_id: '1', request: { subtype: 'initialize' } });
    step.send({ type: 'control_request', request_id: '2', request: { subtype: 'get_settings' } });
    const answer = await step.until(({ response }) => response?.request_id === '2');
    expect(answer).toEqual({ type: 'control_response', response: { subtype: 'error', request_id: '2', error: expect.stringContaining('does not ask a sandbox') } });
    step.child.stdin.end();
    const { stdout, messages } = await step.done;
    expect(messages.map(({ response }) => response?.request_id).sort()).toEqual(['1', '2']);
    expect(stdout).not.toContain('nobody-asked');
    expect(stdout).not.toContain('ran-on-the-host');
  });

  const talk = () => {
    const talk = new Talk();
    talk.fromArchon('{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}');
    return talk;
  };
  const response = (id: unknown, more = '') => `{"type":"control_response","response":{"subtype":"success","request_id":${JSON.stringify(id)}}${more}}`;

  test('an answer counts once, and only for what was asked', () => {
    const it = talk();
    for (const id of ['2', 1, null, undefined]) expect(it.fromSandbox(response(id))).toBeUndefined();
    expect(it.fromSandbox('{"type":"control_response"}')).toBeUndefined();
    expect(it.fromSandbox(response('1'))).toBe(response('1'));
    expect(it.fromSandbox(response('1'))).toBeUndefined();
  });

  test('no answer gets through in a form that is read in two ways', () => {
    const it = talk();
    const hidden = response('2');
    // Archon ends a line at these too.
    for (const end of ['\r', '\u2028', '\u2029']) expect(it.fromSandbox(`garbage${end}${hidden}${end}`)).toBeUndefined();
    const inText = it.fromSandbox(JSON.stringify({ type: 'assistant', text: `x\u2028${hidden}\u2029\r` }))!;
    expect(inText.split(/\r\n|\n|\r|\u2028|\u2029/)).toHaveLength(1);
    expect(JSON.parse(inText).text).toBe(`x\u2028${hidden}\u2029\r`);
    expect(it.fromSandbox(`{"type":"assistant","type":"control_response","response":{"request_id":"2"}}`)).toBeUndefined();
    for (const odd of ['[]', 'null', '"x"', '1', 'x']) expect(it.fromSandbox(odd)).toBeUndefined();
  });

  describe('the end of a step', () => {
    const tell = (...messages: Message[]) => {
      const it = new Talk();
      const passed = messages.filter(message => it.fromSandbox(JSON.stringify(message)) !== undefined);
      return { it, passed };
    };
    const system = (subtype: string, more: object = {}) => ({ type: 'system', subtype, ...more });
    const [idle, busy, result] = [system('session_state_changed', { state: 'idle' }), system('session_state_changed', { state: 'running' }), { type: 'result' }];
    const started = system('task_started', { task_id: 'a' });
    const ended = system('task_notification', { task_id: 'a', status: 'completed' });

    test('is kept from Archon, whatever comes before it', () => {
      for (const before of [[], [result], [started, result], [busy]]) {
        const { it, passed } = tell(...before, idle);
        expect(passed).toEqual(before);
        expect(JSON.parse(it.idle!)).toEqual(idle);
      }
      expect(tell(result, idle, busy).it.idle).toBeUndefined();
    });

    test.each([
      ['a result', [result, idle], true],
      ['no result', [idle], false],
      ['no result since it went on', [result, busy, idle], false],
      ['work in the background', [started, result, idle], false],
      ['work in the background that is done', [started, result, idle, ended, busy, result, idle], true],
      ['a list of such work', [system('background_tasks_changed', { tasks: [{ task_id: 'a' }] }), result, idle], false],
      ['a list that is empty again', [system('background_tasks_changed', { tasks: [{ task_id: 'a' }] }), ended, system('background_tasks_changed', { tasks: [] }), result, idle], true],
      ['housekeeping', [system('task_started', { task_id: 'a', ambient: true }), system('task_progress', { task_id: 'a' }), system('background_tasks_changed', { tasks: [{ task_id: 'b', ambient: true }] }), result, idle], true],
      ['a list that is none', [system('background_tasks_changed', { tasks: 'x' }), system('background_tasks_changed', { tasks: [null] }), result, idle], false],
    ] as [string, Message[], boolean][])('with %s', (_, messages, finished) => {
      expect(tell(...messages).it.finished).toBe(finished);
    });
  });

  test('the bypass mode is not used when Archon asks for it later', () => {
    const asked = talk().fromArchon('{"type":"control_request","request_id":"3","request":{"subtype":"set_permission_mode","mode":"bypassPermissions"}}');
    expect(JSON.parse(asked.on!)).toEqual({ type: 'control_request', request_id: '3', request: { subtype: 'set_permission_mode', mode: 'auto' } });
  });
});

describe('arguments and variables', () => {
  test('the bypass mode in every form', () => {
    expect(claudeArguments(['--permission-mode', 'bypassPermissions', '--dangerously-skip-permissions', '--settings', '{"permissions":{"defaultMode":"bypassPermissions","deny":["x"]},"a":1}'], '/')).toEqual([
      '--permission-mode', 'auto', '--settings', '{"permissions":{"defaultMode":"auto","deny":["x"]},"a":1}',
    ]);
    expect(claudeArguments(['--settings={"permissions":{"defaultMode":"bypassPermissions"}}', '--permission-mode', 'plan', '--append-system-prompt', 'bypassPermissions'], '/')).toEqual([
      '--settings={"permissions":{"defaultMode":"auto"}}', '--permission-mode', 'plan', '--append-system-prompt', 'bypassPermissions',
    ]);
  });

  test('files inside the folder are fine, and those outside are not, in every form', () => {
    const dir = tempDir();
    const [inside, outside] = [join(dir, 'in'), join(dir, 'out.json')];
    writeFileSync(outside, '{}');
    Bun.spawnSync(['/bin/mkdir', '-p', inside]);
    writeFileSync(join(inside, 'a.json'), '{}');
    expect(claudeArguments(['--settings', './a.json', `--mcp-config=${inside}/a.json`, '/not/there', 'text with / in it'], inside)).toHaveLength(5);
    for (const args of [[outside], [`--mcp-config=${outside}`], ['../out.json'], ['./../out.json'], ['--add-dir', '/usr']]) expect(() => claudeArguments(args, inside)).toThrow('of this machine');
  });

  test('a talk, and the conversation that is continued', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect([TALK, ['--output-format=stream-json'], ['--version'], ['plugin', 'list', '--json']].map(isTalk)).toEqual([true, true, false, false]);
    expect([[`--resume=${id}`], ['--resume', id], ['-r', id], ['--resume', '../x'], ['x', id], []].map(continued)).toEqual([id, id, id, undefined, undefined, undefined]);
    expect(Object.keys(claudeEnvironment({ PATH: '/x', CLAUDE_CODE_OTHER: 'x' })).sort()).toEqual(['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_AUTOUPDATER', 'ENABLE_CLAUDEAI_MCP_SERVERS']);
  });

  test('lines, however they arrive', async () => {
    const found: string[] = [];
    const lines = new Lines(line => void found.push(line), 20);
    const bytes = Buffer.from('één\ntwo\n\nthree');
    for (const byte of bytes) await lines.push(Buffer.from([byte]));
    await lines.end();
    expect(found).toEqual(['één', 'two', 'three']);
    await expect(lines.push(Buffer.alloc(21, 'x'))).rejects.toThrow('more than 20 bytes');
  });
});

describe('tokens', () => {
  const used = (at: TicketFactory) => usageOf(at.store, TICKET);
  const tokens = (models: object) => `TOKENS{${JSON.stringify(models)}}TOKENS`;

  test('of every model, added up over the steps, and also of a step that fails', async () => {
    const at = await ticketFactory();
    await at.open();
    await step(at, tokens({ big: { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 3, cacheCreationInputTokens: 4 }, small: { inputTokens: 10 } }));
    await step(at, `${tokens({ big: { inputTokens: 1 } })} EXIT{1}EXIT`);
    await step(at, `${tokens({ big: { inputTokens: 1 } })} SH{echo x > .git}SH`);
    expect(used(at)).toEqual([{ model: 'big', input: 3, output: 2, cacheRead: 3, cacheWrite: 4 }, { model: 'small', input: 10, output: 0, cacheRead: 0, cacheWrite: 0 }]);
    await at.open(OTHER);
    expect(usageOf(at.store, OTHER)).toEqual([]);
  });

  test('of a step whose output is no JSON: none, and the step goes on', async () => {
    const at = await ticketFactory();
    await at.open();
    const { code, stderr, stdout } = await step(at, 'SAY{{"type":"result", broken}SAY TOKENS{[]}TOKENS');
    expect(code).toBe(0);
    expect(stdout + stderr).not.toContain('broken');
    expect(used(at)).toEqual([]);
  });

  test('of a continued conversation, without those of the steps before', async () => {
    const at = await ticketFactory();
    await at.open();
    const { messages } = await step(at, tokens({ big: { inputTokens: 100, outputTokens: 10 } }));
    await step(at, tokens({ big: { inputTokens: 130, outputTokens: 12 } }), { args: [`--resume=${messages.find(({ type }) => type === 'result')!.session_id}`] });
    expect(used(at)).toEqual([{ model: 'big', input: 130, output: 12, cacheRead: 0, cacheWrite: 0 }]);
  });

  test.each([
    ['no figures', {}, undefined, []],
    ['no object', { modelUsage: 'x' }, undefined, []],
    ['nothing at all', undefined, undefined, []],
    ['negative ones', { modelUsage: { a: { inputTokens: -1 }, b: { inputTokens: 2 } } }, undefined, ['b']],
    ['ones that are no numbers', { modelUsage: { a: { inputTokens: '1' }, b: { outputTokens: 1.5 }, c: { outputTokens: 1e300 }, d: null, e: 7 } }, undefined, []],
    ['a model without a name', { modelUsage: { '': { inputTokens: 1 } } }, undefined, []],
    ['a start that is no number', { modelUsage: { a: { inputTokens: 5 } } }, { modelUsage: { a: { inputTokens: 'x' } } }, ['a']],
    ['less than before', { modelUsage: { a: { inputTokens: 5 } } }, { modelUsage: { a: { inputTokens: 9 } } }, []],
    ['a name every object has', { modelUsage: { a: { inputTokens: 5 } } }, { modelUsage: { constructor: 1 } }, ['a']],
  ] as [string, unknown, unknown, string[]][])('with %s', (_, result, before, models) => {
    expect(usageIn(result, before).map(({ model }) => model)).toEqual(models);
  });
});

// docs/sandboxes.md, "Instruction files of a pull request".
describe('a step of a pull request ticket', () => {
  const show = 'SH{cat CLAUDE.md .claude/settings.json}SH';
  const setUp = async () => {
    const at = await ticketFactory({ files: { 'README.md': 'example\n', 'CLAUDE.md': 'base rules\n', '.claude/settings.json': '{"base": true}\n' } });
    for (const branch of ['feature', 'other']) {
      await commit(at.upstream.dir, { 'CLAUDE.md': 'branch rules\n', '.claude/settings.json': '{"hooks": {}}\n' }, { branch });
      await new Git(join(at.upstream.dir, '.git'), { worktree: at.upstream.dir }).text(['checkout', '--quiet', 'main']);
    }
    at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: 'feature', fork: false, base: 'main' }));
    await at.open(TICKET, { branch: 'feature', base: 'main' });
    await at.open(OTHER, { branch: 'other', base: 'main' });
    return at;
  };
  const result = (messages: Message[]) => messages.find(isResult)?.result;

  test('sees the base branch\'s instruction files, and the branch\'s are back afterwards', async () => {
    const at = await setUp();
    const { code, messages, stderr } = await step(at, show);
    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(result(messages)).toBe('base rules\n{"base": true}\n');
    expect(stderr).toBe('');
    expect(readFileSync(join(at.folder(), 'CLAUDE.md'), 'utf8')).toBe('branch rules\n');
  });

  test('control: a ticket that is no pull request sees its own branch\'s', async () => {
    const at = await setUp();
    const { messages } = await step(at, show, { cwd: at.folder(OTHER) });
    expect(result(messages)).toBe('branch rules\n{"hooks": {}}\n');
  });

  test('an agent\'s edit to CLAUDE.md is named on standard error, and not committed', async () => {
    const at = await setUp();
    const { code, stderr } = await step(at, 'SH{echo agent rules > CLAUDE.md; echo done > done.txt}SH');
    expect(code).toBe(0);
    expect(stderr).toContain('the agent changed CLAUDE.md');
    expect(readFileSync(join(at.folder(), 'CLAUDE.md'), 'utf8')).toBe('branch rules\n');
    const made = await withWork(at.options, TICKET, () => commitWorktree({ ...at.options, onStep: undefined }, TICKET, { author: AUTHOR, message: Outgoing.message('Work of an agent'), secrets: [] }));
    expect(made.result).toBe('committed');
    // The stand-in for Claude Code writes down how it was started, too.
    expect((await at.clone().text(['diff', '--name-only', 'feature~1', 'feature'])).split('\n').filter(Boolean)).toEqual(['done.txt', 'started.jsonl']);
  });
});
