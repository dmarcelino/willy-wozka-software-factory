// Holds the real sbx against what the stand-in and the factory take for granted: docs/testing.md.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSandboxName } from '../src/check-sandbox.ts';
import { exec, type ExecResult } from '../src/exec.ts';
import { SANDBOX_DEFAULTS } from '../src/sandbox-defaults.ts';
import { runSbx } from '../src/sbx.ts';
import { tempDir } from '../test/helpers.ts';
import { sbxContract } from '../test/sbx-contract.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(180_000);

const program = await readySbx();
/** The developer's own sandboxes. Not all fields, because some change by themselves. */
const others = async () =>
  (JSON.parse((await runSbx(program, ['ls', '--json'])).stdout) as Record<string, unknown>[]).map(({ id, name, status }) => ({ id, name, status }));
/** What holds for all sandboxes. The order of the rules is not fixed. */
const machine = async () => {
  const { rules } = JSON.parse((await runSbx(program, ['policy', 'ls', '--json'])).stdout) as { rules: { id: string; scope: string }[] };
  const settings = JSON.parse((await runSbx(program, ['settings', 'ls', '--json'])).stdout) as { key: string; value: unknown }[];
  return { rules: rules.filter(({ scope }) => !scope.startsWith('sandbox:')).sort((a, b) => a.id.localeCompare(b.id)), settings };
};
const before = { others: await others(), machine: await machine() };

sbxContract(program);

/** The options of a sandbox of the factory without its block. */
const unblocked = SANDBOX_DEFAULTS.slice(0, SANDBOX_DEFAULTS.indexOf('--deny-network'));

/** A kit that asks for one thing of sbx. A sandbox gets it without a question to the developer. */
function kitAsking(type: string, config: string): string {
  const folder = join(tempDir(), 'example-kit');
  const kit = `# syntax=docker/sandbox-kit:3
schemaVersion: "3"
kind: mixin
capabilities:
  - type: com.docker.sandbox/${type}
    optional: true
    config: ${config}
`;
  mkdirSync(folder);
  writeFileSync(join(folder, 'example-kit.yaml'), kit);
  return folder;
}

type Call = (args: readonly string[], timeoutMs?: number) => Promise<ExecResult>;

/** What `command` does in a new sandbox from `kit`, made with the given options. */
async function inSandbox(options: readonly string[], kit: string, command: readonly string[], create: Call = (args, ms) => runSbx(program, args, ms)) {
  const name = checkSandboxName();
  try {
    const made = await create(['create', 'shell', tempDir(), '--name', name, ...options, '--kit', kit, '--no-input', '--no-progress'], 120_000);
    if (made.code !== 0) throw new Error(made.stderr);
    return await runSbx(program, ['exec', name, ...command]);
  } finally {
    await runSbx(program, ['rm', '--force', name]);
  }
}

test('a kit that allows a site does not open it in a sandbox of the factory', async () => {
  const kit = kitAsking('network-policy@1', '{runtime: {allow: ["example.com:443"]}}');
  const command = ['curl', '-s', '-m', '10', '-o', '/dev/null', '-w', '%{http_code}', 'https://example.com/'];
  expect((await inSandbox(unblocked, kit, command)).stdout).toBe('200');
  expect((await inSandbox(SANDBOX_DEFAULTS, kit, command)).stdout).toBe('403');
});

test('a program in a sandbox of the factory has no tool to find or add MCP servers', async () => {
  const script = `
import json, os, urllib.request
session = None
def call(method, params, id):
    global session
    headers = {'content-type': 'application/json', 'accept': 'application/json, text/event-stream'}
    if session: headers['mcp-session-id'] = session
    body = {'jsonrpc': '2.0', 'method': method, 'params': params}
    if id: body['id'] = id
    answer = urllib.request.urlopen(urllib.request.Request(os.environ['MCP_GATEWAY_URL'], json.dumps(body).encode(), headers), timeout=10)
    session = answer.headers.get('mcp-session-id') or session
    return answer.read().decode()
call('initialize', {'protocolVersion': '2025-03-26', 'capabilities': {}, 'clientInfo': {'name': 'test', 'version': '1'}}, 1)
call('notifications/initialized', {}, None)
for line in call('tools/list', {}, 2).splitlines():
    if line.startswith('data:'): print(*sorted(tool['name'] for tool in json.loads(line[5:])['result']['tools']))
`;
  const kit = kitAsking('network-policy@1', '{runtime: {allow: ["example.com:443"]}}');
  const tools = async (options: readonly string[]) => (await inSandbox(options, kit, ['python3', '-I', '-c', script])).stdout.trim().split(' ');
  expect(await tools(['--skills', 'off'])).toEqual(expect.arrayContaining(['mcp-add', 'mcp-find']));
  expect(await tools(SANDBOX_DEFAULTS)).toEqual(['code-mode', 'mcp-exec']);
});

describe('with a kit that asks for the SSH agent, and a throwaway agent in the shell', () => {
  // On a machine where forwarding is off, no sandbox gets an agent, so there is nothing to show.
  const forwarding = before.machine.settings.some(({ key, value }) => key === 'ssh.agentForwardingEnabled' && value === true);

  test.skipIf(!forwarding)('a sandbox of the factory gets none', async () => {
    const dir = tempDir();
    const [key, socket] = [join(dir, 'key'), join(dir, 'agent.sock')];
    const run = (file: string, args: string[], env: Record<string, string> = {}) => exec(file, args, { cwd: dir, env: { HOME: process.env.HOME!, ...env }, timeoutMs: 120_000 });
    expect((await run('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'throwaway', '-f', key])).code).toBe(0);
    const agent = Bun.spawn(['/usr/bin/ssh-agent', '-D', '-a', socket], { stdout: 'ignore', stderr: 'ignore', env: {} });
    const shell = process.env.SSH_AUTH_SOCK;
    try {
      while (!existsSync(socket)) await Bun.sleep(50);
      expect((await run('/usr/bin/ssh-add', ['-q', key], { SSH_AUTH_SOCK: socket })).code).toBe(0);
      process.env.SSH_AUTH_SOCK = socket;
      const kit = kitAsking('ssh-agent@1', '{phase: runtime}');
      const asDeveloper: Call = args => run(program, [...args], { PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: socket });
      expect((await inSandbox(SANDBOX_DEFAULTS, kit, ['ssh-add', '-l'], asDeveloper)).stdout).toContain('throwaway');
      expect(await inSandbox(SANDBOX_DEFAULTS, kit, ['ssh-add', '-l'])).toMatchObject({ code: 2, stdout: '' });
    } finally {
      if (shell === undefined) delete process.env.SSH_AUTH_SOCK;
      else process.env.SSH_AUTH_SOCK = shell;
      agent.kill();
      await agent.exited;
    }
  });
});

test('the sandboxes, the rules and the settings that were there before are the same, and no other is left', async () => {
  expect(await others()).toEqual(before.others);
  expect(await machine()).toEqual(before.machine);
});
