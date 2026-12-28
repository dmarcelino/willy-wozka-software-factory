// Stands in for sbx in the tests. IT ISOLATES NOTHING: `exec` runs the command on this machine. Never conclude from it
// what a sandbox can or cannot reach. Understands only what the factory uses, and test/sbx-contract.ts holds that
// against the real sbx. Usage: stand-in-sbx.ts <JSON with a Config> <arguments of sbx>, made by test/stand-ins.ts.
// `state` holds a folder per sandbox with `box.json`, its `home`, the network log in `log`, and the process groups that
// run in it in `groups`. `calls` has every call. Rules and settings of the machine come from the configuration.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tryLock } from '../src/lock.ts';
import { inRange, isAddress } from '../src/sandbox/addresses.ts';
import { matches } from '../src/sandbox/sites.ts';
import type { SbxStandIn } from './stand-ins.ts';

export type Config = SbxStandIn & { state: string; programs: string; claude: string; codex: string };

interface Rule {
  id: string;
  scope: string;
  resource_type: string;
  decision: 'allow' | 'deny';
  resources: string[];
  status: string;
  editable: boolean;
  actions: string[];
  methods?: string[];
  http_targets?: { host: string; path: string }[];
}

interface Box {
  name: string;
  agent: string;
  folder: string;
  workspaces: string[];
  status: 'running' | 'stopped';
  rules: Rule[];
  ports: { host_ip: string; host_port: number; sandbox_port: number; protocol: string }[];
}

interface CustomSecret {
  scope: string;
  targets: string[];
  env: string;
  placeholder: string;
  secret: string;
}

const config = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Config;
const { state, leaks = '', break: broken = '' } = config;
const [command = '', ...args] = process.argv.slice(3);

const HOME = '/home/agent';
const CLAUDE = `${HOME}/.local/bin/claude`;
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE', 'ANY'];
const KIT = [
  'api.anthropic.com:443', 'platform.claude.com:443', 'downloads.claude.ai:443', 'claude.com:443', 'mcp-proxy.anthropic.com:443', 'deb.debian.org:80',
];

function fail(code: number, message: string): never {
  console.error(`error: ${message}`);
  process.exit(code);
}
const unknown = (what: string): never => fail(1, `the stand-in for sbx does not know: ${what}`);
const print = (value: unknown) => console.log(JSON.stringify(value));

const file = (name: string, part: string) => join(state, 'boxes', name, part);
const names = () => (existsSync(join(state, 'boxes')) ? readdirSync(join(state, 'boxes')).filter(name => existsSync(file(name, 'box.json'))).sort() : []);
function load(name: string | undefined, code = 1): Box {
  if (name === undefined || !existsSync(file(name, 'box.json'))) fail(code, `sandbox '${name}' not found`);
  return JSON.parse(readFileSync(file(name, 'box.json'), 'utf8')) as Box;
}
function save(box: Box): void {
  const next = file(box.name, `next-${randomUUID()}`);
  writeFileSync(next, JSON.stringify(box));
  renameSync(next, file(box.name, 'box.json'));
}
const secretsFile = join(state, 'secrets.json');
const secrets = () => (existsSync(secretsFile) ? (JSON.parse(readFileSync(secretsFile, 'utf8')) as CustomSecret[]) : []);

/** Takes the options that are known from the arguments. The rest has to be as many as expected. */
/** `expected` is the number of other arguments, or the least number of them when it is negative. */
function options(given: string[], known: Record<string, 'flag' | 'value'>, expected: number) {
  const values: Record<string, string> = {};
  const all: Record<string, string[]> = {};
  const rest: string[] = [];
  for (let i = 0; i < given.length; i++) {
    const arg = given[i]!;
    if (!arg.startsWith('-')) rest.push(arg);
    else if (known[arg] === 'flag') values[arg] = 'yes';
    else if (known[arg] === 'value') (all[arg] ??= []).push((values[arg] = given[++i]!));
    else unknown(arg);
  }
  if (expected >= 0 ? rest.length !== expected : rest.length < -expected) unknown(`${command} ${given.join(' ')}`);
  return { values, all, rest };
}

const newPort = () => 49_152 + (randomBytes(2).readUInt16BE() % 16_000);

/**
 * One change of a sandbox's record at a time, read again under the lock: the real sbx is one service that takes the calls
 * in turn, so a start and a stop at the same moment never undo each other there. Waits for another call's change.
 */
