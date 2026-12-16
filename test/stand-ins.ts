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
  /** What does not work. */
  break?: 'create' | 'slow create' | 'exec' | 'first exec' | 'rm' | 'block' | 'curl' | 'ssh-add';
  /** The rules of the machine. By default none that allows a site. */
  rules?: Record<string, unknown>[];
  /** Settings that differ from a machine on which every default holds. */
  settings?: Record<string, unknown>;
  /** What `sbx version --json` prints and exits with, in place of the usual answer. */
  version?: { answer: string; exit?: number };
}

/** A rule for all sandboxes, as sbx lists it. */
export function machineRule(resources: string[], fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '0000-example', scope: 'global', resource_type: 'network', decision: 'allow', resources, status: 'active', editable: true,
    origin: 'local', actions: ['net:connect:tcp'], ...fields,
  };
}

/** A folder for PATH that holds a stand-in for sbx with no sandboxes. It isolates nothing, see its source. */
export function standInSbx(options: SbxStandIn = {}): { dir: string; program: string; sandboxes: () => Promise<string[]>; calls: () => string[] } {
  const dir = tempDir();
  const state = join(dir, 'state');
  mkdirSync(state);
  if (options.version !== undefined) {
    writeFileSync(join(state, 'version-answer'), `${options.version.answer}\n`);
    writeFileSync(join(state, 'version-exit'), String(options.version.exit ?? 0));
  }
  const rules = [
    machineRule(['**'], { resource_type: 'filesystem:read', actions: ['fs:mount:read'], editable: false }),
    ...(options.rules ?? []),
    machineRule(['**'], { decision: 'deny', editable: false, actions: ['net:connect:tcp', 'net:connect:udp'] }),
  ];
  writeFileSync(join(state, 'rules'), rules.map(rule => JSON.stringify(rule)).join(', '));
  const settings = { 'telemetry.disabled': true, 'ssh.agentForwardingEnabled': true, 'ssh.agentSocketPath': '', ...options.settings };
  writeFileSync(join(state, 'settings'), JSON.stringify(Object.entries(settings).map(([key, value]) => ({ key, value }))));
  const programs = join(dir, 'programs');
  mkdirSync(programs);
  for (const name of ['curl', 'ssh-add']) writeStandIn(`stand-in-${name}.sh`, join(programs, name), {});
  const program = writeStandIn('stand-in-sbx.sh', join(dir, 'sbx'), {
    STATE: state,
    SERVICE: options.service ?? 'running',
    SIGNEDIN: options.signedIn === false ? 'no' : 'yes',
    LEAKS: options.leaks ?? '',
    PROGRAMS: programs,
    BREAK: options.break ?? '',
  });
  const calls = () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : []);
  return { dir, program, sandboxes: () => sandboxNames(program), calls };
}

export async function sandboxNames(program: string): Promise<string[]> {
  const { stdout } = await runSbx(program, ['ls', '--json']);
  return (JSON.parse(stdout) as { name: string }[]).map(({ name }) => name).sort();
}
