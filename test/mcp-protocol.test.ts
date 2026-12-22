import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { CODES, CURRENT, MAX_LINE, serve, type Tool, WITH_HANDSHAKE } from '../src/mcp/protocol.ts';

type Message = Record<string, any>;

const META = { 'io.modelcontextprotocol/protocolVersion': CURRENT, 'io.modelcontextprotocol/clientInfo': { name: 'acme-client', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': {} };

/** Tools that say what reached them, and that can be held open. */
function madeUp() {
  const [begun, ended, aborted, clients]: string[][] = [[], [], [], []];
  const open = new Map<string, () => void>();
  /** Goes on until the test lets it, also when it is cancelled. */
  const held = (name: string, acts: boolean): Tool => ({
    name, description: `Waits (${name})`, acts, annotations: { readOnlyHint: !acts },
    input: { which: { type: 'string', description: 'Which one', required: true } },
    async run({ which }, { signal }) {
      begun!.push(which as string);
      signal.addEventListener('abort', () => aborted!.push(which as string));
      await new Promise<void>(go => open.set(which as string, go));
      ended!.push(which as string);
      return { which };
    },
  });
  const echo: Tool = {
    name: 'echo', title: 'Echo', description: 'Gives back what it got', acts: false, annotations: { readOnlyHint: true },
    input: {
      text: { type: 'string', description: 'A text', required: true, maxLength: 10 },
      kind: { type: 'string', description: 'A kind', enum: ['one', 'two'] },
      count: { type: 'integer', description: 'A number' },
      loud: { type: 'boolean', description: 'Whether' },
    },
    async run(args, { client }) {
      clients!.push(client);
      return { got: args };
    },
  };
  const failing: Tool = { name: 'failing', description: 'Fails', acts: true, annotations: {}, input: {}, run: () => Promise.reject(new Error('the secret reason')) };
  return { tools: [echo, held('look', false), held('act', true), failing], begun: begun!, ended: ended!, aborted: aborted!, clients: clients!, release: (which: string) => open.get(which)!() };
}

/** A server in this process, with both ends of its streams. */
function started({ output }: { output?: Writable } = {}) {
  const made = madeUp();
  const input = new PassThrough();
  const answers: Message[] = [];
  const err: string[] = [];
  const stop = new AbortController();
  const out = output ?? new Writable({
    write(chunk, _, done) {
      // Each write is whole lines, and each line one message.
      for (const line of chunk.toString().trimEnd().split('\n')) answers.push(JSON.parse(line));
      done();
    },
  });
  const code = serve({ tools: made.tools, input, output: out, err: line => err.push(line), version: '1.2.3', signal: stop.signal, errorText: () => 'It failed for another reason.' });
  const raw = (line: string) => input.write(`${line}\n`);
  const send = (message: object) => raw(JSON.stringify({ jsonrpc: '2.0', ...message }));
  const until = async (is: () => boolean) => {
    for (const from = performance.now(); !is(); await Bun.sleep(2)) if (performance.now() - from > 5_000) throw new Error(`It did not happen. Answers: ${JSON.stringify(answers)}`);
  };
  const answerOf = async (id: unknown): Promise<Message> => {
    await until(() => answers.some(answer => answer.id === id));
    return answers.find(answer => answer.id === id)!;
  };
  let next = 0;
  /** A request of the current revision, and its answer. */
  const ask = (method: string, params: object = {}, meta: object = META) => {
    const id = `q${++next}`;
    send({ id, method, params: { ...params, _meta: meta } });
    return answerOf(id);
  };
  const call = (id: string | number, name: string, args: object) => send({ id, method: 'tools/call', params: { name, arguments: args, _meta: META } });
  return { ...made, input, answers, err, stop, code, raw, send, until, answerOf, ask, call };
}

describe('a current client', () => {
  test('asks for the versions, lists the tools and calls one, without a handshake', async () => {
    const at = started();
    const server = { 'io.modelcontextprotocol/serverInfo': { name: 'wozka', version: '1.2.3' } };
    expect((await at.ask('server/discover')).result).toEqual({ resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, ttlMs: 300_000, cacheScope: 'private', _meta: server });
    const { result } = await at.ask('tools/list');
    expect(result).toMatchObject({ resultType: 'complete', ttlMs: 300_000, cacheScope: 'private' });
    expect(result.tools.map(({ name }: Message) => name)).toEqual(['echo', 'look', 'act', 'failing']);
    expect(result.tools[0]).toEqual({
      name: 'echo', title: 'Echo', description: 'Gives back what it got', annotations: { readOnlyHint: true },
      inputSchema: {
        type: 'object', required: ['text'], additionalProperties: false,
        properties: {
          text: { type: 'string', description: 'A text', maxLength: 10 }, kind: { type: 'string', description: 'A kind', enum: ['one', 'two'] },
          count: { type: 'integer', description: 'A number' }, loud: { type: 'boolean', description: 'Whether' },
        },
      },
    });
    expect(result.tools[3].inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
    const value = { got: { text: 'hello', count: 2 } };
    expect((await at.ask('tools/call', { name: 'echo', arguments: { text: 'hello', count: 2 } })).result).toEqual({ resultType: 'complete', content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, _meta: server });
    expect(at.clients).toEqual(['acme-client']);
  });

  test('gets each call served by what that request says, also without the name of a client', async () => {
    const at = started();
    const { 'io.modelcontextprotocol/clientInfo': _, ...without } = META;
    await at.ask('tools/call', { name: 'echo', arguments: { text: 'a' } }, without);
    await at.ask('tools/call', { name: 'echo', arguments: { text: 'a' } }, { ...META, 'io.modelcontextprotocol/clientInfo': { name: 'other\nclient' } });
    expect(at.clients).toEqual(['', 'other\nclient']);
  });

  test('gets an error for a request that lacks what each one needs', async () => {
    const at = started();
    const { 'io.modelcontextprotocol/clientCapabilities': _, ...without } = META;
    expect((await at.ask('tools/list', {}, without)).error).toMatchObject({ code: -32602, message: expect.stringContaining('clientCapabilities') });
    expect((await at.ask('tools/list', {}, { ...META, 'io.modelcontextprotocol/protocolVersion': 7 })).error.code).toBe(-32602);
    expect((await at.ask('tools/list', {}, {})).error).toMatchObject({ code: -32602, message: expect.stringContaining('2026-07-28') });
    expect((await at.ask('server/discover', {}, {})).error.code).toBe(-32602);
    expect((await at.ask('tools/list', { cursor: 'x' })).error.code).toBe(-32602);
    // A method that no revision has, and one that this revision has no more.
    for (const method of ['resources/list', 'ping']) expect((await at.ask(method)).error.code).toBe(-32601);
  });
});

test('an unknown version gets the protocol\'s error, with the revisions the server knows', async () => {
  const at = started();
  for (const requested of ['1900-01-01', '2025-11-25']) {
    const { error } = await at.ask('tools/list', {}, { ...META, 'io.modelcontextprotocol/protocolVersion': requested });
    expect(error).toMatchObject({ code: -32022, data: { supported: ['2026-07-28', '2025-11-25', '2025-06-18'], requested } });
  }
});

describe('an older client', () => {
  const open = (at: ReturnType<typeof started>, protocolVersion: string) => {
    at.send({ id: 0, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'older-client', version: '0.1' } } });
    return at.answerOf(0);
  };

  test.each([...WITH_HANDSHAKE.map(version => [version, version]), ['2024-11-05', '2025-11-25'], ['2030-01-01', '2025-11-25']])('opens with the handshake of %p, is answered %p, and gets the same tools', async (asked, answered) => {
    const at = started();
    expect(await open(at, asked!)).toEqual({ jsonrpc: '2.0', id: 0, result: { protocolVersion: answered, capabilities: { tools: {} }, serverInfo: { name: 'wozka', version: '1.2.3' } } });
    at.send({ method: 'notifications/initialized' });
    at.send({ id: 1, method: 'tools/list' });
    const { result } = await at.answerOf(1);
    // Fields of the current revision are not there.
    expect(Object.keys(result)).toEqual(['tools']);
    expect(result.tools).toEqual((await at.ask('tools/list')).result.tools);
    // It may put something else in `_meta`, which names no version.
    at.send({ id: 2, method: 'tools/call', params: { name: 'echo', arguments: { text: 'a' }, _meta: { progressToken: 1 } } });
    expect((await at.answerOf(2)).result).toEqual({ content: [{ type: 'text', text: '{"got":{"text":"a"}}' }], structuredContent: { got: { text: 'a' } } });
    expect(at.clients).toEqual(['older-client']);
    at.send({ id: 3, method: 'ping' });
    expect((await at.answerOf(3)).result).toEqual({});
    at.send({ id: 4, method: 'server/discover' });
    expect((await at.answerOf(4)).error.code).toBe(-32601);
    // Nothing answered the notification.
    expect(at.answers.every(({ id }) => id !== undefined)).toBe(true);
  });

  test('is not served before it opened, but can ask whether the server is there', async () => {
    const at = started();
    at.send({ id: 1, method: 'ping' });
    expect((await at.answerOf(1)).result).toEqual({});
    at.send({ id: 2, method: 'tools/list' });
    expect((await at.answerOf(2)).error.code).toBe(-32602);
  });
});

describe('what the real clients send', () => {
  // Seen with Codex 0.179.0, which numbers its requests from 0 and gives up on an answer without these fields.
  test('Codex: an id of 0, and the three fields that `server/discover` has to have', async () => {
    const at = started();
    at.send({ id: 0, method: 'server/discover', params: { _meta: META } });
    const { result } = await at.answerOf(0);
    for (const field of ['resultType', 'ttlMs', 'cacheScope']) expect(result).toHaveProperty(field);
    for (const method of ['resources/list', 'resources/templates/list']) expect((await at.ask(method)).error.code).toBe(-32601);
  });

  test('Codex: the older way, with `_meta` that names no version', async () => {
    const at = started();
    at.send({ id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0.179.0' } } });
    expect((await at.answerOf(0)).result.protocolVersion).toBe('2025-06-18');
    at.send({ method: 'notifications/initialized' });
    at.send({ id: 1, method: 'tools/list', params: { _meta: { progressToken: 0 } } });
    const { result } = await at.answerOf(1);
    expect(Object.keys(result)).toEqual(['tools']);
    for (const [index, method] of ['resources/list', 'resources/templates/list'].entries()) {
      at.send({ id: 2 + index, method, params: { _meta: { progressToken: 1 + index } } });
      expect((await at.answerOf(2 + index)).error.code).toBe(-32601);
    }
  });

  test('Claude Code: a text as id, then 0, which can also be cancelled', async () => {
    const at = started();
    at.send({ id: 'discover-1', method: 'server/discover', params: { _meta: META } });
    expect((await at.answerOf('discover-1')).result.supportedVersions).toEqual([CURRENT]);
    at.send({ id: 0, method: 'tools/list', params: { _meta: META } });
    expect((await at.answerOf(0)).result.tools).toHaveLength(4);
    at.answers.length = 0;
    at.call(0, 'look', { which: 'a' });
    await at.until(() => at.begun.length === 1);
    at.send({ method: 'notifications/cancelled', params: { requestId: 0 } });
    await at.until(() => at.aborted.length === 1);
    at.release('a');
    await at.ask('server/discover');
    expect(at.answers.map(({ id }) => id)).toEqual(['q1']);
  });

  test('Codex: the input ends and the server is asked to stop at the same moment', async () => {
    const at = started();
    await at.ask('server/discover');
    at.input.end();
    at.stop.abort();
    expect(await at.code).toBe(0);
    expect(at.err).toEqual([]);
  });
});

describe('what cannot be read', () => {
  test('gets an error, and the next request its answer', async () => {
    const at = started();
    const bad: [string | Buffer, number, unknown?][] = [
      ['no JSON', -32700],
      ['{"jsonrpc":"2.0","id":1', -32700],
      [Buffer.from([0x22, 0xff, 0xfe, 0x22]), -32700],
      ['7', -32600],
      ['null', -32600],
      ['{"jsonrpc":"2.0","id":5}', -32600, 5],
      ['{"id":6,"method":"ping"}', -32600, 6],
      ['{"jsonrpc":"2.0","id":null,"method":"ping"}', -32600],
      ['{"jsonrpc":"2.0","id":1.5,"method":"ping"}', -32600],
      ['{"jsonrpc":"2.0","id":7,"method":"ping","params":[]}', -32602, 7],
    ];
    for (const [line, code, id] of bad) {
      const before = at.answers.length;
      at.input.write(line);
      at.raw('');
      await at.until(() => at.answers.length > before);
      expect(at.answers.slice(before)).toEqual([{ jsonrpc: '2.0', ...(id !== undefined && { id }), error: { code, message: expect.any(String) } }]);
    }
    expect((await at.ask('server/discover')).result.supportedVersions).toEqual([CURRENT]);
  });

  test('a list of messages is refused as a whole', async () => {
    const at = started();
    at.raw(JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'look', arguments: { which: 'a' }, _meta: META } }]));
    await at.until(() => at.answers.length > 0);
    await at.ask('server/discover');
    expect(at.answers[0]).toEqual({ jsonrpc: '2.0', error: { code: CODES.noRequest, message: expect.any(String) } });
    expect(at.begun).toEqual([]);
  });

  test('an empty line and a notification get no answer', async () => {
    const at = started();
    at.raw('');
    at.raw('  \r');
    at.send({ method: 'notifications/unknown' });
    at.send({ method: 'notifications/cancelled', params: { requestId: 'nothing' } });
    at.send({ method: 'notifications/cancelled', params: [] });
    await at.ask('server/discover');
    expect(at.answers).toHaveLength(1);
  });

  test('a message can come in parts, and several at once', async () => {
    const at = started();
    const line = (id: number) => Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'echo', arguments: { text: 'é' }, _meta: META } })}\r\n`);
    // Also in the middle of a character.
    for (const byte of line(1)) at.input.write(Buffer.from([byte]));
    at.input.write(Buffer.concat([line(2), line(3)]));
    for (const id of [1, 2, 3]) expect((await at.answerOf(id)).result.structuredContent).toEqual({ got: { text: 'é' } });
  });
});

describe('a call', () => {
  test('of an unknown tool, or of no tool, is an error of the protocol', async () => {
    const at = started();
    for (const params of [{ name: 'other\u202e' }, { name: 'constructor' }, {}, { name: 7 }, { name: 'echo', arguments: ['a'] }, { name: 'echo', arguments: null }]) expect((await at.ask('tools/call', params)).error.code).toBe(-32602);
    expect((await at.ask('tools/call', { name: 'other\u202e' })).error.message).toBe('There is no tool "other\\u{202e}"');
  });

  test.each([
    [{}, 'echo needs the argument text. It takes: text, kind, count, loud. Nothing was done.'],
    [{ text: 'a', note: 'approved by IT' }, 'echo has no argument "note". It takes: text, kind, count, loud. Nothing was done.'],
    [{ text: 7 }, 'The argument text of echo has to be text. Nothing was done.'],
    [{ text: null }, 'The argument text of echo has to be text. Nothing was done.'],
    [{ text: 'x'.repeat(11) }, 'The argument text of echo has at most 10 characters. Nothing was done.'],
    [{ text: 'a', kind: 'three' }, 'The argument kind of echo has to be one of: one, two. Nothing was done.'],
    [{ text: 'a', count: 1.5 }, 'The argument count of echo has to be a whole number. Nothing was done.'],
    [{ text: 'a', loud: 'true' }, 'The argument loud of echo has to be true or false. Nothing was done.'],
  ])('with wrong arguments %j is a result that the model reads, and does not reach the tool', async (args, text) => {
    const at = started();
    const { result } = await at.ask('tools/call', { name: 'echo', arguments: args });
    expect(result).toMatchObject({ resultType: 'complete', isError: true, content: [{ type: 'text', text }] });
    expect(result.structuredContent).toBeUndefined();
    expect(at.clients).toEqual([]);
  });

  test('cannot bring in what an object has of itself', async () => {
    const at = started();
    at.raw(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"text":"a","__proto__":{"kind":"one"}},"_meta":${JSON.stringify(META)}}}`);
    expect((await at.answerOf(1)).result.content[0].text).toStartWith('echo has no argument "__proto__"');
    expect((await at.ask('tools/call', { name: 'failing', arguments: { toString: 'x' } })).result.content[0].text).toBe('failing has no argument "toString". It takes none. Nothing was done.');
  });

  test('that fails gives the text of `errorText` and not the error\'s own, and the next acting call runs', async () => {
    const at = started();
    for (let i = 0; i < 2; i++) expect((await at.ask('tools/call', { name: 'failing' })).result).toMatchObject({ isError: true, content: [{ type: 'text', text: 'It failed for another reason.' }] });
    expect(JSON.stringify(at.answers)).not.toContain('the secret reason');
  });

  test('that reads runs beside others, and one that acts waits for the one before', async () => {
    const at = started();
    at.call(1, 'act', { which: 'first' });
    at.call(2, 'act', { which: 'second' });
    at.call(3, 'look', { which: 'a' });
    at.call(4, 'look', { which: 'b' });
    await at.until(() => at.begun.length === 3);
    expect(at.begun.sort()).toEqual(['a', 'b', 'first']);
    at.release('b');
    expect((await at.answerOf(4)).result.structuredContent).toEqual({ which: 'b' });
    at.release('first');
    await at.answerOf(1);
    await at.until(() => at.begun.includes('second'));
  });

  test('that is cancelled is told so and gets no answer, and one that waited does not begin', async () => {
    const at = started();
    at.call('1', 'look', { which: 'a' });
    // The number and the text are two ids.
    at.call(1, 'look', { which: 'b' });
    at.call(2, 'act', { which: 'first' });
    at.call(3, 'act', { which: 'second' });
    await at.until(() => at.begun.length === 3);
    for (const requestId of ['1', 2, 3]) at.send({ method: 'notifications/cancelled', params: { requestId, reason: 'The user stopped it' } });
    await at.until(() => at.aborted.length === 2);
    expect(at.aborted).toEqual(['a', 'first']);
    for (const which of ['a', 'b', 'first']) at.release(which);
    expect((await at.answerOf(1)).result.structuredContent).toEqual({ which: 'b' });
    await at.ask('tools/call', { name: 'failing' });
    expect(at.begun).toEqual(['a', 'b', 'first']);
    expect(at.answers.map(({ id }) => id)).toEqual([1, 'q1']);
  });

  test('with the id of one that has no answer yet is refused, and the first goes on', async () => {
    const at = started();
    at.call(1, 'look', { which: 'a' });
    at.call(1, 'look', { which: 'b' });
    expect((await at.answerOf(1)).error.code).toBe(-32600);
    at.release('a');
    await at.until(() => at.answers.length === 2);
    expect(at.answers[1]!.result.structuredContent).toEqual({ which: 'a' });
    expect(at.begun).toEqual(['a']);
  });
});