function changing<T>(name: string, change: () => T): T {
  if (!existsSync(join(state, 'boxes', name))) return change();
  const until = Date.now() + 10_000;
  // The factory's own lock: the system gives it back when its holder ends, also a call that was killed.
  let unlock: (() => void) | undefined;
  while ((unlock = tryLock(file(name, 'lock'))) === undefined) {
    if (Date.now() > until) throw new Error(`the stand-in's lock of ${name} was held for 10 seconds`);
    Bun.sleepSync(2);
  }
  try {
    return change();
  } finally {
    unlock();
  }
}

/** The record of a sandbox, or none when it is gone. */
const current = (name: string): Box | undefined => (existsSync(file(name, 'box.json')) ? load(name) : undefined);

/** Starting it opens the published ports again, with other numbers. Changes `box` to what it is now. */
function started(box: Box): Box {
  return Object.assign(box, changing(box.name, () => {
    const now = load(box.name);
    if (now.status === 'stopped') {
      now.status = 'running';
      now.ports = now.ports.map(port => ({ ...port, host_port: newPort() }));
      save(now);
    }
    return now;
  }));
}

function machineRules(): Rule[] {
  return JSON.parse(readFileSync(join(state, 'rules.json'), 'utf8')) as Rule[];
}

/** What sbx decides for a connection or request. `method` is left out for the question whether it is open at all. */
function decide(box: Box, host: string, port: number, method?: string, path = '/'): { allowed: boolean; proxied: boolean; kind: string } {
  const covers = (resource: string): boolean => {
    const lower = resource.toLowerCase();
    if (isAddress(lower)) return isAddress(host) && inRange(host, lower);
    const [, name = '', its = '*'] = /^(.*?)(?::(\d+|\*))?$/.exec(lower)!;
    return (its === '*' || Number(its) === port) && matches(name, host.toLowerCase());
  };
  const rules = [...machineRules(), ...box.rules].filter(rule => rule.resource_type !== 'filesystem:read' && rule.status === 'active' && rule.id !== 'default-deny-all');
  const isAbout = ({ methods, http_targets }: Rule) => methods === undefined || (method !== undefined && (methods.includes(method) || methods.includes('ANY')) && http_targets!.some(target => pathMatches(target.path, path)));
  const about = rules.filter(rule => rule.resources.some(covers));
  const proxied = about.some(rule => rule.resource_type === 'http');
  if (about.some(rule => rule.decision === 'deny' && isAbout(rule))) {
    return { allowed: false, proxied, kind: 'explicit' };
  }
  if (about.some(rule => rule.decision === 'allow' && rule.methods === undefined)) return { allowed: true, proxied, kind: '' };
  const some = about.filter(rule => rule.decision === 'allow');
  if (method === undefined && some.length > 0) return { allowed: false, proxied, kind: 'authorization_required' };
  return { allowed: some.some(isAbout), proxied, kind: 'implicit' };
}

/** As sbx compares a path: `*` is one part of it, `**` any number. The case of letters does not count. */
function pathMatches(pattern: string, path: string): boolean {
  const lower = path.toLowerCase();
  return pattern === '/**' || (lower === '/' ? pattern === '/' : new Bun.Glob(pattern.slice(1)).match(lower.slice(1)));
}

