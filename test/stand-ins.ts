import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSbx } from '../src/sbx.ts';
import { tempDir, writeProgram } from './helpers.ts';

/** Writes the stand-in `source` to `path` with its @...@ parts filled in. */
export function writeStandIn(source: string, path: string, values: Record<string, string>): string {
  const script = readFileSync(join(import.meta.dir, source), 'utf8');
  const filled = script.replace(/@([A-Z]+)@/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`${source} needs a value for ${key}`);
    return value;
  });
  return writeProgram(path, filled);
}

export interface SbxStandIn {
  service?: 'running' | 'unavailable';
  signedIn?: boolean;
  /**
   * What gets out: files outside the folder, a site, an address, a site tried directly, a server on this
   * machine, the connectors, or an SSH agent with or without a key.
   */
  leaks?: 'files' | 'network' | 'address' | 'direct' | 'host' | 'connectors' | 'agent' | 'empty agent';
  /** What does not work. `rm of one` is for the sandboxes that `busy` was called for. */
  break?: 'create' | 'create claude' | 'slow create' | 'delayed create' | 'exec' | 'first exec' | 'stop' | 'rm' | 'rm of one' | 'block' | 'port' | 'log' | 'curl' | 'ssh-add';
  /** The rules of the machine. By default none that allows a site. */
  rules?: Record<string, unknown>[];
  /** Settings that differ from a machine on which every default holds. */
  settings?: Record<string, unknown>;
  /** What `sbx version --json` prints and exits with, in place of the usual answer. */
  version?: { answer: string; exit?: number };
  /** Whether a Claude sign-in is stored. By default it is. */
  claudeSignIn?: boolean;
  /** What is stored for OpenAI: a key, or a sign-in to a plan. By default nothing. */
  openai?: 'none' | 'key' | 'plan' | 'both';
  /** Other services with a stored credential, such as `github`. */
  stored?: string[];
  /** Secrets of the developer's own, as sbx lists them. */
  custom?: Record<string, unknown>[];
  /** The program in the place of Claude Code. By default `stand-in-claude.py`. */
  claude?: string;
  /** The program that a sandbox gets when Codex is installed. By default `stand-in-codex.py`. */
  codex?: string;
  /** The files that sites answer with, by URL. Anything else on an open site is not found. Without it, every open site answers. */
  web?: Record<string, string>;
}

/** A rule for all sandboxes, as sbx lists it. */
export function machineRule(resources: string[], fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '0000-example', scope: 'global', resource_type: 'network', decision: 'allow', resources, status: 'active', editable: true,
    origin: 'local', actions: ['net:connect:tcp'], ...fields,
  };
}

export interface Sbx {
  /** A folder for PATH with sbx in it. */
  dir: string;
  program: string;
  sandboxes: () => Promise<string[]>;
  /** The arguments of every call so far. */
  calls: () => string[];
  /** Changes what it does from now on. */
  change: (options: SbxStandIn) => void;
  /** The folder in the place of the home folder in a sandbox. */
  homeOf: (name: string) => string;
  /** From now on, root in a sandbox cannot change the `.git` file. */
  withoutRoot: () => void;
  /** With `break: 'rm of one'`, this sandbox cannot be removed. */
  busy: (name: string) => void;
}

/** A stand-in for sbx with no sandboxes. It isolates nothing, see its source. */
export function standInSbx(options: SbxStandIn = {}): Sbx {
  const dir = tempDir();
  const [state, programs] = [join(dir, 'state'), join(dir, 'programs')];
  mkdirSync(state);
  mkdirSync(programs);
  const config = join(dir, 'config.json');
  let current: SbxStandIn = {};
  const change = (more: SbxStandIn) => {
    current = { ...current, ...more };
    const rules = [
      machineRule(['**'], { resource_type: 'filesystem:read', actions: ['fs:mount:read'], editable: false }),
      ...(current.rules ?? []),
      machineRule(['**'], { id: 'default-deny-all', decision: 'deny', editable: false, actions: ['net:connect:tcp', 'net:connect:udp'] }),
    ];
    writeFileSync(join(state, 'rules.json'), JSON.stringify(rules));
    const settings = { 'telemetry.disabled': true, 'ssh.agentForwardingEnabled': true, 'ssh.agentSocketPath': '', ...current.settings };
    writeFileSync(join(state, 'settings.json'), JSON.stringify(Object.entries(settings).map(([key, value]) => ({ key, value }))));
    writeFileSync(config, JSON.stringify({ claude: join(import.meta.dir, 'stand-in-claude.py'), codex: join(import.meta.dir, 'stand-in-codex.py'), ...current, state, programs }));
  };
  change(options);
  const start = `exec '${process.execPath}' --no-env-file '${join(import.meta.dir, 'stand-in-sbx.ts')}' '${config}'`;
  for (const name of ['curl', 'ssh-add']) writeProgram(join(programs, name), `#!/bin/sh\n${start} --as-${name} "$@"\n`);
  // Never the one of this machine. It knows only the way the smoke test changes `.git` as root.
  writeProgram(join(programs, 'sudo'), `#!/bin/sh
[ "$1 $2 $3 $#" = "-n python3 -c 5" ] || { echo "the stand-in has no sudo for: $*" >&2; exit 1; }
[ -e '${join(state, 'no-root')}' ] || printf %s "$5" > .git
`);
  const program = writeProgram(join(dir, 'sbx'), `#!/bin/sh\n${start} "$@"\n`);
  return {
    dir,
    program,
    sandboxes: () => sandboxNames(program),
    calls: () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : []),
    change,
    homeOf: name => join(state, 'boxes', name, 'home'),
    withoutRoot: () => writeFileSync(join(state, 'no-root'), ''),
    busy: name => writeFileSync(join(state, `busy-${name}`), ''),
  };
}

export async function sandboxNames(program: string): Promise<string[]> {
  const { stdout } = await runSbx(program, ['ls', '--json']);
  return (JSON.parse(stdout) as { name: string }[]).map(({ name }) => name).sort();
}