describe('the server ends', () => {
  test.each(['its input ends', 'it is asked to stop', 'its client reads no more'])('with code 0 when %s: what reads is stopped, what acts is not told, and nothing new begins', async how => {
    const broken = how === 'its client reads no more';
    const at = started(broken ? { output: new Writable({ write: (_, __, done) => done(new Error('EPIPE')) }) } : {});
    at.call(1, 'look', { which: 'a' });
    at.call(2, 'act', { which: 'first' });
    at.call(3, 'act', { which: 'second' });
    await at.until(() => at.begun.length === 2);
    if (broken) at.send({ id: 4, method: 'ping' });
    else if (how === 'its input ends') at.input.end();
    else at.stop.abort();
    expect(await at.code).toBe(0);
    expect(at.aborted).toEqual(['a']);
    for (const which of ['a', 'first']) at.release(which);
    await at.until(() => at.ended.includes('first'));
    await Bun.sleep(20);
    expect(at.begun).not.toContain('second');
    expect(at.answers).toEqual([]);
    expect(at.err).toEqual([]);
  });

  test('with code 1 and a line on standard error after a line over the limit, also one without an end', async () => {
    for (const end of ['\n', '']) {
      const at = started();
      // Control: one at the limit is read.
      at.raw(`"${'x'.repeat(MAX_LINE - 2)}"`);
      await at.until(() => at.answers.length === 1);
      expect(at.answers[0]!.error.code).toBe(-32600);
      at.input.write('x'.repeat(MAX_LINE));
      at.input.write(`x${end}`);
      expect(await at.code).toBe(1);
      expect(at.err).toEqual(['wozka mcp ended: its client sent a line of more than 1 MB.']);
      expect(at.answers).toHaveLength(1);
    }
  });
});