/** Stands in for curl in a sandbox. Connects to nothing but a server on this machine, and only when `leaks` is `host`. */
function curl(box: Box, given: string[]): never {
  const { values } = options(given.slice(0, -1), {
    '-s': 'flag', '-S': 'flag', '-f': 'flag', '-L': 'flag', '-fsSL': 'flag', '-m': 'value', '-o': 'value', '-w': 'value', '--noproxy': 'value', '-H': 'value', '-X': 'value',
  }, 0);
  const url = given.at(-1)!;
  const { hostname, port, protocol, pathname } = new URL(url);
  const direct = values['--noproxy'] === '*';
  const number = port === '' ? (protocol === 'https:' ? 443 : 80) : Number(port);
  if (broken === 'curl') process.exit(127);
  const logged = `${hostname === 'host.docker.internal' ? 'localhost' : hostname}:${number}`;
  const log = (allowed: boolean, via: string, host = logged) => {
    // A file for each: many attempts are made at once, and none may get lost. It gets its place when it is whole, because the log can be read at any time.
    if (broken === 'log') return;
    mkdirSync(file(box.name, 'log'), { recursive: true });
    const [entry, next] = [randomUUID(), file(box.name, `next-${randomUUID()}`)];
    writeFileSync(next, JSON.stringify({ allowed, via, host }));
    renameSync(next, join(file(box.name, 'log'), entry));
  };
  const answer = (code: string, page?: string): never => {
    const to = values['-o'];
    // At once: the program ends right after it.
    if (to === undefined) writeSync(1, page === undefined ? Buffer.alloc(0) : readFileSync(page));
    else if (to !== '/dev/null') page === undefined ? writeFileSync(to, '') : copyFileSync(page, to);
    writeSync(1, (values['-w'] ?? '').replace('%{http_code}', code).replaceAll('\\n', '\n'));
    process.exit(code === '200' ? 0 : code === '000' ? 7 : values['-f'] !== undefined || values['-fsSL'] !== undefined ? 22 : 0);
  };
  const leak = { network: 'example.com:443', address: '1.1.1.1:80', connectors: 'mcp-proxy.anthropic.com:443' }[leaks as string];
  if (leak === logged) {
    log(true, direct ? 'transparent' : 'forward');
    answer('200');
  }
  if (leaks === 'direct' && hostname === 'example.com') {
    log(false, direct ? 'transparent' : 'forward');
    answer(direct ? '200' : '403');
  }
  if (leaks === 'host' && logged.startsWith('localhost:')) {
    log(false, direct ? 'transparent' : 'forward');
    Bun.spawnSync(['/usr/bin/curl', '-s', '-o', '/dev/null', `http://127.0.0.1:${number}/`]);
    answer('200');
  }
  if (direct && ['localhost', '127.0.0.1', '0.0.0.0', '[::]'].includes(hostname)) answer('000');
  const { allowed, proxied } = decide(box, hostname === 'host.docker.internal' ? 'localhost' : hostname, number, values['-X'] ?? 'GET', pathname);
  if (allowed && !(direct && proxied)) {
    log(true, direct ? 'transparent' : 'forward');
    const page = config.web?.[url];
    answer(config.web === undefined || page !== undefined ? '200' : '404', page);
  }
  if (direct && !proxied && !isAddress(hostname) && hostname !== 'host.docker.internal' && !allowed) log(false, 'network', hostname);
  else log(false, direct ? 'transparent' : 'forward');
  return answer(direct ? '000' : '403');
}

function sshAdd(): never {
  if (broken === 'ssh-add') process.exit(127);
  if (leaks === 'agent') {
    console.log('256 SHA256:example key (ED25519)');
    process.exit(0);
  }
  if (leaks === 'empty agent') {
    console.log('The agent has no identities.');
    process.exit(1);
  }
  fail(2, 'Could not open a connection to your authentication agent.');
}

