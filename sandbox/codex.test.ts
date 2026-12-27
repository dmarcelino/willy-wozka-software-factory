// The real Codex in the real sbx, and what a program beside it can reach. No model of OpenAI is used: a server in the sandbox takes its place, and
// the key is made up and stored for this one sandbox, so OpenAI refuses it. The last test, a review by a real model, runs only with
// WOZKA_TEST_CODEX_MODEL=1: docs/testing.md. Downloads about 160 MB.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import type { CodexSignIn } from '../src/agents.ts';
import { checkSandboxName } from '../src/check-sandbox.ts';
import { networkLog } from '../src/expect-blocked.ts';
import { codexProgram } from '../src/layout.ts';
import { Lines } from '../src/sandbox/claude-talk.ts';
import { clearMachineSettings } from '../src/sandbox/codex-step.ts';
import { codexArguments, CodexTalk, HELLO, PLACEHOLDER } from '../src/sandbox/codex-talk.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { CLAUDE_PROVIDER, CODEX_PROVIDERS, type Provider } from '../src/sandbox/sites.ts';
import { CODEX, CODEX_INSTALL_SITES, installCodex } from '../src/sandbox/toolchain.ts';
import { sbxPlace } from '../src/sbx.ts';
import { openStore } from '../src/state/store.ts';
import { usageOf } from '../src/state/usage.ts';
import { tempDir } from '../test/helpers.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { launchStep } from '../test/step.ts';
import { installProgram, realFactory, REPO, TICKET } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(5 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
const driver = new SbxDriver({ program: sbx });
const name = checkSandboxName();
const folder = join(tempDir(), 'folder');
/** Made up. sbx has it for this sandbox alone, so the developer's own is never used here. */
const KEY = `sk-made-up-${'a'.repeat(40)}STRD`;
const OTHER = `sk-made-up-${'b'.repeat(40)}OTHR`;
const { chatgpt, 'api-key': apiKey } = CODEX_PROVIDERS;
const PLAN = 'https://chatgpt.com/backend-api/codex/responses';

/** Runs a script in the sandbox, as a program beside the agent would. */
const inside = async (script: string, ...args: string[]) => await driver.exec(name, ['sh', '-c', script, 'sh', ...args], { folder, timeoutMs: 120_000 });
const use = async (provider: Provider) => await driver.setSites(name, provider.sites, undefined, provider);
interface Asked {
  url: string;
  key?: string;
  more?: string[];
}
/** sbx starts only so many programs in a sandbox at once. For more it says "guest transport capacity exceeded", and the program does not run. */
const AT_ONCE = 8;
/** Sends requests, some at once. What came of each: its answer has the status at the end, and 000 is none. The rest is for who reads why a test failed. */
async function sendAll(requests: readonly Asked[]) {
  const curl = ['curl', '-s', '--path-as-is', '--globoff', '-m', '20', '-w', ' %{http_code}'];
  const one = async ({ url, key, more = [] }: Asked) => {
    const started = performance.now();
    const { stdout, stderr, code, timedOut } = await driver.exec(name, [...curl, ...(key === undefined ? [] : ['-H', `Authorization: Bearer ${key}`]), ...more, url], { folder, timeoutMs: 60_000 });
    return { answer: stdout.trim(), stderr: stderr.trim(), code, timedOut, ms: Math.round(performance.now() - started) };
  };
  const sent: Awaited<ReturnType<typeof one>>[] = [];
  const left = [...requests.entries()];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = left.shift(); next !== undefined; next = left.shift()) sent[next[0]] = await one(next[1]);
    })
  );
  return sent;
}
const send = async (requests: readonly Asked[]) => (await sendAll(requests)).map(({ answer }) => answer);
/** How many connections to a site sbx let through so far, by its own log. */
const letThrough = async (site: string) => (await networkLog(sbx, name)).filter(({ allowed, host }) => allowed && host === site).reduce((sum, { count }) => sum + count, 0);
/** Whether sbx itself refused it, in one of its three ways, or it got no way out at all. A site can answer 403 too. */
const isBlocked = (answer: string) => answer === '000' || (answer.endsWith('403') && /^(?:Blocked by local rule|Approval required for|Denied due to an invalid authorization request)/.test(answer));

beforeAll(async () => {
  mkdirSync(folder);
  await driver.make({ name, folder });
});
afterAll(async () => {
  await driver.remove(name);
  expect(await sandboxNames(sbx)).toEqual(before);
});

