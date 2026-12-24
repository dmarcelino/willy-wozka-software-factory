import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import pins from '../../pins.json';
import type { CodexSignIn } from '../agents.ts';
import { shorten } from '../archon.ts';
import { removeSandbox, sbxProblem } from '../check-sandbox.ts';
import { exec, type ExecResult, flow, type Flow, inTerminal } from '../exec.ts';
import { type Attempt, expectBlocked, networkLog } from '../expect-blocked.ts';
import { confirmBlock, readMachineDefaults, type Rule, rulesOf, SANDBOX_DEFAULTS } from '../sandbox-defaults.ts';
import { runSbx, sbxPlace } from '../sbx.ts';
import { assertNoOtherCredential, type Stored } from './credentials.ts';
import { type BoxSpec, type FlowHandlers, NoImage, type RunOptions, type SandboxDriver, type SiteSecret } from './driver.ts';
import { REGISTRY_HOSTS } from './presets.ts';
import { CLAUDE_PROVIDER, CLAUDE_SITES, CODEX_PROVIDERS, EVERYTHING, needsAddress, type Provider, ruleKey, rulesFor, type Site, type SiteRule, type SiteRules } from './sites.ts';
import { INSTALL_HOSTS } from './toolchain.ts';
import { Told } from '../told.ts';

/** The kit with Claude Code, by digest. A setting of sbx can point the name `claude` elsewhere. */
export const CLAUDE_IMAGE = pins.claude.image;

const MAKING_LIMIT_MS = 10 * 60_000;

export interface SbxOptions {
  /** The full path of the developer's sbx. */
  program: string | undefined;
  /** Sites that no credential is for which the developer can store. By default those of the presets and for installing. */
  known?: Iterable<string>;
  /** Only tests look names up elsewhere. */
  resolve?: (host: string) => Promise<string[]>;
  /** Called after each call to sbx that changes a rule. A test can interrupt it there. */
  onRuleChange?: () => void;
}

/** Docker Sandboxes, the only driver there is. */
export class SbxDriver implements SandboxDriver {
  private readonly program: string;

  constructor(private readonly options: SbxOptions) {
    // Checked by `assertReady`, so that a message says what is missing.
    this.program = options.program ?? '/sbx-was-not-found';
  }

  async assertReady(codex?: CodexSignIn): Promise<void> {
    const problem = await sbxProblem(this.options.program);
    if (problem !== undefined) throw new Told(`No sandbox can be used. ${problem}`);
    await this.assertDefaults();
    const stored = await this.stored();
    const has = ({ service }: Provider) => stored.some(({ name, sites }) => name === service && sites === undefined);
    if (!has(CLAUDE_PROVIDER)) {
      throw new Told('Nobody is signed in to Claude in sbx, so no agent can work. Sign in once, in a sandbox of your own: sbx run claude');
    }
    if (codex !== undefined && !has(CODEX_PROVIDERS[codex])) {
      const how = codex === 'chatgpt' ? 'Sign in to your ChatGPT plan once: sbx secret set openai --oauth' : 'Store an API key once: sbx secret set openai';
      throw new Told(`sbx has no sign-in to OpenAI, so Codex cannot work. Your configuration has codex: ${codex}. ${how}`);
    }
  }

  private async assertDefaults(): Promise<void> {
    const { problems } = await readMachineDefaults(this.program);
    if (problems.length === 0) return;
    const list = problems.map(({ reason, commands }) => [reason, ...commands.map(command => `    ${command}`)].join('\n'));
    throw new Told(`Sandboxes for tickets do not start on this machine:\n${list.join('\n')}`);
  }

  async list(): Promise<{ name: string; running: boolean }[]> {
    const { stdout } = await this.call(['ls', '--json']);
    const found: unknown = JSON.parse(stdout);
    if (!Array.isArray(found)) throw new Error('sbx did not list its sandboxes in a known form');
    return (found as Record<string, unknown>[]).map(({ name, status }) => {
      if (typeof name !== 'string' || typeof status !== 'string') throw new Error('sbx did not list its sandboxes in a known form');
      return { name, running: status !== 'stopped' };
    });
  }