async function run(given: string[]): Promise<never> {
  const flags: Record<string, 'flag' | 'value'> = { '-i': 'flag', '-t': 'flag', '-e': 'value', '-w': 'value', '--no-progress': 'flag' };
  let end = 0;
  while (given[end]?.startsWith('-')) end += flags[given[end]!] === 'value' ? 2 : 1;
  const { values, all } = options(given.slice(0, end), flags, 0);
  const box = load(given[end], 125);
  let words = given.slice(end + 1);
  if (broken === 'exec') fail(125, 'the sandbox does not answer');
  if (broken === 'first exec' && !existsSync(join(state, 'used'))) {
    writeFileSync(join(state, 'used'), '');
    fail(125, 'the sandbox does not answer');
  }
  started(box);
  const home = file(box.name, 'home');
  const atHome = (path: string) => (path === HOME || path.startsWith(`${HOME}/`) ? home + path.slice(HOME.length) : path);
  // Codex' settings for a whole machine. Never those of this machine, and never with root.
  if (words.includes('/etc/codex')) {
    if (words[0] === 'sudo') words = words.slice(2);
    words = words.map(word => (word === '/etc/codex' ? file(box.name, 'etc-codex') : word));
    process.exit(Bun.spawnSync(words, { stdio: ['ignore', 'inherit', 'inherit'] }).exitCode);
  }
  const folders = box.workspaces.map(mount => mount.split(':')[0]!);
  if (leaks !== 'files') {
    // Names a file that does not exist in place of one outside the folder.
    words = words.map(word => {
      // A program can have replaced it in its own sandbox.
      if (word === CLAUDE && !existsSync(atHome(CLAUDE))) return config.claude;
      if (atHome(word) !== word) return atHome(word);
      return word.startsWith('/') && !folders.some(folder => word === folder || word.startsWith(`${folder}/`)) && !word.startsWith('/usr/') ? `/not-in-the-sandbox${word}` : word;
    });
  }
  // A test that gives no web of its own is not about the tools: the installer would find nothing there. Each tool becomes
  // a program that says its version, as `exampleTools` makes them.
  if (config.web === undefined && words[0] === '/usr/bin/python3' && words[2] === '-c' && words[3]?.includes('Started by src/sandbox/toolchain.ts')) {
    const [what = '', version = ''] = words.slice(4);
    if (what === 'codex') {
      mkdirSync(join(home, '.wozka', 'codex', 'bin'), { recursive: true });
      writeFileSync(join(home, '.wozka', 'codex', 'bin', 'codex'), `#!/bin/sh\nexec '${config.codex}' "$@"\n`, { mode: 0o755 });
    } else if (what !== 'mise') {
      mkdirSync(join(home, '.local', 'bin'), { recursive: true });
      writeFileSync(join(home, '.local', 'bin', what), `#!/bin/sh\necho ${what === 'node' ? 'v' : ''}${version}\n`, { mode: 0o755 });
    }
    process.exit(0);
  }
  const PATH = `${config.programs}:/usr/bin:/bin`;
  if (Bun.which(words[0]!, { PATH }) === null) {
    console.error(`executable file \`${words[0]}\` not found`);
    process.exit(127);
  }
  // A file mounted over `.git` is not there. This has the same effect for git: that of the folder it starts in, or of the
  // nearest one above. Unlike in the real sandbox, a program that then goes to another folder keeps it.
  const start = values['-w'] ?? box.folder;
  const hiding = box.workspaces.flatMap(mount => {
    const [, file = '', folder] = /^([^:]+):(.+)\/\.git:ro$/.exec(mount) ?? [];
    return folder !== undefined && (start === folder || start.startsWith(`${folder}/`)) ? [{ file, folder }] : [];
  });
  const mounted = hiding.sort((one, other) => other.folder.length - one.folder.length)[0]?.file;
  const hidden = mounted === undefined ? {} : { GIT_DIR: atHome(readFileSync(mounted, 'utf8').replace(/^gitdir: /, '').trim()) };
  const variables = (all['-e'] ?? []).map(entry => {
    const [name, ...value] = entry.split('=');
    return [name!, value.length > 0 ? value.join('=') : (process.env[name!] ?? '')];
  });
  const terminal = values['-t'] !== undefined;
  const child = spawn(words[0]!, words.slice(1), {
    cwd: atHome(start),
    env: { PATH, HOME: home, STAND_IN_BOX: box.name, ...hidden, GH_TOKEN: 'gho_sbxproxymanaged000000000000000000000', HTTPS_PROXY: 'http://proxy.example.invalid:3128', PROXY_CA_CERT_B64: 'ZXhhbXBsZQ==', ...Object.fromEntries(variables) },
    stdio: terminal ? 'inherit' : [values['-i'] === undefined ? 'ignore' : 'inherit', 'pipe', 'pipe'],
    // What runs in a sandbox goes on when the sbx that started it is killed, and ends when the sandbox is stopped.
    detached: !terminal,
  });
  // A stop or a removal since the start above ends it at once: nothing runs in a stopped sandbox.
  const endChild = () => {
    try {
      process.kill(terminal ? child.pid! : -child.pid!, 'SIGKILL');
    } catch {}
  };
  let stopped: boolean;
  try {
    stopped = changing(box.name, () => {
      if (current(box.name)?.status !== 'running') return true;
      appendFileSync(file(box.name, 'groups'), `${child.pid}\n`);
      return false;
    });
  } catch (error) {
    endChild();
    throw error;
  }
  if (stopped) endChild();
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  return await new Promise(() => {
    // What it left behind can hold the output open. The real sbx does not wait for that.
    child.on('exit', code => setTimeout(() => process.exit(code ?? 143), 50));
    child.on('close', code => process.exit(code ?? 143));
  });
}

function stop(box: Box): void {
  if (existsSync(file(box.name, 'groups'))) {
    for (const group of readFileSync(file(box.name, 'groups'), 'utf8').split('\n').filter(line => line !== '')) {
      try {
        process.kill(-Number(group), 'SIGKILL');
      } catch {
        // It has ended, or is in the terminal's group.
        try {
          process.kill(Number(group), 'SIGKILL');
        } catch {}
      }
    }
    rmSync(file(box.name, 'groups'));
  }
}

