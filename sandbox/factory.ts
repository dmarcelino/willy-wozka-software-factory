// A factory in a temporary folder that uses the real sbx, driven through a compiled program as a release is.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AUTOLOAD_OFF, buildFactory } from '../scripts/build-factory.ts';
import { exec, type ExecResult } from '../src/exec.ts';
import { activate, type Layout, layoutOf, prepareHome, releaseDir } from '../src/layout.ts';
import { PLATFORMS, sessionOf, thisPlatform } from '../src/platform.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { openStore } from '../src/state/store.ts';
import { runSbx } from '../src/sbx.ts';
import { newUpstream } from '../test/git-repos.ts';
import { exampleManifest, tempDir } from '../test/helpers.ts';

export const REPO = 'github.com/acme/webshop';
export const TICKET = { tracker: REPO, key: '12' };

const root = join(import.meta.dir, '..');
let compiled: Promise<string> | undefined;

/** The calls for the sandbox of a ticket, compiled with the switches of a release. */
export function ticketProgram(): Promise<string> {
  return (compiled ??= (async () => {
    const out = join(tempDir(), 'ticket-program');
    const args = ['build', '--compile', '--minify', `--target=${PLATFORMS[thisPlatform()].target}`, ...AUTOLOAD_OFF, `--outfile=${out}`, join(root, 'test', 'ticket-driver.ts')];
    const { code, stderr } = await exec(process.execPath, args, { cwd: tempDir(), env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 120_000 });
    if (code !== 0) throw new Error(stderr);
    return out;
  })());
}

/** Puts the compiled factory into the folder of a factory, as an installation does. Returns the program. */
export async function installProgram(layout: Layout): Promise<string> {
  const release = releaseDir(layout, '1.0.0');
  mkdirSync(release, { recursive: true });
  await buildFactory(exampleManifest(), join(release, 'wozka'));
  activate(layout, '1.0.0');
  await prepareHome(layout);
  return join(layout.current, 'wozka');
}

export interface RealOptions {
  files?: Record<string, string>;
  /** What the ticket asks for besides the repo. */
  wanted?: Record<string, unknown>;
  /** The values of secrets, in the place of the keychain. */
  secrets?: Record<string, string>;
  /** Contents of `.wozka/sandbox.yaml` that are approved. */
  approved?: string[];
}

export async function realFactory(sbx: string, { files = { 'README.md': 'example\n' }, wanted = {}, secrets = {}, approved = [] }: RealOptions = {}) {
  const upstream = await newUpstream(files);
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const folder = join(layout.worktrees, REPO, '12');
  const program = await ticketProgram();
  const call = async (name: string, more: Record<string, unknown> = {}, killAt = '-'): Promise<ExecResult> => {
    const json = JSON.stringify({
      home: layout.home, url: upstream.url, sbx, ticket: TICKET, folder, secrets, realNames: true, wanted: { repo: REPO, title: 'Example', ...wanted },
      approved: approved.map(text => ({ repo: REPO, sha256: new Bun.CryptoHasher('sha256').update(text).digest('hex') })), ...more,
    });
    return await exec(program, [name, killAt, json], { cwd: '/', env: { ...sessionOf(process.env), HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 15 * 60_000 });
  };
  const ok = async (name: string, more: Record<string, unknown> = {}) => {
    const result = await call(name, more);
    if (result.code !== 0) throw new Error(`${name}: ${result.stderr}`);
    return result.stdout;
  };
  return {
    upstream, layout, folder, call,
    open: () => ok('open'),
    update: () => ok('update'),
    /** Commits what changed in the worktree, as the step `commit` does. */
    commit: () => ok('commit'),
    /** Ends the ticket and its triage, so that nothing is left. */
    end: async () => {
      await ok('end');
      await ok('endTriage');
    },
    /** Opens the triage, with the input files given. Returns the copy, the input and the folder for the answer. */
    triage: async (input: Record<string, string> = {}) => JSON.parse(await ok('triage', { wanted: { repo: REPO }, input })) as { folder: string; input: string; answer: string },
    /** Runs a script in the sandbox as a step of the factory would, and returns what it said. */
    inside: async (script: string, more: Record<string, unknown> = {}) => JSON.parse(await ok('script', { script, ...more })) as ExecResult,
    name: (kind: 'work' | 'triage' = 'work') => {
      const store = openStore(layout);
      try {
        return findSandbox(store, TICKET, kind)?.name;
      } finally {
        store.close();
      }
    },
  };
}
export type RealFactory = Awaited<ReturnType<typeof realFactory>>;

/** Adds a rule for one sandbox. For showing what happens without a rule of the factory. */
export async function policy(sbx: string, ...args: string[]): Promise<void> {
  const { code, stderr } = await runSbx(sbx, ['policy', ...args]);
  if (code !== 0) throw new Error(stderr);
}