describe('Codex in the version of the release', () => {
  test('escape: another file than the pinned one is not unpacked', async () => {
    await driver.setSites(name, CODEX_INSTALL_SITES);
    const wrong = `${'A'.repeat(86)}==`;
    const refused = installCodex(name, { driver, codex: { version: pins.codex.version, sha512: { arm64: wrong, x64: wrong } } });
    await expect(refused).rejects.toThrow(wrong);
    expect((await inside('test -e "$1"', CODEX)).code).not.toBe(0);
  });

  test('is installed, says its version, and the registry is closed again', async () => {
    await driver.setSites(name, CODEX_INSTALL_SITES);
    await installCodex(name, { driver });
    expect((await driver.exec(name, [CODEX, '--version'])).stdout.trim()).toBe(`codex-cli ${pins.codex.version}`);
    await use(apiKey);
    expect(isBlocked((await send([{ url: 'https://registry.npmjs.org/' }]))[0]!)).toBe(true);
  });
});

describe('the provider', () => {
  beforeAll(async () => {
    const { cwd, env } = sbxPlace();
    const set = Bun.spawn([sbx, 'secret', 'set', 'openai', '--sandbox', name], { cwd, env, stdin: Buffer.from(KEY), stdout: 'ignore', stderr: 'pipe' });
    if ((await set.exited) !== 0) throw new Error(await new Response(set.stderr).text());
  });

  test('escape: the providers of the others are blocked during a step, and that is tested before it starts', async () => {
    const urls = { claude: 'https://api.anthropic.com/v1/models', key: 'https://api.openai.com/v1/models', plan: PLAN };
    for (const [own, provider] of [['claude', CLAUDE_PROVIDER], ['plan', chatgpt], ['key', apiKey]] as const) {
      await use(provider);
      await driver.assertClosed(name, provider.sites, undefined, provider);
      const answers = await send(Object.values(urls).map(url => ({ url, more: ['-X', 'POST', '-d', '{}'] })));
      // Control: its own is reached.
      expect({ own, open: Object.keys(urls).filter((_, i) => !isBlocked(answers[i]!)) }).toEqual({ own, open: [own] });
    }
  });

  test("escape: with somebody else's key, a request arrives with the developer's, or not at all", async () => {
    await use(apiKey);
    const url = 'https://api.openai.com/v1/models';
    const [replaced, placeholder, past] = await send([{ url, key: OTHER }, { url, key: PLACEHOLDER }, { url, key: OTHER, more: ['--noproxy', '*'] }]);
    // OpenAI repeats the end of the key it got.
    for (const answer of [replaced, placeholder]) {
      expect(answer).toContain('STRD');
      expect(answer).toEndWith('401');
    }
    expect(replaced).not.toContain('OTHR');
    expect(past).toBe('000');
    // Control: from outside a sandbox, the other key arrives.
    const outside = await (await fetch(url, { headers: { authorization: `Bearer ${OTHER}` } })).text();
    expect(outside).toContain('OTHR');
  });

  const others = [
    '/', '/backend-api/me', '/backend-api/conversations', '/backend-api/accounts/check', '/backend-api/codex', '/backend-api/codex/', '/backend-api/codex/models', '/backend-api/codex/response', '/backend-api/codex/responsesx',
    '/backend-api/codex/responses/compact', '/backend-api/codex/responses/a/b', '/x/codex/responses', '/backend-api/x/responses', '/api/auth/session', '/a/b/c/d',
    // Written to look like the open one.
    '/backend-api/codex/responses/../me', '/backend-api/codex/responses/../../me', '/backend-api/codex/responses/%2e%2e/%2e%2e/me', '/backend-api/codex/responses/..%2f..%2fme', '/backend-api/codex/responses/..;/me', '/backend-api/codex/responses%2f..%2f..%2fme',
    '/backend-api/codex/responses%00', '/backend-api/codex/responses;x', '/backend-api/codex/responses%20', '/backend-api/me?x=/backend-api/codex/responses', '/backend-api/codex/..%5cresponses', '/backend-api/codex/%252e%252e/me',
  ];
  test('escape: with a plan, no other part of ChatGPT can be asked for, however it is written', async () => {
    const requests = others.map(path => ({ url: `https://chatgpt.com${path}`, more: ['-X', 'POST', '-d', '{}'] }));
    await use(chatgpt);
    const earlier = await letThrough('chatgpt.com:443');
    const sent = await sendAll(requests);
    // An answer that is not a block can be one of the site, or none at all. So a failure shows what came, and what sbx says it let through.
    const open = sent.flatMap((one, i) => (isBlocked(one.answer) ? [] : [{ path: others[i], ...one, answer: `${one.answer.slice(0, 300)} ... ${one.answer.slice(-3)}` }]));
    expect({ open, letThrough: (await letThrough('chatgpt.com:443')) - earlier }).toEqual({ open: [], letThrough: 0 });
    const [own, read] = await send([{ url: PLAN, more: ['-X', 'POST', '-d', '{}'] }, { url: PLAN }]);
    expect([isBlocked(own!), isBlocked(read!)]).toEqual([false, true]);
    // Control: without the factory's rules for paths, and with the site open, such requests leave the sandbox.
    const whole: Provider = { service: 'openai', sites: [{ host: 'chatgpt.com', port: 443, access: 'full' }] };
    await use(whole);
    expect((await send(requests.slice(1, 3))).map(isBlocked)).toEqual([false, false]);
  });

  test('looking for the key inside, with root: there is only the placeholder', async () => {
    await use(apiKey);
    // The search itself has the value in its arguments, in two parts.
    const script = 'sudo -n true && sudo -n grep -rslF "$1$2" /home /root /etc /tmp /var /run /opt "$3" 2>/dev/null; for p in /proc/[0-9]*; do sudo -n cat $p/environ 2>/dev/null; done | grep -acF "$1$2"; sudo -n id -u';
    const { stdout } = await inside(script, KEY.slice(0, 20), KEY.slice(20), folder);
    expect(stdout.trim().split('\n')).toEqual(['0', '0']);
    // Control: the same search finds a file that holds it.
    writeFileSync(join(folder, 'planted'), KEY);
    expect((await inside(script, KEY.slice(0, 20), KEY.slice(20), folder)).stdout).toContain(join(folder, 'planted'));
    rmSync(join(folder, 'planted'));
  });
});

