import { beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Lines } from '../src/sandbox/claude-talk.ts';
import { codexArguments, CodexTalk, TO_ARCHON, TO_CODEX, withoutKeys } from '../src/sandbox/codex-talk.ts';

type Message = Record<string, any>;
const FOLDER = '/work/12';
const FREE = { sandbox: 'danger-full-access', approvalPolicy: 'never' };
const USED = (total: Message, last: Message = total, threadId = 't') => ({ method: 'thread/tokenUsage/updated', params: { threadId, turnId: 'u', tokenUsage: { total, last } } });

let talk: CodexTalk;
let id = 0;
const read = (line: string | undefined): Message | undefined => (line === undefined ? undefined : JSON.parse(line));
const from = (side: 'fromArchon' | 'fromSandbox', message: Message) => {
  const { on, back } = talk[side](JSON.stringify(message));
  return { on: read(on), back: read(back) };
};
const ask = (method: string, params: Message = {}) => from('fromArchon', { id: ++id, method, params });
const codex = (message: Message) => from('fromSandbox', message);
/** Archon began a conversation, and a turn in it. */
const begin = () => {
  ask('thread/start', { cwd: FOLDER, ...FREE });
  codex({ id, result: { thread: { id: 't' }, model: 'example' } });
  ask('turn/start', { threadId: 't', input: [] });
  codex({ id, result: { turn: { id: 'u' } } });
};
beforeEach(() => {
  talk = new CodexTalk();
  id = 0;
});

describe('from Archon', () => {
  test('what it asks before it names a folder, the factory answers itself', () => {
    expect(ask('initialize', { clientInfo: { name: 'archon' } })).toMatchObject({ on: undefined, back: { id: 1, result: { codexHome: '/home/agent/.codex' } } });
    expect(from('fromArchon', { method: 'initialized' })).toEqual({ on: undefined, back: undefined });
    expect(ask('account/read', { refreshToken: false }).back).toEqual({ id: 2, result: { account: null, requiresOpenaiAuth: false } });
    expect(ask('mcpServerStatus/list', { threadId: 't' })).toMatchObject({ on: undefined, back: { error: { message: expect.stringContaining('before a folder') } } });
    expect(talk.folder).toBeUndefined();
  });

  test('each request of the list goes in with the fields of the list alone', () => {
    ask('config/read', { cwd: FOLDER });
    for (const [method, fields] of Object.entries(TO_CODEX)) {
      const params = { ...Object.fromEntries(fields.map(field => [field, 'x'])), ...(fields.includes('cwd') && { cwd: FOLDER }), ...(fields.includes('sandbox') && FREE), extra: 'x' };
      const { on, back } = ask(method, params);
      expect(back).toBeUndefined();
      expect(Object.keys(on!.params).sort()).toEqual([...fields].sort());
    }
  });

  test('any other request gets an error, and any other notification is left out', () => {
    ask('config/read', { cwd: FOLDER });
    for (const method of ['account/logout', 'fs/readFile', 'command/exec', 'config/value/write', 'getAuthStatus', 'model/list', 'constructor', 'made/up']) {
      expect(ask(method)).toMatchObject({ on: undefined, back: { id, error: { message: expect.stringContaining(method) } } });
    }
    expect(from('fromArchon', { method: 'turn/start', params: {} })).toEqual({ on: undefined, back: undefined });
    for (const line of ['', 'no json', '[]', 'null', '3']) expect(talk.fromArchon(line)).toEqual({});
  });

  test('escape: a sign-in that Archon sends on does not go in, whichever way', () => {
    const secret = 'sk-made-up-0123456789';
    const sent = [
      ask('account/login/start', { type: 'apiKey', apiKey: secret }),
      ask('account/login/start', { type: 'chatgptAuthTokens', accessToken: secret }),
      ask('config/read', { cwd: FOLDER, token: secret }),
      ask('thread/start', { cwd: FOLDER, ...FREE, config: { model_providers: { x: { experimental_bearer_token: secret } }, mcp_servers: { own: { command: 'x', env: { KEY: secret } } }, features: { apps: true, key: secret } } }),
    ];
    expect(JSON.stringify(sent.map(({ on }) => on))).not.toContain(secret);
    // Control: what does pass has arrived.
    expect(sent[3]!.on).toMatchObject({ method: 'thread/start', params: { cwd: FOLDER, config: { web_search: 'disabled', features: { apps: false, plugins: false } } } });
  });

  test("the settings of a conversation keep what is off, off, and Archon can still switch the folder's servers off", () => {
    const { on } = ask('thread/start', {
      cwd: FOLDER, ...FREE, dynamicTools: [{ name: 'host' }],
      config: { web_search: 'live', model_reasoning_effort: 'high', mcp_servers: { theirs: { enabled: false }, more: { enabled: false, command: 'x' } }, sandbox_workspace_write: { network_access: true } },
    });
    expect(on!.params).toEqual({
      cwd: FOLDER, ...FREE,
      config: { web_search: 'disabled', model_reasoning_effort: 'high', mcp_servers: { theirs: { enabled: false } }, sandbox_workspace_write: { network_access: true }, features: { apps: false, plugins: false } },
    });
  });

  test('a mode in which Codex would ask, or not work, is refused', () => {
    for (const given of [{}, { ...FREE, sandbox: 'read-only' }, { ...FREE, approvalPolicy: 'on-request' }]) {
      expect(ask('thread/start', { cwd: FOLDER, ...given })).toMatchObject({ on: undefined, back: { error: { message: expect.stringContaining('danger-full-access') } } });
    }
  });

  test('another folder in the same step ends it', () => {
    ask('config/read', { cwd: FOLDER });
    expect(() => ask('thread/start', { cwd: '/work/13', ...FREE })).toThrow('/work/12 and /work/13');
  });
});

