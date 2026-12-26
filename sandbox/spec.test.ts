// `wozka spec start` with the real sbx, and `wozka shell` in the sandbox it makes. docs/stories.md, "A spec you wrote yourself".
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sessionOf } from '../src/platform.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { openStore } from '../src/state/store.ts';
import { sandboxNames } from '../test/stand-ins.ts';
import { inTerminal } from '../test/terminal.ts';
import { installProgram, type RealFactory, realFactory, REPO } from './factory.ts';
import { readySbx } from './ready.ts';

setDefaultTimeout(5 * 60_000);

const sbx = await readySbx();
const before = await sandboxNames(sbx);
const SPEC = { tracker: REPO, key: 'spec-export-orders' };
let at: RealFactory;
let program: string;

beforeAll(async () => {
  at = await realFactory(sbx);
  program = await installProgram(at.layout);
  writeFileSync(at.layout.config, `projects:\n  - repo: ${REPO}\nauthor:\n  name: Ana\n  email: ana@acme.example\n`, { mode: 0o644 });
});
afterAll(async () => {
  await at.call('spec', { args: ['drop', 'export-orders'] });
  expect(await sandboxNames(sbx)).toEqual(before);
});

test('wozka spec start makes a sandbox that wozka shell opens, and a file written in it reaches the worktree', async () => {
  const started = await at.call('spec', { args: ['start', REPO, 'export-orders'] });
  expect({ code: started.code, err: started.stderr }).toEqual({ code: 0, err: '' });
  const folder = join(at.layout.worktrees, REPO, SPEC.key);
  expect(started.stdout.split('\n')[0]).toBe(folder);
  const store = openStore(at.layout);
  const name = findSandbox(store, SPEC, 'work')?.name;
  store.close();
  expect(name).toBeDefined();
  expect(await sandboxNames(sbx)).toContain(name!);

  const shell = inTerminal([program, 'shell', SPEC.key], '/', { ...sessionOf(process.env), HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, PATH: `${dirname(sbx)}:/usr/bin:/bin`, TERM: 'xterm-256color' });
  await shell.until('Leave it with: exit');
  shell.type('mkdir -p openspec/changes/export-orders && echo "# Proposal written in the sandbox" > openspec/changes/export-orders/proposal.md && exit 0');
  expect((await shell.ended).code).toBe(0);
  const written = join(folder, 'openspec', 'changes', 'export-orders', 'proposal.md');
  expect(existsSync(written)).toBe(true);
  expect(readFileSync(written, 'utf8')).toBe('# Proposal written in the sandbox\n');
});
