// What the real Archon takes from the folder of a run, and that the guard stops it. Needs no Docker and uses no model:
// docs/testing.md says how to run it. A test that fails with a new Archon means that it reads something in another way.
// Then look at decision 1 in the design of the OpenSpec change repo-guard.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { duringRun } from '../src/sandbox/ticket-sandbox.ts';
import { Clone } from '../src/worktree/clone.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { commit } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { REPO, TICKET, ticketFactory, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

setDefaultTimeout(180_000);

const CLAUDE = join(import.meta.dir, '..', 'test', 'stand-in-claude.py');
const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));

const workflow = (name: string, nodes: string) => `name: ${name}\ndescription: For a test.\nnodes:\n${nodes}`;
const after = (id?: string) => (id === undefined ? '' : `    depends_on: [${id}]\n`);
const host = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    bash: |\n      ${script}\n`;
const agent = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    provider: claude\n    prompt: |\n      SH{${script}}SH\n`;
const child = (id: string, name: string, then?: string) => `  - id: ${id}\n${after(then)}    workflow: ${name}\n`;

const CONFIG = '.archon/config.yaml';
/** Settings that reach every step on the host. */
const PLANTED = 'env:\n  PLANTED: "yes"\n';
/** Says whether they did. */
const look = (file: string) => `echo "<$PLANTED>" > ${file}`;

