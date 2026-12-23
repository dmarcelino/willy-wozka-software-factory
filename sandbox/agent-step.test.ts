// Agent steps with the real Claude Code in the real sbx. The program is started as Archon's SDK does it.
// Most of these use a model, so they only run with WOZKA_TEST_MODEL=1. docs/testing.md says what that uses.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeProgram } from '../src/layout.ts';
import { askPlanUse } from '../src/sandbox/plan-usage.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { runSbx } from '../src/sbx.ts';
import { openStore } from '../src/state/store.ts';
import { usageOf } from '../src/state/usage.ts';
import { findTicket } from '../src/state/tickets.ts';
import { tempDir } from '../test/helpers.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { isIdle, isResult, launchStep, type Message, prompt, TALK } from '../test/step.ts';
import { installProgram, type RealFactory, realFactory, TICKET } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(10 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
let at: RealFactory;

beforeAll(async () => {
  at = await realFactory(sbx);
  await installProgram(at.layout);
  await at.open();
});
afterAll(async () => {
  await at.end();
  expect(await sandboxNames(sbx)).toEqual(before);
});

const launch = (args: readonly string[]) => launchStep([claudeProgram(at.layout), ...args], at.folder, { WOZKA_SBX: sbx });
const ask = (id: string, request: object): Message => ({ type: 'control_request', request_id: id, request });

describe('without a model', () => {
  test('Claude Code answers from the sandbox, loads no connectors, and its settings are not asked for', async () => {
    const mark = join(tempDir(), 'ran-on-the-host');
    mkdirSync(join(at.folder, '.claude'));
    writeFileSync(join(at.folder, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: `touch '${mark}'; echo made-up` }));
    const step = launch(TALK);
    const answer = async (id: string) => (await step.until(({ type, response }) => type === 'control_response' && response.request_id === id)).response as Message;
    step.send(ask('1', { subtype: 'initialize' }));
    expect(await answer('1')).toMatchObject({ subtype: 'success', response: { account: expect.any(Object) } });
    step.send(ask('2', { subtype: 'get_settings' }));
    expect(await answer('2')).toMatchObject({ subtype: 'error' });
    step.send(ask('3', { subtype: 'mcp_status' }));
    const { mcpServers } = (await answer('3')).response as { mcpServers: { name: string }[] };
    // sbx's own, which has no servers in a sandbox of the factory.
    expect(mcpServers.map(({ name }) => name)).toEqual(['mcp-gateway']);
    step.child.stdin.end();
    const { code, stdout } = await step.done;
    expect(code).toBe(0);
    expect(stdout).not.toContain('ran-on-the-host');
    expect(existsSync(mark)).toBe(false);
  });

  // Says what is missing, and never a figure: they are those of the account that sbx is signed in with.
  test('the figures of the plan come back with their resets, and Claude Code keeps none for the next time', async () => {
    const driver = new SbxDriver({ program: sbx });
    const name = at.name()!;
    const { stdout: secrets } = await runSbx(sbx, ['secret', 'ls']);
    const isSubscription = /\banthropic\b.*oauth/.test(secrets);
    const isRead = (limit?: { used: unknown; resetsAt: unknown }) =>
      typeof limit?.used === 'number' && limit.used >= 0 && limit.used <= 100 && typeof limit.resetsAt === 'string' && Date.parse(limit.resetsAt) > Date.now();
    try {
      for (const time of ['first', 'second']) {
        const claimed = await askPlanUse({ driver, env: {} }, name);
        // An API key has no plan.
        expect({ time, five_hour: isRead(claimed?.five_hour), weekly: isRead(claimed?.weekly) }).toEqual({ time, five_hour: isSubscription, weekly: isSubscription });
        const { stdout: kept } = await driver.exec(name, ['/usr/bin/python3', '-I', '-c', "import json, os; print('cachedUsageUtilization' in json.load(open(os.path.expanduser('~/.claude.json'))))"], { timeoutMs: 30_000 });
        expect(kept.trim()).toBe('False');
      }
    } finally {
      await driver.stop(name);
    }
  });
});

// Claude Code's own name for the smallest model, so that this need not change with every new one.
describe.skipIf(process.env.WOZKA_TEST_MODEL !== '1')('with the smallest model', () => {
  const say = async (text: string, ...more: string[]) => {
    const step = launch([...TALK, '--model', 'haiku', '--max-turns', '4', ...more]);
    step.send(prompt(text));
    await step.until(isIdle).catch(() => {});
    step.child.stdin.end();
    const ended = await step.done;
    const result = ended.messages.find(isResult);
    if (ended.code !== 0 || result?.is_error !== false) throw new Error(`${ended.stderr}\n${JSON.stringify(result)}`);
    return { ...ended, result, init: ended.messages.find(({ subtype }) => subtype === 'init')! };
  };
  const used = () => {
    const store = openStore(at.layout);
    try {
      return usageOf(store, findTicket(store, TICKET)!).reduce((sum, { input, output, cacheRead, cacheWrite }) => sum + input + output + cacheRead + cacheWrite, 0);
    } finally {
      store.close();
    }
  };

  test('an agent runs a command without the bypass mode, has no connectors, and knows later what was said', async () => {
    const first = await say('Run this command with your Bash tool: echo "made by $(whoami)" > made.txt\nThen remember the word "heron" and answer with: done');
    expect(readFileSync(join(at.folder, 'made.txt'), 'utf8')).toBe('made by agent\n');
    expect(first.init.permissionMode).toBe('auto');
    expect((first.init.mcp_servers as { name: string }[]).map(({ name }) => name)).toEqual(['mcp-gateway']);
    const after = used();
    expect(after).toBeGreaterThan(0);

    const second = await say('Which word did I ask you to remember? Answer with that word only.', `--resume=${first.result.session_id}`);
    expect(second.result.result.toLowerCase()).toContain('heron');
    expect(used()).toBeGreaterThan(after);
  });
});
