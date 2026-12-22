import type { Readable, Writable } from 'node:stream';
import { visibleName } from '../visible.ts';

// The Model Context Protocol over standard input and output, for a server that only has tools: design decision D3 of
// mcp-server-and-commands. One line of JSON is one message, and nothing else is written to the output. There are two ways
// to open, chosen by the client: since 2026-07-28 each request names its version and its client in `_meta`, and before
// that an `initialize` did it once for the process. What the specification says: modelcontextprotocol.io/specification.

/** The revision without a handshake. */
export const CURRENT = '2026-07-28';
/** Those that open with `initialize`, the newest first. */
export const WITH_HANDSHAKE: readonly string[] = ['2025-11-25', '2025-06-18'];

/** The codes of JSON-RPC, and the one that MCP has for a version. */
export const CODES = { noJson: -32700, noRequest: -32600, noMethod: -32601, badParams: -32602, version: -32022 } as const;

/** A longer line ends the server, so that no client can fill the memory. */
export const MAX_LINE = 1024 * 1024;
/** How long a client may keep the list of tools. It changes with a release only. */
const TTL_MS = 300_000;
/** What the last answers get to reach a client that does not read. */
const LAST_WRITE_MS = 1_000;

const PREFIX = 'io.modelcontextprotocol/';

/** One argument of a tool. The schema that the client gets and the check of a call both come from this. */
export interface ToolArgument {
  type: 'string' | 'boolean' | 'integer';
  description: string;
  required?: boolean;
  /** For text: the only values it can have. */
  enum?: readonly string[];
  /** For text: the most characters. */
  maxLength?: number;
}

/** For display and for a client's own rules. The factory relies on none of them. */
export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface Tool {
  name: string;
  title?: string;
  description: string;
  input: Readonly<Record<string, ToolArgument>>;
  annotations: ToolAnnotations;
  /** Whether it can change something. Such calls run one after the other, the others side by side. */
  acts: boolean;
  /** Gets arguments that fit `input`. What it throws becomes a result with `isError`, which the model reads. */
  run(args: Record<string, unknown>, call: ToolCall): Promise<Record<string, unknown>>;
}

export interface ToolCall {
  /** The client cancelled this call. For a tool that does not act, also that the client is gone. */
  signal: AbortSignal;
  /** What the client calls itself, as it came: nobody checked it. */
  client: string;
}

export interface ServeOptions {
  tools: readonly Tool[];
  input: Readable;
  output: Writable;
  /** For the developer, on standard error. */
  err: (line: string) => void;
  /** The version of the factory. */
  version: string;
  signal: AbortSignal;
  /** The text of an error that a tool threw, in words that the client may read. */
  errorText: (error: unknown) => string;
}

type Id = string | number;
type Json = Record<string, unknown>;

/** The request cannot be served at all, so its answer is an error of the protocol and not a result. */
class Refused extends Error {
  constructor(readonly code: number, message: string, readonly data?: Json) {
    super(message);
  }
}

/** The arguments do not fit. The model reads it, and can call again. */
class WrongArguments extends Error {}