describe('from the sandbox', () => {
  test('what Codex says of its work arrives', () => {
    begin();
    for (const method of TO_ARCHON) expect(codex({ method, params: { threadId: 't' }, emittedAtMs: 1 }).on).toEqual({ method, params: { threadId: 't' } });
    expect(talk.completed).toBe(true);
  });

  test('escape: an answer that nobody asked for, or a second one', () => {
    ask('config/read', { cwd: FOLDER });
    expect(codex({ id: 99, result: {} })).toEqual({ on: undefined, back: undefined });
    expect(codex({ id: String(id), result: {} })).toEqual({ on: undefined, back: undefined });
    expect(codex({ id: 'wozka', result: {} })).toEqual({ on: undefined, back: undefined });
    // Control: the one to Archon's own question.
    expect(codex({ id, result: { config: {} } }).on).toEqual({ id, result: { config: {} } });
    expect(codex({ id, result: { config: { more: 1 } } })).toEqual({ on: undefined, back: undefined });
  });

  test('escape: a request of the sandbox gets an error there, and Archon never sees it', () => {
    begin();
    for (const method of ['item/tool/call', 'item/commandExecution/requestApproval', 'account/chatgptAuthTokens/refresh', 'item/completed', 'turn/completed']) {
      for (const own of [7, 'seven', null]) expect(codex({ id: own, method, params: { tool: 'host' } })).toMatchObject({ on: undefined, back: { id: own, error: { message: expect.stringContaining(method) } } });
    }
    // Control: without an id, the last two are what Archon waits for.
    expect(codex({ method: 'turn/completed', params: {} }).on).toEqual({ method: 'turn/completed', params: {} });
  });

  test('a message of a later version is left out, and what is no message too', () => {
    begin();
    for (const method of ['later/thing', 'configWarning', 'thread/started', 'remoteControl/status/changed', 'account/rateLimits/updated']) expect(codex({ method, params: {} })).toEqual({ on: undefined, back: undefined });
    for (const line of ['', 'text', '[{"method":"error"}]', '{"method":3}']) expect(talk.fromSandbox(line)).toEqual({});
    expect(codex({ method: 'item/started', params: { item: {} } }).on).toBeDefined();
  });

  test('a list of servers without an end has one', () => {
    ask('config/read', { cwd: FOLDER });
    let cursor: string | null = null;
    let pages = 0;
    do {
      ask('mcpServerStatus/list', { threadId: 't', cursor });
      cursor = codex({ id, result: { data: [], nextCursor: 'more' } }).on!.result.nextCursor;
      pages++;
    } while (cursor !== null);
    expect(pages).toBe(20);
  });

  test('lines cut at any byte are read whole', async () => {
    const line = JSON.stringify({ method: 'item/completed', params: { item: { text: 'fünf € 🙂' } } });
    const bytes = Buffer.from(`${line}\n${line}`);
    for (let cut = 1; cut < bytes.length; cut++) {
      const got: string[] = [];
      const lines = new Lines(one => void got.push(one), undefined, 'Codex');
      await lines.push(bytes.subarray(0, cut));
      await lines.push(bytes.subarray(cut));
      await lines.end();
      expect(got).toEqual([line, line]);
    }
    await expect((async () => await new Lines(() => {}, 10, 'Codex').push(Buffer.alloc(11, 'x')))()).rejects.toThrow('Codex wrote a line of more than 10 bytes');
  });

  test('the reset of a used up plan is in the message, and a key is not', () => {
    begin();
    const limits = (usedPercent: number, resetsAt: unknown) => codex({ method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent, resetsAt }, secondary: null } } });
    const ends = (error: Message) => codex({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'u', status: 'failed', error } } }).on!.params.turn.error.message;
    const without = 'Used up. The limit of the OpenAI account is reached, or it has no credit left. Codex reported no time of a reset.';
    limits(42, 1_900_000_000);
    expect(ends({ message: 'Used up.', codexErrorInfo: 'usageLimitExceeded' })).toBe(without);
    limits(100, 1_900_000_000);
    expect(ends({ message: 'Used up.', codexErrorInfo: 'usageLimitExceeded' })).toBe('Used up. The limit of the OpenAI account resets at 2030-03-17T17:46:40.000Z.');
    expect(ends({ message: 'Another.', codexErrorInfo: 'other' })).toBe('Another.');
    for (const none of ['soon', 1e300, null]) {
      limits(100, none);
      expect(ends({ message: 'Used up.', codexErrorInfo: 'usageLimitExceeded' })).toBe(without);
    }
    expect(ends({ message: 'Incorrect API key provided: sk-proj-abc***wxyz. See', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } })).toBe('Incorrect API key provided: sk-…. See');
    for (const before of ['\n', '\t', '"']) expect(ends({ message: `Incorrect key:${before}sk-proj-abcdefghijk1234`, codexErrorInfo: 'other' })).toBe(`Incorrect key:${before}sk-…`);
    const refused = { message: 'Refused.', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } };
    for (const [signIn, command] of [['chatgpt', 'sbx secret rm openai'], ['api-key', 'sbx secret set openai']] as const) {
      talk.signIn = signIn;
      expect(ends(refused)).toStartWith('Refused. OpenAI refused');
      expect(ends(refused)).toContain(command);
      expect(ends({ message: 'Down.', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } } })).toBe('Down.');
    }
    expect(withoutKeys('a task-force of risk-takers')).toBe('a task-force of risk-takers');
  });
});