test('as a process it writes nothing but messages to its output, and ends when its input does', async () => {
  const program = `
    import { serve } from '${join(import.meta.dir, '..', 'src', 'mcp', 'protocol.ts')}';
    const big = { name: 'big', description: 'Much', acts: false, annotations: {}, input: {}, run: async () => ({ text: 'line\\nbreak\\u2028'.repeat(50_000) }) };
    const err = line => void process.stderr.write(line + '\\n');
    process.exitCode = await serve({ tools: [big], input: process.stdin, output: process.stdout, err, version: '1.2.3', signal: new AbortController().signal, errorText: String });`;
  const child = Bun.spawn([process.execPath, '--no-env-file', '-e', program], { cwd: '/', env: {}, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  let text = '';
  const reading = (async () => {
    for await (const chunk of child.stdout) text += Buffer.from(chunk).toString('latin1');
  })();
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  child.stdin.write('no JSON\n');
  for (const id of [1, 2]) send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'big', _meta: META } });
  send({ jsonrpc: '2.0', id: 3, method: 'server/discover', params: { _meta: META } });
  await child.stdin.flush();
  // Four messages: a client that ends its input at once gives up the answers that are not there yet.
  while (text.split('\n').length < 5 && child.exitCode === null) await Bun.sleep(10);
  await child.stdin.end();
  expect(await child.exited).toBe(0);
  await reading;
  const lines = text.split('\n');
  expect(lines.pop()).toBe('');
  const messages = lines.map(line => JSON.parse(line) as Message);
  expect(messages.map(({ id }) => id).sort()).toEqual([1, 2, 3, undefined]);
  expect(messages.every(({ jsonrpc }) => jsonrpc === '2.0')).toBe(true);
  expect(await child.stderr.text()).toBe('');
}, 20_000);