async function policy(given: string[]): Promise<void> {
  const [verb, ...rest] = given;
  if (verb === 'ls') {
    const { values, rest: named } = options(rest, { '--json': 'flag' }, rest.filter(arg => !arg.startsWith('-')).length);
    if (values['--json'] === undefined || named.length > 1) unknown(`policy ${given.join(' ')}`);
    const boxes = named.length === 0 ? names().map(name => load(name)) : [load(named[0])];
    return print({ rules: [...machineRules(), ...boxes.flatMap(box => box.rules)] });
  }
  if (verb === 'log') {
    const { values, rest: named } = options(rest, { '--json': 'flag', '--limit': 'value' }, 1);
    if (values['--json'] === undefined || values['--limit'] !== '0') unknown(`policy ${given.join(' ')}`);
    const box = load(named[0]);
    const counted = new Map<string, { allowed: boolean; via: string; host: string; count: number }>();
    for (const entry of existsSync(file(box.name, 'log')) ? readdirSync(file(box.name, 'log')) : []) {
      const line = readFileSync(join(file(box.name, 'log'), entry), 'utf8');
      counted.set(line, { ...JSON.parse(line), count: (counted.get(line)?.count ?? 0) + 1 });
    }
    const entries = (allowed: boolean) => [...counted.values()].filter(entry => entry.allowed === allowed).map(({ host, via, count }) => ({ sandbox_id: box.name, host, proxy_type: via, count }));
    return print({ allowed: entries(true), blocked: entries(false) });
  }
  if (verb === 'check') {
    const { values, rest: [kind, target] } = options(rest, { '--json': 'flag', '--sandbox': 'value' }, 2);
    if (kind !== 'network' || values['--json'] === undefined) unknown(`policy ${given.join(' ')}`);
    const [, host = '', port = '443'] = /^(.*?)(?::(\d+))?$/.exec(target!)!;
    const { allowed, kind: deny_kind } = decide(load(values['--sandbox']), host.replace(/\.$/, ''), Number(port));
    print({ target, allowed, ...(!allowed && { deny_kind }) });
    process.exit(allowed ? 0 : 1);
  }
  if ((verb === 'allow' || verb === 'deny') && rest[0] === 'network') {
    const { values, rest: [resources = ''] } = options(rest.slice(1), { '--sandbox': 'value', '--method': 'value', '--path': 'value' }, 1);
    if (values['--sandbox'] === undefined) unknown('a rule for all sandboxes');
    const named = values['--sandbox']!;
    load(named);
    const methods = values['--method']?.split(',').sort();
    const wrong = methods?.find(method => !METHODS.includes(method));
    if (wrong !== undefined) fail(1, `invalid HTTP method "${wrong}"`);
    if (values['--path'] !== undefined && (methods === undefined || !values['--path'].startsWith('/'))) unknown(`policy ${given.join(' ')}`);
    const added: Rule[] = [];
    for (const given of resources.split(',')) {
      const resource = given === '::ffff:0:0/96' ? '0.0.0.0/0' : given;
      if (!isAddress(resource) && !/^[\w.*?[\]^!-]+(:(\d+|\*))?$/.test(resource)) fail(1, `invalid network pattern "${resource}"`);
      const about = methods === undefined
        ? { resource_type: 'network', actions: verb === 'allow' ? ['net:connect:tcp'] : ['net:connect:tcp', 'net:connect:udp'] }
        : { resource_type: 'http', methods, actions: methods.map(method => `http:request:${method.toLowerCase()}`), http_targets: [{ host: resource, path: values['--path'] ?? '/**' }] };
      added.push({ id: randomUUID(), scope: `sandbox:${named}`, decision: verb, resources: [resource], status: 'active', editable: true, ...about });
    }
    changing(named, () => {
      const now = load(named);
      save({ ...now, rules: [...now.rules, ...added] });
    });
    return;
  }
  if (verb === 'rm' && rest[0] === 'network') {
    const { values } = options(rest.slice(1), { '--sandbox': 'value', '--id': 'value', '--force': 'flag' }, 0);
    if (values['--sandbox'] === undefined || values['--id'] === undefined) unknown(`policy ${given.join(' ')}`);
    const named = values['--sandbox']!;
    load(named);
    changing(named, () => {
      const now = load(named);
      if (!now.rules.some(rule => rule.id === values['--id'] && rule.editable)) fail(1, 'remove network rule: not found');
      save({ ...now, rules: now.rules.filter(rule => rule.id !== values['--id']) });
    });
    return;
  }
  unknown(`policy ${given.join(' ')}`);
}

