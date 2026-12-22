// The compiled `wozka mcp` with the real Claude Code and Codex of this machine: docs/testing.md, "The tests with Claude
// Code and Codex". They run only when asked for. Without a model both only connect and list the tools, each with a
// configuration folder of its own, so neither needs a sign-in and nothing of yours is read or changed.
//   WOZKA_TEST_MCP_CLIENTS=1 bun --no-env-file test --preload ./test/cleanup.ts ./e2e/mcp-clients.test.ts
// With WOZKA_TEST_MODEL=1 there is also one short conversation, which uses your Claude plan.
import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildFactory } from '../scripts/build-factory.ts';
import { exec } from '../src/exec.ts';
import { exampleManifest, tempDir, writeProgram } from '../test/helpers.ts';
import { session } from './mcp-session.ts';

setDefaultTimeout(120_000);

const asked = process.env.WOZKA_TEST_MCP_CLIENTS === '1';
const withModel = process.env.WOZKA_TEST_MODEL === '1';
const PATH = process.env.PATH!;

let program: string;
/** A factory folder with a configuration and nothing else. */
let factory: string;
/** The names of the tools, as a session of our own gets them. */
let tools: string[];

beforeAll(async () => {
  if (!asked && !withModel) return;
  program = join(tempDir(), 'wozka');
  await buildFactory(exampleManifest(), program);
  factory = tempDir();
  mkdirSync(join(factory, 'releases'));
  writeFileSync(join(factory, 'config.yaml'), 'projects:\n  - repo: github.com/acme/webshop\n', { mode: 0o600 });
  const own = session([program, 'mcp'], { cwd: factory, env: { HOME: factory, PATH, WOZKA_HOME: factory } });
  tools = ((await own.ask('tools/list')).tools as { name: string }[]).map(({ name }) => name).sort();
  await own.end();
  expect(tools).toContain('start_work');
});

/** The program of the client, or an error that says it is missing: it was asked for. */
function clientNamed(name: string): string {
  const found = Bun.which(name, { PATH });
  if (found === null) throw new Error(`There is no ${name} on your PATH`);
  return found;
}

describe.skipIf(!asked)('a client connects and lists the tools, without a model', () => {
  test('Claude Code', async () => {
    const claude = clientNamed('claude');
    const [configuration, cwd] = [tempDir(), tempDir()];
    // `claude mcp list` says that it connected and names no tool, so what the server answers is kept beside.
    const answers = join(tempDir(), 'answers.jsonl');
    const kept = join(tempDir(), 'wozka-kept');
    writeProgram(kept, `#!/bin/sh\n'${program}' "$@" | tee '${answers}'\n`);
    const env = { HOME: homedir(), PATH, TERM: 'dumb', CLAUDE_CONFIG_DIR: configuration, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    const run = (...args: string[]) => exec(claude, args, { cwd, env, timeoutMs: 60_000 });
    const added = await run('mcp', 'add', 'wozka', '-e', `WOZKA_HOME=${factory}`, '--', kept, 'mcp');
    expect(added.code).toBe(0);
    // Its exit code says nothing about the server.
    const { stdout } = await run('mcp', 'list');
    expect(stdout).toMatch(/^wozka: .*Connected/m);
    expect(stdout).not.toContain('tools fetch failed');
    const listed = readFileSync(answers, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)).find(({ result }) => result?.tools !== undefined);
    expect(listed?.result.tools.map(({ name }: { name: string }) => name).sort()).toEqual(tools);
  });

  test('Codex', async () => {
    const codex = clientNamed('codex');
    const [configuration, cwd] = [tempDir(), tempDir()];
    const env = { HOME: homedir(), PATH, TERM: 'dumb', CODEX_HOME: configuration };
    const added = await exec(codex, ['mcp', 'add', 'wozka', '--env', `WOZKA_HOME=${factory}`, '--', program, 'mcp'], { cwd, env, timeoutMs: 60_000 });
    expect(added.code).toBe(0);
    const server = Bun.spawn([codex, 'app-server'], { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
    try {
      const say = (message: object) => {
        server.stdin.write(`${JSON.stringify(message)}\n`);
        server.stdin.flush();
      };
      say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'wozka-test', version: '0.0.1' }, capabilities: { experimentalApi: true } } });
      say({ method: 'initialized' });
      say({ id: 2, method: 'mcpServerStatus/list', params: {} });
      const found = await answerTo(server.stdout, 2);
      const wozka = found.result.data.find(({ name }: { name: string }) => name === 'wozka');
      expect(wozka?.toolsError ?? null).toBeNull();
      expect(Object.keys(wozka?.tools ?? {}).sort()).toEqual(tools);
      server.stdin.end();
      expect(await server.exited).toBe(0);
    } finally {
      server.kill();
    }
  });
});

/** The answer with this id. What else the program says holds the name of the machine, so an error does not repeat it. */
async function answerTo(output: ReadableStream<Uint8Array>, id: number): Promise<any> {
  let rest = '';
  const decoder = new TextDecoder();
  const reader = output.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`Codex ended before it answered ${id}`);
      const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const message = JSON.parse(line);
        if (message.id === id && message.method === undefined) return message;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// Claude Code's own name for the smallest model, so that this need not change with every new one.
describe.skipIf(!withModel)('a conversation with the smallest model', () => {
  test('Claude Code asks for the status and reports it', async () => {
    const claude = clientNamed('claude');
    const mcp = JSON.stringify({ mcpServers: { wozka: { command: program, args: ['mcp'], env: { WOZKA_HOME: factory } } } });
    // With your sign-in, but none of your settings, of your other servers, and of Claude Code's own tools.
    const { code, stdout } = await exec(claude, [
      '-p', 'Use the status tool of the wozka server once. Then answer with the name of the repo that it lists, and nothing else.',
      '--model', 'haiku', '--max-turns', '4', '--tools', '', '--allowedTools', 'mcp__wozka__status', '--strict-mcp-config', '--mcp-config', mcp,
      '--setting-sources', '', '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
    ], { cwd: tempDir(), env: { HOME: homedir(), USER: process.env.USER!, PATH, TERM: 'dumb', DISABLE_AUTOUPDATER: '1' }, timeoutMs: 110_000 });
    expect(code).toBe(0);
    const messages = stdout.trimEnd().split('\n').map(line => JSON.parse(line));
    const used = messages.flatMap(({ type, message }) => (type === 'assistant' ? message.content : [])).filter(({ type }) => type === 'tool_use').map(({ name }) => name);
    expect(used).toContain('mcp__wozka__status');
    expect(messages.find(({ type }) => type === 'result')).toMatchObject({ is_error: false, result: expect.stringContaining('acme/webshop') });
  });
});
