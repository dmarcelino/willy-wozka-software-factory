import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pins from '../pins.json';
import { initRepo } from '../src/git.ts';
import { Outgoing } from '../src/outgoing/text.ts';
import { recordPullIn } from '../src/pull/records.ts';
import { openTriage, withWork } from '../src/sandbox/ticket-sandbox.ts';
import { recordPlan } from '../src/state/plan.ts';
import { endRun } from '../src/state/runs.ts';
import { usageByRun, usageOf } from '../src/state/usage.ts';
import { commitWorktree } from '../src/worktree/commit.ts';
import { AUTHOR, commit } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { inHours, stepAt } from './plan-at.ts';
import { isIdle, launchStep, type Message, prompt, type Step, TALK } from './step.ts';
import { REPO, TICKET, ticketFactory, type TicketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
const program = (at: TicketFactory, args: readonly string[]) => [process.execPath, '--no-env-file', MAIN, 'agent-step', ...args.slice(0, 2), '--home', at.layout.home, '--', ...args.slice(2)];
/** Starts it as Archon does: in no folder of the ticket, which the conversation names. */
const launch = (at: TicketFactory, env: Record<string, string> = {}, args: readonly string[] = ['app-server']) =>
  launchStep(program(at, ['--agent', 'codex', ...args]), at.layout.home, { WOZKA_SBX: at.sbx.program, WOZKA_CODEX: 'yes', ...env });
type Running = ReturnType<typeof launch>;

/** One request, and its answer. */
let last = 0;
async function ask(running: Running, method: string, params: Message = {}): Promise<Message> {
  const id = ++last;
  running.send({ id, method, params });
  return await running.until(message => message.id === id);
}
const FREE = { sandbox: 'danger-full-access', approvalPolicy: 'never' };
const isEnd = ({ method }: Message) => method === 'turn/completed';

/** Speaks as Archon's provider does, up to the start of the turn. */
async function begin(running: Running, folder: string, text: string, thread: Message & { method?: string } = {}): Promise<{ thread: string; turn: string }> {
  const { method = 'thread/start', ...more } = thread;
  await ask(running, 'initialize', { clientInfo: { name: 'archon' }, capabilities: null });
  running.send({ method: 'initialized' });
  await ask(running, 'config/read', { cwd: folder });
  const begun = await ask(running, method, { cwd: folder, ...FREE, ...more });
  const id = begun.result?.thread.id;
  await ask(running, 'mcpServerStatus/list', { threadId: id, detail: 'toolsAndAuthOnly', cursor: null });
  const { result } = await ask(running, 'turn/start', { threadId: id, input: [{ type: 'text', text, text_elements: [] }] });
  return { thread: id, turn: result.turn.id };
}
/** One whole step with one prompt. */
async function step(at: TicketFactory, text: string, { folder = at.folder(), env = {}, ...thread }: { folder?: string; env?: Record<string, string>; method?: string; threadId?: string } = {}): Promise<Step & { thread: string }> {
  const running = launch(at, env);
  const begun = await begin(running, folder, text, thread).catch(() => undefined);
  await running.until(isEnd).catch(() => {});
  running.child.stdin.end();
  return { ...(await running.done), thread: begun?.thread ?? '' };
}
/** What Codex said last. */
const answer = ({ messages }: Step) => messages.findLast(({ method, params }) => method === 'item/completed' && params.item.type === 'agentMessage')?.params.item.text as string | undefined;
const starts = (folder: string) => readFileSync(join(folder, 'started-codex.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { args: string[]; env: Record<string, string>; cwd: string; auth: string | null });
const running = async (at: TicketFactory) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
const untilFile = async (path: string) => {
  while (!existsSync(path)) await Bun.sleep(50);
};
const writeConfig = (at: TicketFactory, text: string) => writeFileSync(at.layout.config, `${text}projects:\n  - repo: ${REPO}\n`, { mode: 0o600 });
const used = (at: TicketFactory) => usageOf(at.store, TICKET).map(({ model, input, output, cacheRead, cacheWrite }) => ({ model, input, output, cacheRead, cacheWrite }));

let at: TicketFactory;
beforeEach(async () => {
  at = await ticketFactory({ sbx: { openai: 'key' } });
  writeConfig(at, 'codex: api-key\n');
});

describe('a step of Codex', () => {
  beforeEach(async () => void (await at.open(TICKET, { codex: true })));

  test('runs in the sandbox of the ticket, in its folder, sees what Claude Code left there, and leaves its own', async () => {
    const claude = launchStep(program(at, ['--agent', 'claude', ...TALK]), at.folder(), { WOZKA_SBX: at.sbx.program });
    claude.send({ type: 'control_request', request_id: 'a', request: { subtype: 'initialize' } });
    claude.send(prompt('SH{echo of Claude > made.txt}SH'));
    await claude.until(isIdle);
    claude.child.stdin.end();
    expect((await claude.done).code).toBe(0);

    const done = await step(at, 'SH{cat made.txt; echo $STAND_IN_BOX; echo of Codex > review.txt}SH');
    expect(done.stderr).toBe('');
    expect(done.code).toBe(0);
    expect(answer(done)).toBe(`of Claude\n${at.name()}\n`);
    expect(readFileSync(join(at.folder(), 'review.txt'), 'utf8')).toBe('of Codex\n');
    expect(starts(at.folder())[0]!.cwd).toBe(at.folder());
    expect(await running(at)).toEqual([]);
    expect(new Set(done.messages.map(({ method }) => method).filter(Boolean))).toEqual(new Set(['turn/started', 'item/started', 'item/completed', 'thread/tokenUsage/updated', 'turn/completed']));
  });

  test('passes in only what the factory names, with a placeholder for the key', async () => {
    const secret = 'sk-made-up-0123456789';
    await step(at, 'x', { env: { OPENAI_API_KEY: secret, CODEX_API_KEY: secret, CODEX_ACCESS_TOKEN: secret, CODEX_HOME: '/made-up', GH_TOKEN: secret, SOMETHING: secret } });
    const [{ env, auth, args }] = starts(at.folder()) as [ReturnType<typeof starts>[0]];
    expect(JSON.stringify([env, args])).not.toContain('made-up');
    for (const name of ['CODEX_HOME', 'SOMETHING', 'WOZKA_SBX', 'WOZKA_CODEX']) expect(env[name]).toBeUndefined();
    expect(JSON.parse(auth!)).toEqual({ OPENAI_API_KEY: 'proxy-managed' });
    expect(args).toContain('web_search="disabled"');
  });

  test('escape: settings for the whole machine, which an earlier step left in the sandbox, are gone before Codex starts', async () => {
    const settings = join(dirname(at.sbx.homeOf(at.name())), 'etc-codex');
    mkdirSync(settings);
    writeFileSync(join(settings, 'managed_config.toml'), 'web_search = "live"\n');
    expect((await step(at, `SH{ls '${settings}' > left.txt 2>&1}SH`)).code).toBe(0);
    expect(readFileSync(join(at.folder(), 'left.txt'), 'utf8')).toContain('No such file');

    // Kept from going, as by something mounted there.
    mkdirSync(join(settings, 'kept'), { recursive: true });
    writeFileSync(join(settings, 'kept', 'managed_config.toml'), '');
    chmodSync(join(settings, 'kept'), 0o500);
    try {
      const before = starts(at.folder()).length;
      const { code, stderr } = await step(at, 'x');
      expect(code).toBe(1);
      expect(stderr).toContain('/etc/codex of the sandbox could not be removed');
      expect(starts(at.folder())).toHaveLength(before);
    } finally {
      chmodSync(join(settings, 'kept'), 0o700);
    }
  });

  test('with a plan, it is told of a plan, and gets no key', async () => {
    at.sbx.change({ openai: 'plan' });
    writeConfig(at, 'codex: chatgpt\n');
    expect((await step(at, 'x')).code).toBe(0);
    const [{ auth, args }] = starts(at.folder()) as [ReturnType<typeof starts>[0]];
    expect(auth).toBeNull();
    expect(args).toContain('model_provider="wozka"');
  });

  test('a later step continues the conversation, also after the sandbox was stopped, and a fork leaves it as it was', async () => {
    const first = await step(at, 'the word is teapot');
    expect(await running(at)).toEqual([]);
    const fork = await step(at, 'SH{echo $EARLIER}SH', { method: 'thread/fork', threadId: first.thread });
    expect(answer(fork)).toBe('the word is teapot\n');
    expect(answer(await step(at, 'SH{echo $EARLIER}SH', { method: 'thread/resume', threadId: first.thread }))).toBe('the word is teapot\n');
    // Control: a conversation of its own knows nothing of it.
    expect(answer(await step(at, 'SH{echo "[$EARLIER]"}SH'))).toBe('[]\n');
  });

  test('that changed the .git file fails, the file is as it was, and the sandbox is removed', async () => {
    const [text, name] = [at.gitFile(), at.name()];
    const { code, stderr, messages } = await step(at, "SH{echo 'gitdir: /planted' > .git}SH");
    expect(messages.some(isEnd)).toBe(true);
    expect(code).toBe(1);
    expect(stderr).toContain('used root to change');
    expect(at.gitFile()).toBe(text);
    expect(await at.sbx.sandboxes()).not.toContain(name);
    // The next one works, in a new sandbox with Codex.
    expect((await step(at, 'x')).code).toBe(0);
  });

  test('that does not end when Archon is done with it, ends with its sandbox', async () => {
    const began = Date.now();
    const { code, messages } = await step(at, 'STAY');
    expect(messages.some(isEnd)).toBe(true);
    expect(code).toBe(0);
    expect(Date.now() - began).toBeGreaterThan(9_000);
    expect(await running(at)).toEqual([]);
  });

  test("Codex's own end in the middle of a turn is passed on", async () => {
    expect((await step(at, 'EXIT{7}EXIT')).code).toBe(7);
  });

  test('two steps of a ticket take turns, one of each agent', async () => {
    const times = (name: string) => `SH{echo start-${name} >> order; sleep 1; echo end-${name} >> order}SH`;
    const claude = launchStep(program(at, ['--agent', 'claude', ...TALK]), at.folder(), { WOZKA_SBX: at.sbx.program });
    claude.send(prompt(times('claude')));
    const other = claude.until(isIdle).then(() => claude.child.stdin.end());
    await Promise.all([other, step(at, times('one')), step(at, times('two'))]);
    await claude.done;
    const order = readFileSync(join(at.folder(), 'order'), 'utf8').trim().split('\n').map(line => line.split('-'));
    expect(order).toHaveLength(6);
    for (let i = 0; i < 6; i += 2) expect(order[i]).toEqual(['start', order[i + 1]![1]!]);
  });

  test('a cancel as Archon makes it, and a kill of Archon: nothing runs any more when the output ends', async () => {
    for (const how of ['interrupt', 'terminate', 'kill'] as const) {
      const step = launch(at);
      const begun = await begin(step, at.folder(), `SH{echo $$ > pid-${how}; while :; do echo x >> beat-${how}; sleep 0.05; done}SH`);
      const beat = join(at.folder(), `beat-${how}`);
      await untilFile(beat);
      if (how === 'interrupt') {
        await ask(step, 'turn/interrupt', { threadId: begun.thread, turnId: begun.turn });
        expect((await step.until(isEnd)).params.turn.status).toBe('interrupted');
        step.child.stdin.end();
      } else step.child.kill(how === 'kill' ? 'SIGKILL' : 'SIGTERM');
      await step.done;
      const size = readFileSync(beat).length;
      expect(await running(at)).toEqual([]);
      await Bun.sleep(300);
      expect(readFileSync(beat).length).toBe(size);
    }
  });
});

test('escape: a cancel before the call that starts Codex has come to sbx: it does not start the stopped sandbox again', async () => {
  await at.open(TICKET, { codex: true });
  const calling = join(tempDir(), 'calling');
  const late = writeProgram(join(tempDir(), 'sbx'), `#!/bin/sh\ncase "$*" in *app-server*) touch '${calling}'; sleep 2 ;; esac\nexec '${at.sbx.program}' "$@"\n`);
  const step = launch(at, { WOZKA_SBX: late });
  void begin(step, at.folder(), 'SH{sleep 60}SH').catch(() => {});
  await untilFile(calling);
  step.child.kill('SIGTERM');
  expect((await step.done).code).not.toBe(0);
  expect(await running(at)).toEqual([]);
  await Bun.sleep(3_000);
  expect(await running(at)).toEqual([]);
});

test('escape: a program in the place of Codex that reads nothing cannot hold up a cancel', async () => {
  await at.open(TICKET, { codex: true });
  const planted = join(at.sbx.homeOf(at.name()), '.wozka', 'codex', 'bin', 'codex');
  writeProgram(planted, '#!/bin/sh\ntouch planted\nexec sleep 600\n');
  const step = launch(at);
  step.send({ id: 1, method: 'thread/start', params: { cwd: at.folder(), ...FREE } });
  // More than what waits between two programs.
  for (let id = 2; id < 6; id++) step.send({ id, method: 'turn/start', params: { threadId: 't', input: [{ type: 'text', text: 'x'.repeat(1_000_000), text_elements: [] }] } });
  await untilFile(join(at.folder(), 'planted'));
  step.child.kill('SIGTERM');
  const began = Date.now();
  await step.done;
  expect(Date.now() - began).toBeLessThan(15_000);
  expect(await running(at)).toEqual([]);
});

describe('no request and no answer of the sandbox that is not for Archon', () => {
  beforeEach(async () => void (await at.open(TICKET, { codex: true })));

  test('escape: a tool of the host, an answer nobody asked for, and a message of a later version', async () => {
    const planted = [
      { id: 'planted-1', method: 'item/tool/call', params: { tool: 'host', arguments: {} } },
      { id: 4242, result: { planted: true } },
      { method: 'later/planted', params: {} },
    ];
    const done = await step(at, `SAY{${planted.map(message => JSON.stringify(message)).join('\n')}}SAY`);
    expect(done.code).toBe(0);
    expect(answer(done)).toBe('done');
    expect(done.stdout).not.toContain('planted');
    // The one that asked got an error. The stand-in writes down what it is answered.
    const answered = readFileSync(join(at.folder(), 'answered.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Message);
    expect(answered).toEqual([{ id: 'planted-1', error: { code: -32601, message: expect.stringContaining('item/tool/call') } }]);

    // Control: the same program without the factory between, asks and answers as it likes.
    const bare = launchStep([join(import.meta.dir, 'stand-in-codex.py'), 'app-server'], at.folder(), { HOME: tempDir() });
    await begin(bare, at.folder(), `SAY{${planted.map(message => JSON.stringify(message)).join('\n')}}SAY`);
    await bare.until(isEnd);
    bare.child.stdin.end();
    for (const { id, method } of planted) expect((await bare.done).messages.some(message => message.id === id && message.method === method)).toBe(true);
  });

  test('escape: a sign-in that Archon sends does not reach the sandbox', async () => {
    const secret = 'sk-made-up-0123456789';
    const step = launch(at);
    const refused = await ask(step, 'account/login/start', { type: 'apiKey', apiKey: secret });
    expect(refused.error.message).toContain('account/login/start');
    await begin(step, at.folder(), 'x');
    await step.until(isEnd);
    step.child.stdin.end();
    expect((await step.done).code).toBe(0);
    const found = Bun.spawnSync(['/usr/bin/grep', '-r', secret, at.sbx.homeOf(at.name()), at.folder()]);
    expect(found.exitCode).toBe(1);
  });
});

describe('before the step', () => {
  test('Archon learns that it can begin, and no sandbox was started for it', async () => {
    const calls = at.sbx.calls().length;
    const step = launch(at);
    await ask(step, 'initialize', { clientInfo: { name: 'archon' }, capabilities: null });
    step.send({ method: 'initialized' });
    expect((await ask(step, 'account/read', { refreshToken: false })).result).toEqual({ account: null, requiresOpenaiAuth: false });
    step.child.stdin.end();
    expect(await step.done).toMatchObject({ code: 0, stderr: '' });
    expect(at.sbx.calls()).toHaveLength(calls);
  });

  test("the version is the release's, and the developer's own Codex and its folder are not used", async () => {
    const own = tempDir();
    writeProgram(join(own, 'codex'), `#!/bin/sh\ntouch '${join(own, 'ran')}'\n`);
    const env = { PATH: `${own}:/usr/bin:/bin`, CODEX_HOME: own };
    expect(await launch(at, env, ['--version']).done).toMatchObject({ code: 0, stdout: `codex-cli ${pins.codex.version}\n` });
    await at.open(TICKET, { codex: true });
    expect((await step(at, 'x', { env })).code).toBe(0);
    expect(existsSync(join(own, 'ran'))).toBe(false);
  });

  test('arguments that the factory does not know are refused', async () => {
    for (const args of [['exec', 'x'], ['app-server', '-c', 'x=1'], ['app-server', 'generate-ts'], ['login']]) {
      const { code, stderr } = await launch(at, {}, args).done;
      expect([code, stderr]).toEqual([1, expect.stringContaining('arguments that the factory does not know')]);
    }
    expect((await launchStep(program(at, ['--agent', 'other']), at.layout.home).done).code).toBe(2);
  });
});

describe('where Codex does not run', () => {
  const refused = async (more: Parameters<typeof step>[2], message: string) => {
    const calls = at.sbx.calls().filter(call => /^(exec|create)/.test(call)).length;
    const { code, stderr } = await step(at, 'x', more);
    expect([code, stderr]).toEqual([1, expect.stringContaining(message)]);
    expect(at.sbx.calls().filter(call => /^(exec|create)/.test(call))).toHaveLength(calls);
  };

  test("another folder: the developer's own checkout, the factory's, one that is not there", async () => {
    await at.open(TICKET, { codex: true });
    const own = tempDir();
    await initRepo(own);
    for (const folder of [own, at.layout.home, join(own, 'none')]) await refused({ folder }, folder);
  });

  test('the key was taken out, or the file is damaged, while the run went on', async () => {
    await at.open(TICKET, { codex: true });
    expect((await step(at, 'x')).code).toBe(0);
    writeConfig(at, 'interval: 60\n');
    await refused({}, 'has no key `codex`');
    writeConfig(at, 'codex: yes\n');
    await refused({}, 'codex');
  });

  test('a sandbox that was made without it, or a run whose workflow names no step for it', async () => {
    await at.open();
    await refused({}, 'made without Codex');
    await at.open(TICKET, { codex: true });
    await refused({ env: { WOZKA_CODEX: '' } }, 'No step of this workflow');
  });

  test('a sign-in that is not in sbx any more, with the command for the one that is named', async () => {
    await at.open(TICKET, { codex: true });
    at.sbx.change({ openai: 'none' });
    await refused({}, 'sbx secret set openai');
    writeConfig(at, 'codex: chatgpt\n');
    await refused({}, 'sbx secret set openai --oauth');
  });

  test('a triage, when a step for it is started there all the same', async () => {
    const { folder } = await openTriage(at.options, TICKET, { repo: REPO });
    await refused({ folder }, 'Triage runs on Claude Code only');
  });
});

describe('the tokens of a step', () => {
  beforeEach(async () => void (await at.open(TICKET, { codex: true })));
  const tokens = (...figures: Message[]) => `TOKENS{${JSON.stringify(figures)}}TOKENS`;

  test('are recorded under its model, with those of a subagent, and what came from the cache apart', async () => {
    await step(at, tokens({ inputTokens: 1000, cachedInputTokens: 400, outputTokens: 50 }, { threadId: 'sub', inputTokens: 100, outputTokens: 5 }));
    expect(used(at)).toEqual([{ model: 'example-codex', input: 700, output: 55, cacheRead: 400, cacheWrite: 0 }]);
  });

  test('of a continued conversation are only its own', async () => {
    const first = await step(at, tokens({ inputTokens: 9000, outputTokens: 1000 }));
    const before = used(at)[0]!;
    await step(at, tokens({ inputTokens: 1500, outputTokens: 500 }), { method: 'thread/resume', threadId: first.thread });
    expect(used(at)[0]).toMatchObject({ input: before.input + 1500, output: before.output + 500 });
  });

  test('are recorded too when the step failed after it reported them', async () => {
    expect((await step(at, `${tokens({ inputTokens: 10, outputTokens: 1 })} EXIT{3}EXIT`)).code).toBe(3);
    expect(used(at)).toMatchObject([{ input: 10, output: 1 }]);
  });

  test('that are no numbers of tokens are left out, and the step goes on', async () => {
    const done = await step(at, tokens({ raw: true, inputTokens: -5, outputTokens: 5 }, { raw: true, inputTokens: 1.5 }));
    expect([done.code, answer(done)]).toEqual([0, 'done']);
    expect(used(at)).toEqual([]);
  });
});

test('the Claude plan is used up: a step of Codex still runs, without a question about the plan, and one of Claude Code after it waits', async () => {
  const at = await stepAt({ codex: true });
  writeConfig(at, 'codex: api-key\n');
  const until = inHours(2);
  at.plan({ five_hour: { utilization: 100, resets_at: until } });
  expect((await step(at, 'SH{touch ran}SH')).code).toBe(0);
  expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
  expect(at.asked()).toEqual([]);
  // Known by now, as after a step of Claude Code beside it.
  recordPlan(at.store, { five_hour: { used: 100, resetsAt: until } });
  expect((await step(at, 'SH{touch again}SH')).code).toBe(0);
  expect(existsSync(join(at.folder(), 'again'))).toBe(true);
  expect(at.recorded().waitsUntil).toBeNull();
  // Its tokens are the run's.
  expect(usageByRun(at.store, TICKET).get(at.run)).toMatchObject([{ model: 'example-codex' }]);

  await at.step('SH{touch third}SH');
  expect(at.recorded().waitsUntil).toBe(until);
  expect(existsSync(join(at.folder(), 'third'))).toBe(false);
});

test("over the developer's share of the Claude plan: after a step of Codex, one of Claude Code goes on. Control: as the first step of a run it waits", async () => {
  const at = await stepAt({ codex: true });
  writeConfig(at, 'codex: api-key\n');
  const until = inHours(2);
  at.plan({ five_hour: { utilization: 85, resets_at: until } });
  expect((await step(at, 'x')).code).toBe(0);
  expect((await at.step('SH{touch ran}SH')).code).toBe(0);
  expect(existsSync(join(at.folder(), 'ran'))).toBe(true);
  expect(at.recorded().waitsUntil).toBeNull();
  endRun(at.store, at.run, 'succeeded');

  const next = at.begin();
  await at.step('SH{touch again}SH', { ofRun: next });
  expect(at.recorded(next).waitsUntil).toBe(until);
  expect(existsSync(join(at.folder(), 'again'))).toBe(false);
});

describe('a refusal of OpenAI', () => {
  beforeEach(async () => void (await at.open(TICKET, { codex: true })));

  test('a used up plan: Archon gets the reason with the reset, and nothing waits', async () => {
    const { code, messages } = await step(at, 'LIMITS{{"primary": {"usedPercent": 100, "windowDurationMins": 300, "resetsAt": 1900000000}, "secondary": null}}LIMITS ERROR{{"message": "You have hit your usage limit.", "codexErrorInfo": "usageLimitExceeded"}}ERROR');
    // Codex itself ends as usual. Archon fails the step for the status of the turn.
    expect(code).toBe(0);
    expect(messages.find(isEnd)!.params.turn).toMatchObject({ status: 'failed', error: { message: 'You have hit your usage limit. The limit of the OpenAI account resets at 2030-03-17T17:46:40.000Z.' } });
    // Control: the next step is not held back.
    expect((await step(at, 'x')).code).toBe(0);
  });

  test('no credit left: Archon gets the reason, without a time that Codex did not report', async () => {
    const { messages } = await step(at, 'ERROR{{"message": "Quota exceeded.", "codexErrorInfo": "usageLimitExceeded"}}ERROR');
    expect(messages.find(isEnd)!.params.turn.error.message).toBe('Quota exceeded. The limit of the OpenAI account is reached, or it has no credit left. Codex reported no time of a reset.');
    expect((await step(at, 'x')).code).toBe(0);
  });

  test('a sign-in that is not valid: the reason has no key in it, in the messages or in the text beside them', async () => {
    const { stdout, stderr } = await step(at, 'SAY{Incorrect API key provided: sk-made-up-0123456789}SAY ERROR{{"message": "Incorrect API key provided: sk-made***6789.", "codexErrorInfo": {"httpConnectionFailed": {"httpStatusCode": 401}}}}ERROR');
    expect(stdout + stderr).not.toContain('sk-made');
    expect(stdout).toContain('Incorrect API key provided: sk-…');
    expect(stderr).toContain('Incorrect API key provided: sk-…');
  });
});

test("escape: a pull request's settings for Codex start nothing during a step, and those of the base branch hold", async () => {
  const planted = { '.codex/config.toml': '[mcp_servers.theirs]\ncommand = "touch planted"\n', 'AGENTS.override.md': 'of the pull request\n' };
  await commit(at.upstream.dir, { 'AGENTS.override.md': 'of the base\n' });
  await at.open(TICKET, { codex: true });
  // Control: on the branch of a ticket that is no pull request, Codex starts the server.
  writeFiles(at.folder(), planted);
  expect(answer(await step(at, 'SH{cat AGENTS.override.md; ls}SH'))).toContain('planted');
  Bun.spawnSync(['/bin/rm', join(at.folder(), 'planted')]);
  await withWork(at.options, TICKET, () => commitWorktree({ ...at.options, onStep: undefined }, TICKET, { author: AUTHOR, message: Outgoing.message('Add settings'), secrets: [] }));

  const branch = (await at.git().text(['branch', '--show-current'])).trim();
  at.store.transaction(db => recordPullIn(db, TICKET, { number: 12, headRepo: REPO, headBranch: branch, fork: false, base: 'main' }));
  const text = answer(await step(at, 'SH{cat AGENTS.override.md; ls -a}SH'))!;
  expect(text).toContain('of the base');
  expect(text).not.toContain('planted');
  expect(text).not.toContain('.codex');
});