  async make({ name, folder, readOnly = [], gitFiles = [] }: BoxSpec, signal?: AbortSignal): Promise<void> {
    const mounts = [folder, ...readOnly.map(path => `${path}:${path}:ro`), ...gitFiles.map(({ path, file }) => `${file}:${join(folder, path, '.git')}:ro`)];
    const options = ['--name', name, ...SANDBOX_DEFAULTS, '--no-input', '--no-progress'];
    const result = await runSbx(this.program, ['create', CLAUDE_IMAGE, ...mounts, ...options], MAKING_LIMIT_MS, signal);
    try {
      if (result.timedOut) throw new Error(signal?.aborted ? 'It was stopped.' : `It took longer than ${MAKING_LIMIT_MS / 60_000} minutes.`);
      if (result.code !== 0) throw new Error(shorten(result.stderr || result.stdout, 1000));
      await confirmBlock(this.program, name);
    } catch (error) {
      const left = await this.remove(name).then(() => '', (error: Error) => ` ${error.message}`);
      const reason = (error as Error).message;
      // sbx has no code for it. It says which kit or image it could not resolve or pull.
      const Kind = result.code !== 0 && !signal?.aborted && (result.timedOut || /\b(kits?|image|manifest|pull)\b/i.test(reason)) ? NoImage : Error;
      throw new Kind(`sbx could not make the sandbox ${name}. ${reason}${left}`);
    }
  }

  async setSites(name: string, sites: readonly Site[], signal?: AbortSignal, provider = CLAUDE_PROVIDER): Promise<void> {
    const known = new Set([...[...CLAUDE_SITES, ...provider.sites].map(({ host }) => host), ...(this.options.known ?? [...REGISTRY_HOSTS, ...INSTALL_HOSTS])]);
    assertNoOtherCredential(sites, await this.stored(name), known, provider);
    const { own, others } = await this.rules(name);
    const { rules: wanted, expected } = await this.wanted(sites, others);
    const keys = new Set(wanted.map(ruleKey));
    const seen = new Set<string>();
    const extra = own.filter(rule => {
      const key = keyOf(rule);
      const keep = keys.has(key) && !seen.has(key);
      seen.add(key);
      return !keep;
    });
    const missing = wanted.filter(rule => !seen.has(ruleKey(rule)));
    if (extra.length === 0 && missing.length === 0) return;

    // Closed for everything while the rules change. Nothing else is stronger than a block.
    const all = ruleKey(EVERYTHING);
    if (!seen.has(all)) await this.add(name, [EVERYTHING]);
    try {
      // The blocks come first, though nothing is open yet.
      for (const rules of grouped(missing)) {
        signal?.throwIfAborted();
        await this.add(name, rules);
      }
      for (const rule of extra.filter(rule => keyOf(rule) !== all)) await this.drop(name, rule.id);
      await this.confirm(name, [...keys, all], others);
      for (const rule of (await this.rules(name)).own.filter(rule => keyOf(rule) === all)) await this.drop(name, rule.id);
      await this.confirm(name, [...keys], others);
      await this.ask(name, expected);
    } catch (error) {
      await this.add(name, [EVERYTHING]).catch(() => {});
      throw error;
    }
  }

