// The superproject of test/superproject-at.ts with the stand-in for sbx: for tests of the one sandbox of its repos.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../src/exec.ts';
import { Git, initRepo } from '../src/git.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { findPlace, openTicket, type Place, type SandboxOptions, updateTicket, useSandbox } from '../src/sandbox/ticket-sandbox.ts';
import { approve } from '../src/state/approvals.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import type { Ref } from '../src/state/tickets.ts';
import { AUTHOR } from './git-repos.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { type SbxStandIn, standInSbx } from './stand-ins.ts';
import { type newSuperproject, superprojectFactory, TICKET, WANTED } from './superproject-at.ts';

export async function superprojectBox(files?: Parameters<typeof newSuperproject>[0], sbxOptions: SbxStandIn = {}, more: Partial<SandboxOptions> = {}) {
  const at = await superprojectFactory(files);
  const sbx = standInSbx(sbxOptions);
  const driver = new SbxDriver({ program: sbx.program, resolve: async () => ['203.0.113.1'] });
  const options: SandboxOptions = { ...at.options, layout: at.layout, driver, onStep: undefined, ...more };
  const place = (): Place => findPlace(options, at.folder())!;
  return {
    ...at, sbx, driver, options, place,
    open: (ticket: Ref = TICKET) => openTicket(options, ticket, WANTED),
    update: () => updateTicket(options, TICKET, AUTHOR),
    record: (ticket: Ref = TICKET) => findSandbox(at.store, ticket, 'work'),
    /** What an agent does during one step. Programs run as they do on this machine, so it reaches the host's files. */
    step: async (work: (box: { name: string }) => unknown) => useSandbox(options, place(), async box => void (await work(box))),
    /** Runs a script in the sandbox, in the folder of one of the repos. */
    inside: (path: string, script: string) => driver.exec(findSandbox(at.store, TICKET, 'work')!.name, ['bash', '-c', script], { folder: at.folder(path) }),
    approve: (repo: string, content: string) => approve(at.store, repo, 'sandbox', new Bun.CryptoHasher('sha256').update(content).digest('hex')),
    /** A process that is killed while it has the sandbox, as in a crash during a step. */
    killedInStep: () => {
      const json = JSON.stringify({ home: at.layout.home, urls: Object.fromEntries(Object.entries(at.upstreams).map(([repo, { url }]) => [repo, url])), sbx: sbx.program, ticket: TICKET, folder: at.folder() });
      return exec(process.execPath, ['--no-env-file', join(import.meta.dir, 'ticket-driver.ts'), 'use', 'use', json], { cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 60_000 });
    },
  };
}
export type SuperprojectBox = Awaited<ReturnType<typeof superprojectBox>>;

/** A git repo whose settings start a program, and the text of a `.git` file that leads to it. */
export async function plantedRepo() {
  const dir = tempDir();
  const mark = join(dir, 'ran');
  const program = writeProgram(join(dir, 'trap.sh'), `#!/bin/sh\necho ran >> '${mark}'\n`);
  await initRepo(join(dir, 'repo'));
  const git = new Git(join(dir, 'repo', '.git'), { worktree: join(dir, 'repo') });
  writeFileSync(join(dir, 'repo', 'a.txt'), 'a');
  await git.text(['add', '--all']);
  await git.text(['commit', '--quiet', '-m', 'planted'], { author: AUTHOR });
  await git.text(['config', 'core.fsmonitor', program]);
  return { gitFile: `gitdir: ${join(dir, 'repo', '.git')}\n`, mark };
}