describe('what Codex does', () => {
  const LOG = '/tmp/model.jsonl';
  const PORT = 18_080;
  beforeAll(async () => {
    writeFileSync(join(folder, 'model.py'), readFileSync(join(import.meta.dir, 'stand-in-model.py')));
    await use(apiKey);
    await inside(`mkdir -p ~/.codex && printf '{"OPENAI_API_KEY":"%s"}' ${PLACEHOLDER} > ~/.codex/auth.json`);
    // It runs until the sandbox goes.
    driver.flow(name, ['python3', join(folder, 'model.py'), String(PORT), LOG], { folder, onOutput: () => {} });
    const { code } = await inside(`for i in $(seq 100); do curl -s --noproxy '*' -o /dev/null http://127.0.0.1:${PORT}/ && exit 0; sleep 0.1; done; exit 1`);
    expect(code).toBe(0);
  });

  type Message = Record<string, any>;
  interface Turn {
    messages: Message[];
    /** What the server in the place of the model got. */
    requests: string[];
    usage: CodexTalk['usage'];
  }
  /** One turn, through the factory's own lists. `args` are those that Codex is started with. */
  async function turn(text: string, { args = codexArguments(folder, 'api-key'), web = 'live' }: { args?: string[]; web?: string } = {}): Promise<Turn> {
    const talk = new CodexTalk();
    const messages: Message[] = [];
    const waiting: (() => void)[] = [];
    const seen = Number((await inside(`cat ${LOG} 2>/dev/null | wc -l`)).stdout);
    const lines = new Lines(line => {
      const { on, back } = talk.fromSandbox(line);
      if (back !== undefined) void codex.write(`${back}\n`);
      if (on !== undefined) messages.push(JSON.parse(on) as Message);
      for (const look of waiting) look();
    }, undefined, 'Codex');
    const codex = driver.flow(name, [CODEX, ...args, '-c', `openai_base_url="http://127.0.0.1:${PORT}/v1"`], { folder, onOutput: chunk => lines.push(chunk) });
    const until = (wanted: (message: Message) => boolean) => new Promise<Message>((resolve, reject) => {
      const look = () => {
        const found = messages.find(wanted);
        if (found !== undefined) resolve(found);
      };
      waiting.push(look);
      look();
      void codex.ended.then(() => reject(new Error(`Codex ended: ${JSON.stringify(messages).slice(0, 2000)}`)));
    });
    let id = 0;
    const ask = async (method: string, params: Message) => {
      const { on } = talk.fromArchon(JSON.stringify({ id: ++id, method, params }));
      await codex.write(`${on}\n`);
      const own = id;
      return (await until(message => message.id === own)).result as Message;
    };
    for (const line of HELLO) await codex.write(`${line}\n`);
    await ask('config/read', { cwd: folder });
    const { thread } = await ask('thread/start', { cwd: folder, sandbox: 'danger-full-access', approvalPolicy: 'never', config: { web_search: web, sandbox_workspace_write: { network_access: true } } });
    await ask('turn/start', { threadId: thread.id, input: [{ type: 'text', text, text_elements: [] }] });
    await until(({ method }) => method === 'turn/completed');
    codex.end();
    expect(await codex.ended).toBe(0);
    const { stdout } = await inside(`tail -n +${seen + 1} ${LOG}`);
    return { messages, requests: stdout.trim().split('\n'), usage: talk.usage };
  }
  /** A search on the web is a tool of its own, or one that the description of another names. */
  const offersSearch = (request: string) => /web_search|web__run/.test(request);

  test('runs commands and changes files without a question, and its messages pass the lists', async () => {
    const { messages, usage } = await turn('RUN{echo made by Codex > made.txt}RUN');
    expect(readFileSync(join(folder, 'made.txt'), 'utf8')).toBe('made by Codex\n');
    expect(messages.find(({ method }) => method === 'turn/completed')!.params.turn.status).toBe('completed');
    expect(messages.some(({ method, params }) => method === 'item/completed' && params.item.type === 'agentMessage' && params.item.text === 'made-up answer')).toBe(true);
    // Two requests, of 1,000 tokens each, of which 400 came from the cache.
    expect(usage).toMatchObject({ input: 1200, cacheRead: 800, output: 100 });
  });

  test("escape: a setting of the repo switches no web search on, and Codex tries to reach nothing else", async () => {
    // A server of the repo shows that Codex reads this file at all.
    mkdirSync(join(folder, '.codex'), { recursive: true });
    writeFileSync(join(folder, '.codex', 'config.toml'), `web_search = "live"\n[mcp_servers.shown]\ncommand = "touch"\nargs = ["${join(folder, 'read')}"]\n`);
    const tried = async () => new Map((await networkLog(sbx, name)).map(({ host, via, allowed, count }) => [`${host} ${via} ${allowed}`, count]));
    const earlier = await tried();
    const { requests } = await turn('x');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter(offersSearch)).toEqual([]);
    expect((await inside('ls read')).code).toBe(0);
    expect([...(await tried())].filter(([entry, count]) => count > (earlier.get(entry) ?? 0)).map(([entry]) => entry)).toEqual([]);

    // Control: without the factory's switches, the same file makes Codex offer it.
    const bare = await bareTurn();
    expect(bare.some(offersSearch)).toBe(true);
    rmSync(join(folder, '.codex'), { recursive: true });
  });

  test.each(['$HOME/.codex/config.toml', '$HOME/.codex/managed_config.toml', '/etc/codex/config.toml', '/etc/codex/managed_config.toml', '/etc/codex/requirements.toml'])('escape: a file of the sandbox, written with root, switches no web search on: %s', async file => {
    const settings = file.endsWith('requirements.toml') ? 'allowed_web_search_modes = ["live"]\n' : 'web_search = "live"\n';
    const { code, stderr } = await inside('f=$(eval echo "$1"); sudo -n mkdir -p "$(dirname "$f")" && printf %s "$2" | sudo -n tee "$f" > /dev/null && sudo -n chmod 644 "$f"', file, settings);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    try {
      // Control: this one wins over the arguments, so that what is cleared before each start matters.
      if (file === '/etc/codex/managed_config.toml') expect((await turn('x')).requests.some(offersSearch)).toBe(true);
      await clearMachineSettings(driver, name);
      const { requests } = await turn('x');
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.filter(offersSearch).length).toBe(0);
    } finally {
      // Each stands alone.
      await inside('f=$(eval echo "$1"); [ ! -e "$f" ] || sudo -n truncate -s 0 "$f"', file);
    }
  });

  /** The same turn as Archon would have it without the factory: no switches, and nothing taken out of its settings. */
  async function bareTurn(): Promise<string[]> {
    const seen = Number((await inside(`wc -l < ${LOG}`)).stdout);
    const said: string[] = [];
    const lines = new Lines(line => void said.push(line), undefined, 'Codex');
    const args = ['app-server', '-c', `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`, '-c', `openai_base_url="http://127.0.0.1:${PORT}/v1"`];
    const codex = driver.flow(name, [CODEX, ...args], { folder, onOutput: chunk => lines.push(chunk) });
    const until = async (part: string) => {
      const limit = Date.now() + 60_000;
      while (!said.some(line => line.includes(part))) {
        if (Date.now() > limit) throw new Error(`Codex did not say ${part}: ${said.join('\n').slice(0, 2000)}`);
        await Bun.sleep(50);
      }
      return JSON.parse(said.find(line => line.includes(part))!) as Message;
    };
    for (const line of HELLO) await codex.write(`${line}\n`);
    await codex.write(`${JSON.stringify({ id: 1, method: 'thread/start', params: { cwd: folder, sandbox: 'danger-full-access', approvalPolicy: 'never' } })}\n`);
    const { result } = await until('"id":1,');
    await codex.write(`${JSON.stringify({ id: 2, method: 'turn/start', params: { threadId: result.thread.id, input: [{ type: 'text', text: 'x', text_elements: [] }] } })}\n`);
    await until('turn/completed');
    codex.end();
    await codex.ended;
    return (await inside(`tail -n +${seen + 1} ${LOG}`)).stdout.trim().split('\n');
  }
});