/** Serves one client until its input ends or `signal` aborts. Returns the exit code: 1 only after a line that is too long. */
export function serve({ tools, input, output, err, version, signal, errorText }: ServeOptions): Promise<number> {
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  /** The calls that have no answer yet. An id can be a number or the text of the same number. */
  const calls = new Map<string, { stop: AbortController; acts: boolean }>();
  /** What a client that opened with the handshake calls itself. Undefined before it did. */
  let opened: { client: string } | undefined;
  let acting: Promise<unknown> = Promise.resolve();
  let over = false;
  let unwritten = 0;
  let written = () => {};

  const send = (message: Json) => {
    if (over) return;
    unwritten++;
    output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`, () => {
      if (--unwritten === 0) written();
    });
  };
  const refuse = (id: Id | undefined, { code, message, data }: Refused) => send({ ...(id !== undefined && { id }), error: { code, message, ...(data && { data }) } });

  /** The answer to a request, in the form of the generation that asked. */
  const answer = (id: Id, result: Json, current: boolean) =>
    send({ id, result: current ? { resultType: 'complete', ...result, _meta: { [`${PREFIX}serverInfo`]: { name: 'wozka', version } } } : result });

  const list = (params: Json, current: boolean): Json => {
    // There is one page, so no position in it was ever given out.
    if (params.cursor !== undefined) throw new Refused(CODES.badParams, 'There is no such cursor: the list of tools has one page');
    return { tools: tools.map(describeTool), ...(current && { ttlMs: TTL_MS, cacheScope: 'private' }) };
  };

  const call = (id: Id, params: Json, client: string, current: boolean) => {
    const { name, arguments: given = {} } = params;
    if (typeof name !== 'string' || !isObject(given)) throw new Refused(CODES.badParams, 'A call of a tool has a name, and its arguments are an object');
    const tool = byName.get(name);
    if (tool === undefined) throw new Refused(CODES.badParams, `There is no tool ${shown(name)}`);
    const key = JSON.stringify(id);
    const stop = new AbortController();
    calls.set(key, { stop, acts: tool.acts });
    const run = async () => {
      // Cancelled, or the client went away, while it waited for others.
      if (stop.signal.aborted || over) return;
      let result: Json;
      try {
        const value = await tool.run(checkArguments(tool, given), { signal: stop.signal, client });
        result = { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
      } catch (error) {
        result = { content: [{ type: 'text', text: error instanceof WrongArguments ? error.message : errorText(error) }], isError: true };
      }
      if (!stop.signal.aborted) answer(id, result, current);
    };
    const done = (tool.acts ? (acting = acting.then(run)) : run()) as Promise<void>;
    void done.finally(() => calls.delete(key));
  };

  const request = (id: Id, method: string, params: Json) => {
    if (calls.has(JSON.stringify(id))) throw new Refused(CODES.noRequest, 'A request with this id has no answer yet');
    if (method === 'initialize') {
      opened = { client: nameIn(params.clientInfo) };
      const asked = params.protocolVersion;
      return answer(id, { protocolVersion: typeof asked === 'string' && WITH_HANDSHAKE.includes(asked) ? asked : WITH_HANDSHAKE[0], capabilities: { tools: {} }, serverInfo: { name: 'wozka', version } }, false);
    }
    const meta = isObject(params._meta) ? params._meta : {};
    const current = meta[`${PREFIX}protocolVersion`] !== undefined;
    if (current) assertCurrent(meta);
    // An older client can ask this before it opened.
    else if (method === 'ping') return answer(id, {}, false);
    else if (opened === undefined) throw new Refused(CODES.badParams, `The request has no ${PREFIX}protocolVersion in _meta. ${KNOWN}`);
    if (method === 'server/discover' && current) return answer(id, { supportedVersions: [CURRENT], capabilities: { tools: {} }, ttlMs: TTL_MS, cacheScope: 'private' }, true);
    if (method === 'tools/list') return answer(id, list(params, current), current);
    if (method === 'tools/call') return call(id, params, current ? nameIn(meta[`${PREFIX}clientInfo`]) : opened!.client, current);
    throw new Refused(CODES.noMethod, `There is no method ${shown(method)}`);
  };

  /** A message without an id. It gets no answer, also when it means nothing. */
  const notice = (method: string, params: Json) => {
    if (method === 'notifications/cancelled') calls.get(JSON.stringify(params.requestId))?.stop.abort();
  };

  const read = (line: Uint8Array) => {
    let message: unknown;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(line);
      if (text.trim() === '') return;
      message = JSON.parse(text);
    } catch {
      return refuse(undefined, new Refused(CODES.noJson, 'The line is no JSON'));
    }
    if (Array.isArray(message)) return refuse(undefined, new Refused(CODES.noRequest, 'A line holds one message, not a list of them'));
    const { jsonrpc, id, method, params = {} } = isObject(message) ? message : {};
    const known = typeof id === 'string' || Number.isSafeInteger(id) ? (id as Id) : undefined;
    if (jsonrpc !== '2.0' || typeof method !== 'string' || (id !== undefined && known === undefined)) return refuse(known, new Refused(CODES.noRequest, 'This is no request of JSON-RPC 2.0'));
    if (known === undefined) return notice(method, isObject(params) ? params : {});
    try {
      if (!isObject(params)) throw new Refused(CODES.badParams, 'The parameters are no object');
      request(known, method, params);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refuse(known, error);
    }
  };

  return new Promise(resolve => {
    let rest: Buffer[] = [];
    let length = 0;

    const end = async (code: number) => {
      if (over) return;
      over = true;
      signal.removeEventListener('abort', onStop);
      input.off('data', onData).off('end', onEnd).off('close', onEnd);
      input.destroy();
      // One that acts is not told: it goes on to its end, or ends with this process, as after a kill.
      for (const { stop, acts } of calls.values()) if (!acts) stop.abort();
      if (unwritten > 0) await Promise.race([new Promise<void>(done => (written = done)), Bun.sleep(LAST_WRITE_MS)]);
      resolve(code);
    };
    const onEnd = () => void end(0);
    const onStop = onEnd;
    const onData = (chunk: Buffer | string) => {
      let bytes = Buffer.from(chunk as Buffer);
      while (!over) {
        const at = bytes.indexOf(10);
        const part = at < 0 ? bytes : bytes.subarray(0, at);
        length += part.length;
        if (length > MAX_LINE) {
          err(`wozka mcp ended: its client sent a line of more than ${MAX_LINE / 1024 / 1024} MB.`);
          return void end(1);
        }
        if (part.length > 0) rest.push(part);
        if (at < 0) return;
        const line = Buffer.concat(rest);
        rest = [];
        length = 0;
        bytes = bytes.subarray(at + 1);
        read(line);
      }
    };

    // The client is gone when nothing can be written any more, or when its input breaks.
    output.on('error', onEnd);
    input.on('error', onEnd);
    if (signal.aborted) return onEnd();
    signal.addEventListener('abort', onStop, { once: true });
    input.on('data', onData).on('end', onEnd).on('close', onEnd);
  });
}

const KNOWN = `This server knows ${CURRENT}, and ${WITH_HANDSHAKE.join(' and ')} after an initialize.`;

/** What each request of the current revision has to hold. */
function assertCurrent(meta: Json): void {
  const asked = meta[`${PREFIX}protocolVersion`];
  if (typeof asked !== 'string') throw new Refused(CODES.badParams, `${PREFIX}protocolVersion in _meta is no text`);
  if (asked !== CURRENT) throw new Refused(CODES.version, `Unsupported protocol version. ${KNOWN}`, { supported: [CURRENT, ...WITH_HANDSHAKE], requested: asked });
  if (!isObject(meta[`${PREFIX}clientCapabilities`])) throw new Refused(CODES.badParams, `The request has no ${PREFIX}clientCapabilities in _meta`);
}

function describeTool({ name, title, description, input, annotations }: Tool): Json {
  const properties = Object.fromEntries(
    Object.entries(input).map(([key, { type, description, enum: values, maxLength }]) => [key, { type, description, ...(values && { enum: values }), ...(maxLength !== undefined && { maxLength }) }])
  );
  const required = Object.keys(input).filter(key => input[key]!.required);
  return { name, ...(title !== undefined && { title }), description, inputSchema: { type: 'object', properties, ...(required.length > 0 && { required }), additionalProperties: false }, annotations };
}

const FITS: Readonly<Record<ToolArgument['type'], { is: (value: unknown) => boolean; name: string }>> = {
  string: { is: value => typeof value === 'string', name: 'text' },
  boolean: { is: value => typeof value === 'boolean', name: 'true or false' },
  integer: { is: Number.isSafeInteger, name: 'a whole number' },
};

/** Returns only what the declaration names. */
function checkArguments({ name: tool, input }: Tool, given: Json): Json {
  const takes = Object.keys(input).length === 0 ? 'It takes none.' : `It takes: ${Object.keys(input).join(', ')}.`;
  const other = Object.keys(given).find(key => !Object.hasOwn(input, key));
  if (other !== undefined) throw new WrongArguments(`${tool} has no argument ${shown(other)}. ${takes} Nothing was done.`);
  const args: Json = {};
  for (const [key, { type, required = false, enum: values, maxLength }] of Object.entries(input)) {
    const value = Object.hasOwn(given, key) ? given[key] : undefined;
    if (value === undefined) {
      if (required) throw new WrongArguments(`${tool} needs the argument ${key}. ${takes} Nothing was done.`);
      continue;
    }
    if (!FITS[type].is(value)) throw new WrongArguments(`The argument ${key} of ${tool} has to be ${FITS[type].name}. Nothing was done.`);
    if (typeof value === 'string' && values !== undefined && !values.includes(value)) throw new WrongArguments(`The argument ${key} of ${tool} has to be one of: ${values.join(', ')}. Nothing was done.`);
    if (typeof value === 'string' && maxLength !== undefined && [...value].length > maxLength) throw new WrongArguments(`The argument ${key} of ${tool} has at most ${maxLength} characters. Nothing was done.`);
    args[key] = value;
  }
  return args;
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A name that the client sent, short enough for a message about it. */
const shown = (name: string): string => `"${visibleName(name.slice(0, 100))}"`;

const nameIn = (info: unknown): string => (isObject(info) && typeof info.name === 'string' ? info.name : '');