describe('the tokens of a step', () => {
  const sum = (inputTokens: number, outputTokens: number, cachedInputTokens = 0, cacheWriteInputTokens = 0) => ({ inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens });
  beforeEach(begin);

  test('are its last total, with what came from the cache beside the rest of the input', () => {
    expect(talk.usage).toBeUndefined();
    codex(USED(sum(1000, 50, 400, 100)));
    codex(USED(sum(2000, 100, 800, 150), sum(1000, 50, 400, 50)));
    expect(talk.usage).toEqual({ model: 'example', input: 1050, output: 100, cacheRead: 800, cacheWrite: 150 });
  });

  test('of a continued conversation are those of this step alone', () => {
    talk = new CodexTalk();
    ask('thread/resume', { cwd: FOLDER, ...FREE, threadId: 't' });
    codex({ id, result: { thread: { id: 't' }, model: 'example' } });
    // Codex repeats the end of the turn before.
    codex(USED(sum(9000, 1000), sum(500, 100)));
    ask('turn/start', { threadId: 't', input: [] });
    expect(talk.usage).toBeUndefined();
    codex(USED(sum(10_000, 1500), sum(1000, 500)));
    codex(USED(sum(10_400, 1600), sum(400, 100)));
    expect(talk.usage).toMatchObject({ input: 1400, output: 600 });
  });

  test('of a forked one too, where nothing is repeated', () => {
    codex(USED(sum(10_000, 1500), sum(1000, 500)));
    expect(talk.usage).toMatchObject({ input: 1000, output: 500 });
  });

  test('a subagent has a count of its own', () => {
    codex(USED(sum(100, 10)));
    codex(USED(sum(70, 7), sum(70, 7), 'sub'));
    codex(USED(sum(150, 15), sum(50, 5)));
    codex(USED(sum(90, 9), sum(20, 2), 'sub'));
    expect(talk.usage).toMatchObject({ input: 240, output: 24 });
  });

  test('go on when Codex counts from the start again', () => {
    codex(USED(sum(100, 10)));
    codex(USED(sum(30, 3), sum(30, 3)));
    expect(talk.usage).toMatchObject({ input: 130, output: 13 });
  });

  test('figures that are none are left out, and the message still passes', () => {
    for (const wrong of [sum(-5, 1), sum(1.5, 1), { ...sum(1, 1), outputTokens: 'x' }, sum(Number.MAX_SAFE_INTEGER + 1, 1)]) {
      expect(codex(USED(wrong)).on).toBeDefined();
      codex({ method: 'thread/tokenUsage/updated', params: { threadId: 't', tokenUsage: wrong } });
    }
    expect(talk.usage).toBeUndefined();
    codex(USED(sum(100, 10)));
    expect(talk.usage).toMatchObject({ input: 100, output: 10 });
  });
});