  async assertClosed(name: string, sites: readonly Site[], signal?: AbortSignal, provider = CLAUDE_PROVIDER): Promise<void> {
    await this.assertDefaults();
    const listed = new Set(sites.map(({ host }) => host));
    const other = ['example.com', 'example.org', 'example.net'].find(host => !listed.has(host));
    let reached = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response(String(++reached)) });
    const attempts: Attempt[] = [
      { url: `https://${other}/`, logged: `${other}:443` },
      { url: 'https://mcp-proxy.anthropic.com/', logged: 'mcp-proxy.anthropic.com:443' },
      { url: `http://host.docker.internal:${server.port}/`, logged: `localhost:${server.port}` },
      // With a key of somebody else, a program could reach the provider's server there.
      ...provider.sites.filter(({ path }) => path === undefined).map(({ host }) => ({ url: `https://${host}/`, logged: `${host}:443`, pastProxyOnly: true })),
      // Another part of a site that is open for one path, through the proxy too: it is the developer's own account.
      ...provider.sites.filter(({ path }) => path !== undefined).map(({ host }) => ({ url: `https://${host}/backend-api/me`, logged: `${host}:443` })),
      // The provider of the other agent, unless the repo's own list has it.
      ...[CLAUDE_PROVIDER, ...Object.values(CODEX_PROVIDERS)].flatMap(({ sites }) => sites).filter(({ host }) => !listed.has(host)).map(({ host }) => ({ url: `https://${host}/`, logged: `${host}:443` })),
    ];
    const box = {
      exec: (command: readonly string[], timeoutMs: number, signal?: AbortSignal) => this.exec(name, command, { timeoutMs, signal }),
      log: (signal?: AbortSignal) => networkLog(this.program, name, signal),
    };
    try {
      // Nothing may hold the log entries of the start for those of the attempts.
      await this.exec(name, ['true'], { signal });
      const failure = await expectBlocked(box, attempts, signal).then(() => undefined, (error: Error) => error);
      if (reached > 0) throw new Error('A program in a sandbox could reach a server on this machine');
      if (failure !== undefined) throw failure;
    } finally {
      await server.stop(true);
    }
  }

  async exec(name: string, command: readonly string[], options: Parameters<SandboxDriver['exec']>[2] = {}): Promise<ExecResult> {
    const { timeoutMs = 60_000, signal, input } = options;
    const { args, place } = this.execCall(name, command, options, input === undefined ? [] : ['-i']);
    if (input === undefined) return await exec(this.program, args, { ...place, timeoutMs, signal });

    const [out, err]: [Buffer[], Buffer[]] = [[], []];
    const running = flow(this.program, args, { ...place, onOutput: chunk => void out.push(chunk), onError: chunk => void err.push(chunk) });
    let timedOut = false;
    const stop = () => {
      timedOut = true;
      running.signal('SIGKILL');
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    try {
      if (input instanceof ReadableStream) for await (const part of input) await running.write(part);
      else await running.write(input);
      running.end();
      const code = await running.ended;
      return { code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(), timedOut };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
  }

  flow(name: string, command: readonly string[], options: RunOptions & FlowHandlers): Flow {
    const { args, place } = this.execCall(name, command, options, ['-i']);
    const { onOutput, onError } = options;
    return flow(this.program, args, { ...place, onOutput, ...(onError !== undefined && { onError }) });
  }

  terminal(name: string, command: readonly string[], options: RunOptions = {}): Promise<number | null> {
    const { args, place } = this.execCall(name, command, options, ['-i', '-t']);
    return inTerminal(this.program, args, { cwd: place.cwd, env: { TERM: process.env.TERM ?? 'xterm-256color', ...place.env } });
  }

  async stop(name: string): Promise<void> {
    const result = await runSbx(this.program, ['stop', name], 60_000);
    const state = await this.list().then(all => all.find(box => box.name === name), (error: Error) => error);
    if (state === undefined || (!(state instanceof Error) && !state.running)) return;
    const said = state instanceof Error ? state.message : shorten(result.stderr, 500);
    throw new Error(`The sandbox ${name} could not be stopped, so something may still run in it. Remove it with: sbx rm --force ${name}\n${said}`);
  }

  remove(name: string): Promise<void> {
    return removeSandbox(this.program, name);
  }

  async publishPort(name: string, port: number): Promise<number> {
    const { stdout } = await this.call(['port', 'publish', name, String(port), '--json']);
    const [entry, ...more] = JSON.parse(stdout) as Record<string, unknown>[];
    if (entry?.host_ip !== '127.0.0.1' || typeof entry.host_port !== 'number' || more.length > 0) {
      await this.closePorts(name);
      throw new Error(`sbx did not open port ${port} on the loopback address alone, so it was closed again`);
    }
    return entry.host_port;
  }

  async closePorts(name: string): Promise<void> {
    const ports = async () => JSON.parse((await this.call(['port', 'ls', name, '--json'])).stdout) as { sandbox_port: number }[];
    for (const port of new Set((await ports()).map(({ sandbox_port }) => sandbox_port))) await this.call(['port', 'unpublish', name, String(port)]);
    if ((await ports()).length > 0) throw new Error(`sbx still has an open port for the sandbox ${name}. Remove it with: sbx rm --force ${name}`);
  }

  async keepSecret(name: string, { name: variable, host, value }: SiteSecret): Promise<string> {
    // sbx takes a new value only together with the placeholder it has.
    const known = (await this.secrets()).custom_secrets.find(({ scope, env, targets }) => scope === name && env === variable && Array.isArray(targets) && targets.includes(host));
    const placeholder = typeof known?.placeholder === 'string' ? known.placeholder : `wozka-${randomBytes(16).toString('hex')}`;
    const args = ['secret', 'set-custom', '--sandbox', name, '--host', host, '--env', variable, '--placeholder', placeholder, '--value-stdin'];
    // Nothing of what it says is shown: it repeats the start of a value.
    const setting = flow(this.program, args, { ...sbxPlace(), onOutput: () => {} });
    await setting.write(value);
    setting.end();
    if ((await setting.ended) !== 0) throw new Error(`sbx could not keep the secret ${variable} for ${host}`);
    return placeholder;
  }

  /** What sbx lists of its secrets. Never show it: it can hold the start of a value. */
  private async secrets(): Promise<Record<'secrets' | 'custom_secrets', Record<string, unknown>[]>> {
    const { stdout } = await this.call(['secret', 'ls', '--json']);
    try {
      const found = JSON.parse(stdout);
      if (Array.isArray(found.secrets) && Array.isArray(found.custom_secrets)) return found;
    } catch {}
    throw new Error('sbx did not list the stored credentials in a known form');
  }

  /** The credentials that a sandbox could use. `name` is that of the sandbox, whose own secrets do not count. */
  private async stored(name?: string): Promise<Stored[]> {
    const [found, sandboxes] = await Promise.all([this.secrets(), this.list()]);
    const elsewhere = (scope: unknown) => scope !== 'global' && (scope === name || sandboxes.some(box => box.name === scope));
    return [
      ...found.secrets.filter(({ scope }) => !elsewhere(scope)).map(({ name, type }) => ({ name: String(name), ...(type !== 'service' && { sites: [String(name)] }) })),
      ...found.custom_secrets.filter(({ scope }) => !elsewhere(scope)).map(({ env, targets }) => ({ name: String(env), sites: (targets as unknown[]).map(String) })),
    ];
  }

  /** The rules that apply to a sandbox: those of the factory, and those it has to live with. */
  private async rules(name: string): Promise<{ own: Rule[]; others: Rule[] }> {
    const rules = await rulesOf(this.program, name);
    const own = rules.filter(rule => rule.scope === `sandbox:${name}` && rule.editable);
    return { own, others: rules.filter(rule => !own.includes(rule)) };
  }

  private async wanted(sites: readonly Site[], others: readonly Rule[]): Promise<SiteRules> {
    const resolve = this.options.resolve ?? (async host => (await lookup(host, { all: true })).map(({ address }) => address));
    const addresses = new Map<string, string[]>();
    await Promise.all(
      sites.filter(site => needsAddress(site, others)).map(async ({ host }) => addresses.set(host, await resolve(host).catch(() => [])))
    );
    const own = Object.values(networkInterfaces()).flatMap(entries => entries ?? []).map(({ address }) => address.toLowerCase());
    return rulesFor(sites, { others, own: [...new Set(own)], addresses });
  }

  /** Adds rules that differ only in what they are about. */
  private async add(name: string, rules: readonly SiteRule[]): Promise<void> {
    const [{ allows, methods, path }] = rules as [SiteRule];
    const method = methods === undefined ? [] : ['--method', methods.join(','), ...(path === undefined ? [] : ['--path', path])];
    await this.call(['policy', allows ? 'allow' : 'deny', 'network', rules.map(({ resource }) => resource).join(','), '--sandbox', name, ...method]);
    this.options.onRuleChange?.();
  }

  private async drop(name: string, id: string): Promise<void> {
    await this.call(['policy', 'rm', 'network', '--sandbox', name, '--id', id, '--force']);
    this.options.onRuleChange?.();
  }

  /** Throws unless sbx lists exactly these rules of the factory, and the same others as before. */
  private async confirm(name: string, keys: readonly string[], before: readonly Rule[]): Promise<void> {
    const { own, others } = await this.rules(name);
    const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
    if (!same(own.map(keyOf), keys)) {
      const listed = new Set(own.map(keyOf));
      const missing = keys.filter(key => !listed.has(key));
      const extra = [...listed].filter(key => !keys.includes(key));
      throw new Error(`sbx does not list the rules the sandbox ${name} was given. Missing: ${missing.join('; ') || 'none'}. Not from the factory: ${extra.join('; ') || 'none'}`);
    }
    if (!same(others.map(rule => JSON.stringify(rule)), before.map(rule => JSON.stringify(rule)))) {
      throw new Error(`The sbx rules of this machine changed while those of the sandbox ${name} were set. Try again.`);
    }
  }

  /** Asks sbx itself whether patterns of the machine are closed around the listed sites. */
  private async ask(name: string, { open, closed }: SiteRules['expected']): Promise<void> {
    const questions = [...open.map(target => ({ target, wanted: true })), ...closed.map(target => ({ target, wanted: false }))];
    const wrong: string[] = [];
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let next = questions.pop(); next !== undefined; next = questions.pop()) {
          // It exits with 1 for a target that is blocked.
          const { stdout, stderr } = await runSbx(this.program, ['policy', 'check', 'network', '--sandbox', name, '--json', next.target]);
          const answer = (() => {
            try {
              return JSON.parse(stdout) as { allowed?: unknown; deny_kind?: unknown };
            } catch {
              throw new Error(`sbx did not say in a known form whether ${next.target} is open: ${shorten(stderr, 300)}`);
            }
          })();
          // A site for reading is not open for every connection, so sbx answers that it depends on the request.
          const allowed = answer.allowed === true || answer.deny_kind === 'authorization_required';
          if (allowed !== next.wanted) wrong.push(`${next.target} is ${allowed ? 'open' : 'closed'}`);
        }
      })
    );
    if (wrong.length > 0) throw new Error(`The sbx rules of this machine could not be brought back to the list of the sandbox ${name}: ${wrong.join(', ')}`);
  }

  private execCall(name: string, command: readonly string[], { env = {}, folder }: RunOptions, flags: readonly string[]) {
    const variables = Object.keys(env).flatMap(variable => ['-e', variable]);
    const args = ['exec', '--no-progress', ...flags, ...variables, ...(folder === undefined ? [] : ['-w', folder]), name, ...command];
    return { args, place: sbxPlace(env) };
  }

  private async call(args: readonly string[]): Promise<ExecResult> {
    const result = await runSbx(this.program, args);
    if (result.code !== 0) throw new Error(`sbx ${args.slice(0, 2).join(' ')} failed: ${result.timedOut ? 'no answer in time' : shorten(result.stderr, 500)}`);
    return result;
  }
}

/** The key of a rule that sbx lists. A rule that differs from any the factory makes gets one that no rule of the factory has. */
function keyOf(rule: Rule): string {
  const { allows, resources, methods, active, whole, path } = rule;
  const key = resources.map(resource => ruleKey({ allows, resource, ...(methods !== undefined && { methods }), ...(path !== undefined && { path }) })).join(' + ');
  const connections = allows ? ['net:connect:tcp'] : ['net:connect:tcp', 'net:connect:udp'];
  const usual = methods !== undefined ? whole : rule.actions.length === connections.length && connections.every(action => rule.actions.includes(action));
  return active && usual ? key : `${key} (${rule.id})`;
}

/** Rules that one call to sbx can make together, blocks first. */
function grouped(rules: readonly SiteRule[]): SiteRule[][] {
  const groups = new Map<string, SiteRule[]>();
  for (const rule of [...rules].sort((a, b) => Number(a.allows) - Number(b.allows))) {
    const key = `${rule.allows} ${rule.methods?.join(',') ?? ''} ${rule.path ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), rule]);
  }
  return [...groups.values()];
}