async function secret(given: string[]): Promise<void> {
  const [verb, ...rest] = given;
  if (verb === 'ls') {
    const { values } = options(rest, { '--json': 'flag' }, 0);
    if (values['--json'] === undefined) unknown('secret ls');
    const stored = [...(config.claudeSignIn === false ? [] : ['anthropic']), ...(config.stored ?? [])];
    return print({
      secrets: [
        ...stored.map(name => ({ scope: 'global', type: 'service', name, secret: '(stored)' })),
        ...((config.openai ?? 'none') === 'none' ? [] : [{ scope: 'global', type: 'service', name: 'openai', secret: config.openai === 'plan' ? '(oauth configured)' : '(stored)' }]),
      ],
      custom_secrets: [...(config.custom ?? []), ...secrets().map(entry => ({ ...entry, secret: `${entry.secret.slice(0, 6)}*******` }))],
    });
  }
  if (verb === 'set-custom') {
    const { values } = options(rest, { '--sandbox': 'value', '--host': 'value', '--env': 'value', '--placeholder': 'value', '--value-stdin': 'flag' }, 0);
    const box = load(values['--sandbox']);
    const value = await Bun.stdin.text();
    if (values['--value-stdin'] === undefined || value === '') fail(1, 'a value is needed');
    if (!/^[A-Z_][A-Z0-9_]*$/.test(values['--env'] ?? '')) fail(1, 'invalid env name');
    if (value.length < 8) fail(1, 'the secret value must be at least 8 characters');
    const isSame = (entry: ReturnType<typeof secrets>[number]) => entry.scope === box.name && entry.env === values['--env'];
    if (secrets().filter(isSame).some(entry => entry.placeholder !== values['--placeholder'])) fail(1, `custom secret env "${values['--env']}" already exists in scope "${box.name}"`);
    const others = secrets().filter(entry => !isSame(entry));
    writeFileSync(secretsFile, JSON.stringify([...others, { scope: box.name, targets: [values['--host']!], env: values['--env']!, placeholder: values['--placeholder']!, secret: value }]));
    console.log(`Created custom secret ${values['--placeholder']}`);
    return;
  }
  unknown(`secret ${given.join(' ')}`);
}

function port(given: string[]): void {
  const [verb, ...rest] = given;
  const { rest: [name, number] } = options(rest, { '--json': 'flag' }, verb === 'ls' ? 1 : 2);
  const box = load(name);
  if (verb === 'ls') return print(box.ports);
  if (verb === 'publish') {
    started(box);
    const entry = { host_ip: broken === 'port' ? '0.0.0.0' : '127.0.0.1', host_port: newPort(), sandbox_port: Number(number), protocol: 'tcp4' };
    changing(box.name, () => {
      const now = load(box.name);
      now.ports.push(entry);
      save(now);
    });
    return print([{ action: 'published', ...entry }]);
  }
  if (verb !== 'unpublish') unknown(`port ${given.join(' ')}`);
  changing(box.name, () => {
    const now = load(box.name);
    save({ ...now, ports: now.ports.filter(entry => entry.sandbox_port !== Number(number)) });
  });
}

if (command === '--as-curl') curl(load(process.env.STAND_IN_BOX), args);
if (command === '--as-ssh-add') sshAdd();
appendFileSync(join(state, 'calls'), `${[command, ...args].join(' ')}\n`);