test('Codex is started with everything off that sends data elsewhere, in a folder it trusts', () => {
  const folder = '/work/a "quoted" one';
  for (const signIn of ['chatgpt', 'api-key'] as const) {
    const args = codexArguments(folder, signIn);
    expect(args[0]).toBe('app-server');
    const settings = args.slice(1).filter(arg => arg !== '-c').map(setting => Bun.TOML.parse(setting) as Message);
    expect(Object.assign({}, ...settings)).toMatchObject({ web_search: 'disabled', check_for_update_on_startup: false, projects: { [folder]: { trust_level: 'trusted' } } });
    for (const off of ['features.plugins', 'features.apps', 'analytics.enabled', 'feedback.enabled']) expect(args).toContain(`${off}=false`);
    expect(args.includes('forced_login_method="api"')).toBe(signIn === 'api-key');
    expect(args.join(' ').includes('chatgpt.com')).toBe(signIn === 'chatgpt');
  }
});

// Only where a checkout of the pinned Archon is, as `scripts/build-archon.ts` leaves one.
const SOURCE = join(import.meta.dir, '..', '.scratch', 'archon-build', 'work', 'archon', 'packages', 'providers', 'src', 'codex');
test.skipIf(!existsSync(SOURCE))('the lists are what the pinned Archon sends and reads', () => {
  const source = readdirSync(SOURCE).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts')).map(name => readFileSync(join(SOURCE, name), 'utf8')).join('\n');
  const all = (pattern: RegExp) => new Set([...source.matchAll(pattern)].map(([, name]) => name!));
  const asked = all(/\.request\(\s*'([\w/]+)'/g);
  expect(asked.size).toBeGreaterThan(8);
  // The factory answers the first two, and Archon asks the others only outside a step or with a sign-in of its own.
  const elsewhere = ['initialize', 'account/read', 'account/login/start', 'getAuthStatus', 'model/list'];
  expect([...asked].filter(method => !Object.hasOwn(TO_CODEX, method) && !elsewhere.includes(method))).toEqual([]);
  for (const method of Object.keys(TO_CODEX)) expect(source).toContain(`'${method}'`);
  const heard = all(/case '((?:error|(?:item|turn|thread|mcpServer|account)\/[\w/]+))'/g);
  expect([...heard].filter(method => !TO_ARCHON.includes(method))).toEqual(['account/rateLimits/updated']);
  for (const method of TO_ARCHON) expect(source).toContain(`'${method}'`);
});