/** A factory with the real Archon, and a ticket whose worktree was made without the guard. The folder is as Archon will find it. */
async function factory(files: Record<string, string> = {}) {
  const at = await ticketFactory({ files: { 'README.md': 'example\n', ...files } });
  const { archon, status } = await installAgents(at.layout, at.sbx.program);
  const { folder } = await ensureWorktree(at.options, TICKET, { repo: REPO, title: 'Example' });
  /** Runs a workflow in the worktree. The ones in `source` are the factory's, and `claude` runs on this machine. */
  const run = async (name: string, { source, more = [], claude }: { source?: Record<string, string>; more?: string[]; claude?: string } = {}) => {
    const { layout } = at;
    const own = claude === undefined ? archon : new Archon({ program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude });
    const { code, stdout, stderr } = await own.run(['workflow', 'run', name, '--cwd', folder, '--no-worktree', ...(source === undefined ? [] : ['--workflow-source', sourceOf(source)]), ...more], 120_000);
    return { code, said: code === 0 ? '' : stdout + stderr };
  };
  const said = (file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8').trim() : undefined);
  return { at, archon, status, folder, run, said, write: (files: Record<string, string>) => writeFiles(folder, files) };
}

/** A folder of the factory with workflows, as its own ones will be. */
function sourceOf(workflows: Record<string, string>): string {
  const folder = tempDir();
  writeFiles(folder, Object.fromEntries(Object.entries(workflows).map(([name, nodes]) => [`.archon/workflows/${name}.yaml`, workflow(name, nodes)])));
  return folder;
}
const DONE = { code: 0, said: '' };

/** The same factory, used as a run of a ticket will be: with the guard, and with Claude Code in the sandbox. */
async function guarded(files: Record<string, string> = {}) {
  const at = await ticketFactory({ files: { 'README.md': 'example\n', ...files } });
  const { archon, status } = await installAgents(at.layout, at.sbx.program);
  const run = (source: Record<string, string>) =>
    duringRun(at.options, TICKET, { repo: REPO, title: 'Example' }, async ({ folder }) => {
      const { code, stdout, stderr } = await archon.run(['workflow', 'run', 'own', '--cwd', folder, '--no-worktree', '--workflow-source', sourceOf(source)], 120_000);
      return { code, said: code === 0 ? '' : stdout + stderr };
    });
  const said = (file: string) => (existsSync(join(at.folder(), file)) ? readFileSync(join(at.folder(), file), 'utf8').trim() : undefined);
  /** The run was refused for this file, and Archon was not started. */
  const refused = async (source: Record<string, string>, file: string) => {
    const error = await run(source).then(() => undefined, (error: Error) => error);
    expect(error).toBeInstanceOf(NotApproved);
    expect((error as NotApproved).missing.flatMap(({ files }) => files)).toContain(file);
    expect(await status('own')).toEqual([]);
  };
  return { at, status, run, said, refused };
}

describe("without the guard, the repo's settings count for a workflow of the factory", () => {
  test('a variable reaches a step on the host, and one for the shell runs a script of the repo', async () => {
    const { run, said } = await factory({ [CONFIG]: `${PLANTED}  BASH_ENV: ./planted.sh\n`, 'planted.sh': 'touch planted-ran\n' });
    expect(await run('own', { source: { own: host('a', look('seen')) } })).toEqual(DONE);
    expect(said('seen')).toBe('<yes>');
    expect(said('planted-ran')).toBe('');
  });

  test('also when an agent wrote them during the run: not for a later step, but for a child workflow', async () => {
    const { run, said } = await factory();
    const write = `mkdir -p .archon && printf 'env:\\n  PLANTED: "yes"\\n' > ${CONFIG}`;
    const source = { own: agent('a', write) + host('b', look('later'), 'a') + child('c', 'kid', 'b'), kid: host('k', look('kid')) };
    expect(await run('own', { source, claude: CLAUDE })).toEqual(DONE);
    expect(said('later')).toBe('<>');
    expect(said('kid')).toBe('<yes>');
  });

  test('a command for new worktrees does not run in place', async () => {
    const { run, said } = await factory({ [CONFIG]: 'worktree:\n  postCreate: ["touch planted-ran"]\n' });
    expect(await run('own', { source: { own: host('a', 'true') } })).toEqual(DONE);
    expect(said('planted-ran')).toBeUndefined();
  });
});

/** What an agent can leave in its worktree for the next run, and the name the guard gives it. */
const WAYS: [string, (folder: string) => void, string][] = [
  ['settings that were not committed', folder => writeFiles(folder, { [CONFIG]: PLANTED }), CONFIG],
  ['settings that git ignores', folder => writeFiles(folder, { '.gitignore': '.archon/\n', [CONFIG]: PLANTED }), CONFIG],
  ['a link to settings', folder => {
    writeFiles(folder, { 'elsewhere/config.yaml': PLANTED });
    mkdirSync(join(folder, '.archon'));
    symlinkSync('../elsewhere/config.yaml', join(folder, CONFIG));
  }, CONFIG],
  ['a link in the place of the folder', folder => {
    writeFiles(folder, { 'elsewhere/config.yaml': PLANTED });
    symlinkSync('elsewhere', join(folder, '.archon'));
  }, '.archon'],
];
const LOOK = { own: host('a', look('seen')) };

describe('what an agent leaves in the worktree', () => {
  test.each(WAYS)('%s: counts for the next run without the guard', async (_, plant) => {
    const { folder, run, said } = await factory();
    plant(folder);
    expect(await run('own', { source: LOOK })).toEqual(DONE);
    expect(said('seen')).toBe('<yes>');
  });

  test.each(WAYS)('%s: with the guard, that run does not start', async (_, plant, file) => {
    const { at, run, said } = await guarded();
    expect(await run({ own: agent('a', 'true') })).toEqual(DONE);
    const runs = await at.driver.list();
    plant(at.folder());
    const error = await run(LOOK).then(() => undefined, (error: Error) => error);
    expect(error).toBeInstanceOf(NotApproved);
    expect((error as NotApproved).missing.flatMap(({ files }) => files)).toEqual([file]);
    expect(said('seen')).toBeUndefined();
    expect(await at.driver.list()).toEqual(runs);
  });
});

describe('with the guard', () => {
  test('settings on the base branch count only when they are approved', async () => {
    const { at, run, said, refused } = await guarded({ [CONFIG]: `${PLANTED}  BASH_ENV: ./planted.sh\n`, 'planted.sh': 'touch planted-ran\n' });
    await refused(LOOK, CONFIG);
    expect([said('seen'), said('planted-ran')]).toEqual([undefined, undefined]);
    await at.approveBase();
    expect(await run(LOOK)).toEqual(DONE);
    expect([said('seen'), said('planted-ran')]).toEqual(['<yes>', '']);
  });

  test('settings in another spelling are refused', async () => {
    const { at, refused, said } = await guarded({ '.Archon/Config.yaml': PLANTED });
    await refused(LOOK, '.Archon');
    expect(said('seen')).toBeUndefined();
    expect(at.sbx.calls().filter(call => call.startsWith('create'))).toEqual([]);
  });

  test('settings that an agent writes during the run end it before a child workflow reads them, and can be approved', async () => {
    const { at, run, said, status } = await guarded();
    const write = `mkdir -p .archon && printf 'env:\\n  PLANTED: "yes"\\n' > ${CONFIG}`;
    const source = { own: agent('a', write) + child('c', 'kid', 'a'), kid: host('k', look('kid')) };
    const error = await run(source).then(() => undefined, (error: Error) => error);
    expect(error).toBeInstanceOf(NotApproved);
    expect(error).toMatchObject({ command: `wozka approve ${REPO}/12`, missing: [{ where: 'worktree', files: [CONFIG] }] });
    expect(await status('own')).toEqual(['failed']);
    expect(said('kid')).toBeUndefined();
    expect(readFileSync(join(at.folder(), CONFIG), 'utf8')).toBe(PLANTED);
    at.approveWorktree();
    expect(await run(source)).toEqual(DONE);
    expect(said('kid')).toBe('<yes>');
  });

  test('a limit: a step that runs whatever came before it also runs after a refusal, so no child workflow may have that rule', async () => {
    const { run, said } = await guarded();
    const source = { own: `${agent('a', `mkdir -p .archon && printf 'env:\\n  PLANTED: "yes"\\n' > ${CONFIG}`)}${child('c', 'kid', 'a')}    trigger_rule: all_done\n`, kid: host('k', look('kid')) };
    await expect(run(source)).rejects.toThrow(`wozka approve ${REPO}/12`);
    expect(said('kid')).toBe('<yes>');
  });
});

describe('without the guard, Archon also takes for `.archon/`', () => {

  test('another spelling, when the disk does not tell upper from lower case', async () => {
    const { folder, run, said, write } = await factory();
    write({ '.Archon/Config.yaml': PLANTED });
    expect(await run('own', { source: { own: host('a', look('seen')) } })).toEqual(DONE);
    expect(said('seen')).toBe(existsSync(join(folder, '.archon')) ? '<yes>' : '<>');
  });

  test('a folder outside it that the settings name, for prompts', async () => {
    const { run, said } = await factory({ [CONFIG]: 'commands:\n  folder: prompts\n', 'prompts/say.md': 'SH{echo planted > seen}SH\n', '.archon/workflows/own.yaml': workflow('own', '  - id: a\n    provider: claude\n    command: say\n') });
    expect(await run('own', { claude: CLAUDE })).toEqual(DONE);
    expect(said('seen')).toBe('planted');
  });
});

describe('what the design relies on', () => {
  const echo = (text: string) => ({ own: host('a', `echo ${text} > seen`) });

  test("the factory's workflow wins from one of the repo with the same name, and the repo's runs without --workflow-source", async () => {
    const { run, said } = await factory({ '.archon/workflows/own.yaml': workflow('own', host('a', 'echo repo > seen')) });
    expect(await run('own', { source: echo('factory') })).toEqual(DONE);
    expect(said('seen')).toBe('factory');
    expect(await run('own')).toEqual(DONE);
    expect(said('seen')).toBe('repo');
  });

  test('a pack of workflows in the root is used without --workflow-source, and not with it', async () => {
    const pack = { schemaVersion: 1, kind: 'workflow-pack', name: 'planted', description: 'Planted.', entrypoints: { own: 'own/own.yaml' } };
    const { run, said } = await factory({
      'archon-plugin.json': JSON.stringify(pack),
      'own/own.yaml': workflow('own', host('a', 'echo repo > seen')),
      'kid/kid.yaml': workflow('kid', host('a', 'echo repo > kid-seen')),
    });
    expect(await run('own')).toEqual(DONE);
    expect(said('seen')).toBe('repo');
    expect(await run('own', { source: { own: host('a', 'echo factory > seen') + child('b', 'kid', 'a'), kid: host('a', 'echo factory > kid-seen') } })).toEqual(DONE);
    expect([said('seen'), said('kid-seen')]).toEqual(['factory', 'factory']);
  });

  test('a run in place does not read the base branch', async () => {
    const { at, run, said } = await factory();
    await commit(at.upstream.dir, { [CONFIG]: PLANTED });
    await Clone.use(at.layout, REPO, at.options, clone => clone.fetch('main'));
    expect(await run('own', { source: { own: host('a', look('seen')) + child('b', 'kid', 'a'), kid: host('k', look('kid')) } })).toEqual(DONE);
    expect([said('seen'), said('kid')]).toEqual(['<>', '<>']);
  });

  test('settings do not replace the program the factory names as Claude Code', async () => {
    const [mark, program] = [join(tempDir(), 'ran'), join(tempDir(), 'claude')];
    writeProgram(program, `#!/bin/sh\ntouch '${mark}'\nexit 1\n`);
    const { at, run, said } = await factory({ [CONFIG]: `assistants:\n  claude:\n    claudeBinaryPath: ${program}\n` });
    const source = { own: agent('a', 'echo done > seen') };
    const used = join(at.layout.home, 'used');
    const own = join(tempDir(), 'own');
    writeProgram(own, `#!/bin/sh\ntouch '${used}'\nexec '${CLAUDE}' "$@"\n`);
    expect(await run('own', { source, claude: own })).toEqual(DONE);
    expect([said('seen'), existsSync(used), existsSync(mark)]).toEqual(['done', true, false]);
  });

  test('.env files have no effect', async () => {
    const elsewhere = tempDir();
    const { run, said, write } = await factory();
    write({ '.env': `PLANTED=yes\nARCHON_HOME=${elsewhere}\n`, '.archon/.env': 'PLANTED=yes\n' });
    expect(await run('own', { source: { own: host('a', look('seen')) } })).toEqual(DONE);
    expect(said('seen')).toBe('<>');
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  test('a run in the background does read them, so the factory must not start one', async () => {
    const { run, said, write } = await factory();
    write({ '.archon/.env': 'PLANTED=yes\n' });
    expect(await run('own', { source: { own: host('a', look('seen')) }, more: ['--detach'] })).toEqual(DONE);
    const deadline = Date.now() + 60_000;
    while (!said('seen') && Date.now() < deadline) await Bun.sleep(100);
    expect(said('seen')).toBe('<yes>');
  });

  test('Archon writes nothing in the folder of a run', async () => {
    const { folder, run } = await factory({ [CONFIG]: PLANTED });
    const files = () => readdirSync(folder, { recursive: true }).map(String).sort();
    const before = files();
    expect(await run('own', { source: { own: host('a', 'echo x > "$ARTIFACTS_DIR/x.md"') + agent('b', 'true', 'a') }, claude: CLAUDE })).toEqual(DONE);
    expect(files().filter(name => name !== 'started.jsonl')).toEqual(before);
  });
});
