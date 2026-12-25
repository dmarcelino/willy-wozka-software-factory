// A factory folder with the compiled factory and the real Archon, for tests of agent steps. Which sbx it uses is up to the test.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFactory } from '../scripts/build-factory.ts';
import { Archon } from '../src/archon.ts';
import { exec } from '../src/exec.ts';
import { activate, claudeProgram, type Layout, prepareHome, releaseDir } from '../src/layout.ts';
import { exampleManifest, tempDir } from '../test/helpers.ts';

const archonPackage = process.env.WOZKA_E2E_PACKAGE ?? '';

/** A release with both programs, made once. */
let release: Promise<string> | undefined;
async function build(): Promise<string> {
  if (!archonPackage) throw new Error('Set WOZKA_E2E_PACKAGE to the package of `bun run build:archon`');
  const out = tempDir();
  await buildFactory(exampleManifest(), join(out, 'wozka'));
  const unpacked = await exec('/usr/bin/tar', ['-xzf', archonPackage, '-C', out], { cwd: out, env: {}, timeoutMs: 60_000 });
  if (unpacked.code !== 0) throw new Error(unpacked.stderr);
  return out;
}

/** Makes `layout` a factory folder with that release, and returns its Archon. */
export async function installAgents(layout: Layout, sbx: string): Promise<{ archon: Archon; status: (workflow: string) => Promise<string[]>; runId: (workflow: string) => Promise<string | undefined> }> {
  const from = await (release ??= build());
  mkdirSync(layout.releases, { recursive: true });
  // No link: the program finds its factory by the folder it is in. The option shares the space on the disk, on Linux where the disk can.
  const share = process.platform === 'linux' ? ['-R', '--reflink=auto'] : ['-Rc'];
  const copied = await exec('/bin/cp', [...share, from, releaseDir(layout, '1.0.0')], { cwd: from, env: {}, timeoutMs: 60_000 });
  if (copied.code !== 0) throw new Error(copied.stderr);
  activate(layout, '1.0.0');
  await prepareHome(layout);
  const archon = new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), sbx });
  const runs = async (workflow: string) => ((await archon.json(['workflow', 'runs', '--all'])).runs as { id: string; workflow_name: string; status: string }[]).filter(run => run.workflow_name === workflow);
  return { archon, status: async workflow => (await runs(workflow)).map(({ status }) => status), runId: async workflow => (await runs(workflow))[0]?.id };
}

export const read = (path: string): string => readFileSync(path, 'utf8');