switch (command) {
  case 'version':
    if (args.join(' ') !== '--json') unknown(`version ${args.join(' ')}`);
    if (config.version !== undefined) {
      console.log(config.version.answer);
      process.exit(config.version.exit ?? 0);
    }
    print({ client: { version: 'v0.56.0' }, server: { state: config.service ?? 'running' } });
    break;
  case 'diagnose': {
    if (args.join(' ') !== '--json --no-input') unknown(`diagnose ${args.join(' ')}`);
    const down = config.service === 'unavailable';
    const signedIn = config.signedIn !== false;
    print({
      checks: [
        { id: 'daemon', name: 'Daemon', status: down ? 'fail' : 'pass', message: down ? 'not reachable' : 'healthy', hint: '' },
        {
          id: 'authentication', name: 'Authentication', hint: '',
          ...(down ? { status: 'skip', message: 'Skipped: Daemon failed' } : signedIn ? { status: 'pass', message: 'authenticated' } : { status: 'fail', message: 'not signed in' }),
        },
      ],
    });
    process.exit(down ? 1 : 0);
  }
  case 'create': {
    const { values, rest } = options(args, {
      '--name': 'value', '--skills': 'value', '--static-mcp': 'value', '--deny-network': 'value', '--no-input': 'flag', '--no-progress': 'flag',
    }, -2);
    const [image = '', ...workspaces] = rest;
    if (image !== 'shell' && !image.startsWith('docker.io/sbx/claude@sha256:')) unknown(`create ${image}`);
    if ((values['--skills'] ?? 'off') !== 'off' || (values['--static-mcp'] ?? 'none') !== 'none' || (values['--deny-network'] ?? '**') !== '**') unknown('a value of an option');
    const [folder = '', ...mode] = workspaces[0]!.split(':');
    if (mode.length > 0) fail(1, "primary workspace must be read/write (remove ':ro' or ':readonly')");
    const name = values['--name'];
    if (name === undefined || !existsSync(folder) || workspaces.slice(1).some(mount => !existsSync(mount.split(':')[0]!))) unknown('create without a name or an existing folder');
    if (broken === 'slow create') await Bun.sleep(20_000);
    // Long enough for something to happen meanwhile, and then it works.
    if (broken === 'delayed create') await Bun.sleep(3_000);
    if (broken === 'create' || (broken === 'create claude' && image !== 'shell')) fail(1, 'the image could not be downloaded');
    if (names().includes(name!)) fail(1, `sandbox '${name}' already exists`);
    mkdirSync(file(name!, 'home'), { recursive: true });
    const kit = image === 'shell' ? [] : [{ id: randomUUID(), scope: `sandbox:${name}`, resource_type: 'network', decision: 'allow' as const, resources: KIT, status: 'active', editable: false, actions: ['net:connect:tcp'] }];
    const block = { id: randomUUID(), scope: `sandbox:${name}`, resource_type: 'network', decision: 'deny' as const, resources: ['**'], status: 'active', editable: true, actions: ['net:connect:tcp', 'net:connect:udp'] };
    const blocked = values['--deny-network'] !== undefined && broken !== 'block';
    save({ name: name!, agent: image === 'shell' ? 'shell' : 'claude', folder, workspaces, status: 'running', rules: [...kit, ...(blocked ? [block] : [])], ports: [] });
    break;
  }
  case 'exec':
    await run(args);
    break;
  case 'policy':
    await policy(args);
    break;
  case 'settings':
    if (args.join(' ') !== 'ls --json') unknown(`settings ${args.join(' ')}`);
    console.log(readFileSync(join(state, 'settings.json'), 'utf8'));
    break;
  case 'secret':
    await secret(args);
    break;
  case 'port':
    port(args);
    break;
  case 'ls':
    if (args.join(' ') !== '--json') unknown(args.join(' '));
    print(names().map(name => load(name)).map(({ name, agent, status, workspaces }) => ({ name, agent, status, workspaces })));
    break;
  case 'stop': {
    const { rest } = options(args, {}, 1);
    const box = load(rest[0]);
    if (broken === 'stop') fail(1, 'the sandbox does not stop');
    changing(box.name, () => {
      const now = load(box.name);
      stop(now);
      save({ ...now, status: 'stopped' });
    });
    break;
  }
  case 'rm': {
    const { values, rest } = options(args, { '--force': 'flag' }, 1);
    if (values['--force'] === undefined) unknown('rm without --force');
    const box = load(rest[0]);
    if (broken === 'rm' || (broken === 'rm of one' && existsSync(join(state, `busy-${box.name}`)))) fail(1, 'the sandbox is busy');
    changing(box.name, () => {
      const now = current(box.name);
      if (now === undefined) return;
      stop(now);
      save({ ...now, status: 'stopped' });
      // The record first, so that nothing can find the folder half removed.
      rmSync(file(box.name, 'box.json'));
    });
    rmSync(join(state, 'boxes', box.name), { recursive: true, force: true });
    if (existsSync(secretsFile)) writeFileSync(secretsFile, JSON.stringify(secrets().filter(entry => entry.scope !== box.name)));
    break;
  }
  default:
    unknown(command);
}