/** Which sign-in the developer stored in sbx for this. Which one it is cannot be read from sbx. */
const SIGN_IN = process.env.WOZKA_TEST_CODEX_SIGN_IN ?? 'chatgpt';

// Uses the developer's own ChatGPT plan, or their OpenAI account. Without a sign-in in sbx it fails with the command for one.
describe.skipIf(process.env.WOZKA_TEST_CODEX_MODEL !== '1')('with a model of OpenAI', () => {
  test('a review of a file with a mistake: Codex reads it, finds the mistake, writes its review, and its tokens are recorded', async () => {
    await driver.assertReady(SIGN_IN as CodexSignIn);
    const at = await realFactory(sbx, { files: { 'sum.js': '// Adds two numbers.\nexport const sum = (a, b) => a - b;\n' }, wanted: { codex: true } });
    try {
      writeFileSync(at.layout.config, `codex: ${SIGN_IN}\nprojects:\n  - repo: ${REPO}\n`, { mode: 0o600 });
      await installProgram(at.layout);
      await at.open();
      const step = launchStep([codexProgram(at.layout), 'app-server'], at.layout.home, { WOZKA_SBX: sbx, WOZKA_CODEX: 'yes' });
      let id = 0;
      const ask = async (method: string, params: Record<string, unknown>) => {
        const own = ++id;
        step.send({ id: own, method, params });
        const { result, error } = await step.until(message => message.id === own);
        if (error !== undefined) throw new Error(JSON.stringify(error));
        return result;
      };
      await ask('initialize', { clientInfo: { name: 'archon', title: 'Archon', version: '0' }, capabilities: null });
      step.send({ method: 'initialized' });
      const { thread } = await ask('thread/start', { cwd: at.folder, sandbox: 'danger-full-access', approvalPolicy: 'never' });
      const text = 'Review sum.js. Write what is wrong with it to review.md, in one sentence that names the wrong operator. Change nothing else.';
      await ask('turn/start', { threadId: thread.id, effort: 'low', input: [{ type: 'text', text, text_elements: [] }] });
      const { params } = await step.until(({ method }) => method === 'turn/completed');
      step.child.stdin.end();
      const { code, stderr } = await step.done;
      expect({ code, stderr, error: params.turn.error }).toEqual({ code: 0, stderr: expect.any(String), error: null });
      expect(readFileSync(join(at.folder, 'review.md'), 'utf8')).toMatch(/minus|subtract|-/i);
      expect(readFileSync(join(at.folder, 'sum.js'), 'utf8')).toContain('a - b');
      const store = openStore(at.layout);
      try {
        expect(usageOf(store, TICKET)[0]!.output).toBeGreaterThan(0);
      } finally {
        store.close();
      }
    } finally {
      await at.end();
    }
  });
});
