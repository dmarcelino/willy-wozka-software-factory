// The steps that write to GitHub, called by workflows of the real Archon. GitHub is the stand-in: docs/testing.md.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Archon } from '../src/archon.ts';
import { duringRun } from '../src/sandbox/ticket-sandbox.ts';
import { type CredentialPlace, credentialStore } from '../src/credentials/store.ts';
import { GITHUB_TOKEN } from '../src/github/token.ts';
import { claudeProgram } from '../src/layout.ts';
import { AUTHOR } from '../test/git-repos.ts';
import { tempDir, writeProgram } from '../test/helpers.ts';
import { TOKEN } from '../test/stand-in-github.ts';
import { standInKeyring } from '../test/stand-in-keyring.ts';
import { ticketAtGitHub } from '../test/ticket-at-github.ts';
import { REPO, TICKET, writeFiles } from '../test/ticket-factory.ts';
import { installAgents } from './agent-factory.ts';

setDefaultTimeout(180_000);

const home = process.env.HOME;
beforeAll(() => void (process.env.HOME = tempDir()));
afterAll(() => void (process.env.HOME = home));
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

const after = (id?: string) => (id === undefined ? '' : `    depends_on: [${id}]\n`);
const host = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    bash: |\n      ${script}\n`;
const agent = (id: string, script: string, then?: string) => `  - id: ${id}\n${after(then)}    provider: claude\n    prompt: |\n      SH{${script}}SH\n`;
const step = (id: string, args: string, then?: string) => host(id, `"$WOZKA_BIN/wozka" host-step ${args} > ${id}.json`, then);
/** What the stand-in for Claude Code writes down is not part of the work. */
const FILES = { 'README.md': 'example\n', '.gitignore': 'started.jsonl\n*.json\nenv.txt\n' };

/** A ticket, the real Archon, and the compiled factory. With `stand-in`, `$WOZKA_BIN` has one that knows the stand-in for GitHub. */
async function factory({ bin = 'stand-in', author = AUTHOR, credentials }: { bin?: 'stand-in' | 'release'; author?: typeof AUTHOR | undefined; credentials?: CredentialPlace } = {}) {
  const made = await ticketAtGitHub({ files: FILES });
  stops.push(made.gitHub.stop);
  const { at } = made;
  const { status } = await installAgents(at.layout, at.sbx.program);
  const folder = tempDir();
  // The release has no way to be pointed at another server than GitHub.
  writeProgram(join(folder, 'wozka'), `#!/bin/sh\nexport WOZKA_HOME='${at.layout.home}' WOZKA_TEST_GITHUB_AT='${made.place}'${credentials === undefined ? '' : ` WOZKA_TEST_CREDENTIALS='${JSON.stringify(credentials)}'`}\nexec '${process.execPath}' --no-env-file '${join(import.meta.dir, '..', 'test', 'host-step-main.ts')}' "$@"\n`);
  const { layout } = at;
  const archon = new Archon({
    program: join(layout.current, 'archon', 'archon'), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout), sbx: at.sbx.program,
    author, ...(bin === 'stand-in' && { bin: folder }),
  });
  const run = (text: string) =>
    duringRun(made.options, TICKET, { repo: REPO, title: 'Cart' }, async worktree => {
      const source = tempDir();
      writeFiles(source, { '.archon/workflows/own.yaml': text });
      const { code, stdout, stderr } = await archon.run(['workflow', 'run', 'own', '--cwd', worktree.folder, '--no-worktree', '--workflow-source', source], 120_000);
      return { code, said: stdout + stderr };
    });
  const said = (file: string) => (existsSync(join(made.folder, file)) ? readFileSync(join(made.folder, file), 'utf8').trim() : undefined);
  const json = (id: string) => JSON.parse(said(`${id}.json`) ?? 'null');
  const onGitHub = async (file: string) => (await made.gitHub.git.run(['show', `refs/heads/${made.branch}:${file}`], { accept: [0, 128] })).stdout;
  return { ...made, status, run, said, json, onGitHub, workflow: (nodes: string) => run(`name: own\ndescription: For a test.\nnodes:\n${nodes}`) };
}

const WRITE = (name: string, text: string) => `mkdir -p .wozka/out && printf '%s' '${text}' > .wozka/out/${name}`;

describe('a workflow', () => {
  test('commits, pushes, opens a pull request and comments, between two steps of an agent', async () => {
    const { workflow, json, onGitHub, gitHub, branch, log } = await factory();
    const { code, said } = await workflow(
      agent('work', `echo one > cart.ts; ${WRITE('commit.md', 'Add a cart')}; ${WRITE('pull-request.md', 'Add a cart')}; ${WRITE('comment.md', 'Done.')}`) +
      step('commit', 'commit --text .wozka/out/commit.md', 'work') +
      step('push', 'push', 'commit') +
      step('pull', 'pull-request --draft --text .wozka/out/pull-request.md', 'push') +
      step('comment', 'comment --text .wozka/out/comment.md', 'pull') +
      agent('more', `echo two > cart.ts; ${WRITE('commit.md', 'Change the cart')}`, 'comment') +
      step('commit2', 'commit --text .wozka/out/commit.md', 'more') +
      step('push2', 'push', 'commit2')
    );
    expect({ code, said: code === 0 ? '' : said }).toEqual({ code: 0, said: '' });
    expect(json('commit')).toMatchObject({ result: 'committed' });
    expect(json('push')).toEqual({ result: 'pushed', commit: json('commit').commit });
    expect(json('pull')).toEqual({ number: 101, url: `https://${REPO}/pull/101`, created: true });
    expect(json('comment')).toEqual({ id: 'comment-5001' });
    expect(json('push2')).toMatchObject({ result: 'pushed' });
    expect(await onGitHub('cart.ts')).toBe('two\n');
    expect(gitHub.pulls).toMatchObject([{ head: branch, base: 'main', draft: true }]);
    expect(gitHub.comments).toMatchObject([{ number: 12, body: 'Done.' }]);
    expect((await log()).slice(0, 2)).toEqual(['Change the cart', 'Add a cart']);
  });

  test('as it is in docs/sandboxes.md', async () => {
    const { run, onGitHub, gitHub } = await factory();
    const example = /```yaml\n(name: example\n[\s\S]*?)```/.exec(readFileSync(join(import.meta.dir, '..', 'docs', 'sandboxes.md'), 'utf8'))![1]!;
    // The stand-in for Claude Code does what is in SH{...}SH, and reads the rest as nothing.
    const work = `echo one > cart.ts; ${WRITE('commit.md', 'Add a cart')}; ${WRITE('pull-request.md', 'Add a cart')}`;
    const { code, said } = await run(example.replace('name: example', 'name: own').replace('Do what the ticket asks.', `SH{${work}}SH Do what the ticket asks.`));
    expect({ code, said: code === 0 ? '' : said }).toEqual({ code: 0, said: '' });
    expect(await onGitHub('cart.ts')).toBe('one\n');
    expect(gitHub.pulls).toMatchObject([{ title: 'Add a cart', draft: true }]);
  });

  test('a refused commit fails the step, says why, and the push after it does not run', async () => {
    const { workflow, said, gitHub, log, status } = await factory();
    const result = await workflow(
      agent('work', `mkdir -p .github/workflows; echo x > .github/workflows/test.yml; ${WRITE('commit.md', 'x')}`) +
      step('commit', 'commit --text .wozka/out/commit.md 2> why.json', 'work') +
      step('push', 'push', 'commit') + host('later', 'echo ran > later.json', 'push')
    ).catch((error: Error) => ({ code: 1, said: error.message }));
    expect(result.code).not.toBe(0);
    expect(said('why.json')).toContain('.github/workflows/test.yml');
    expect([said('push.json'), said('later.json')]).toEqual([undefined, undefined]);
    expect(await status('own')).toEqual(['failed']);
    expect(await log()).toHaveLength(1);
    expect(gitHub.requests.filter(request => request.includes('receive-pack'))).toEqual([]);
  });

  test('Archon shows the reason of a refused step', async () => {
    const { workflow } = await factory();
    // With a change to commit: without one, a missing text is taken for a step that is repeated after it committed.
    const result = await workflow(host('work', 'echo one > cart.ts') + host('commit', '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/none.md', 'work')).catch((error: Error) => ({ code: 1, said: error.message }));
    expect(result.said).toContain('.wozka/out/none.md is not there');
  });

  test('the text of an agent starts nothing, and does when a workflow puts it into a command', async () => {
    const { workflow, said, at } = await factory();
    const text = '$(touch planted.json) `touch planted.json` "; touch planted.json; " --amend';
    const { code } = await workflow(agent('work', `echo one > cart.ts; ${WRITE('commit.md', text)}`) + step('commit', 'commit --text .wozka/out/commit.md', 'work'));
    expect(code).toBe(0);
    expect(said('planted.json')).toBeUndefined();
    expect((await at.git().text(['log', '-1', '--format=%s'])).trim()).toBe(text);
    const careless = await workflow(agent('work', WRITE('commit.md', text)) + host('commit', 'sh -c "echo $(cat .wozka/out/commit.md)"', 'work'));
    expect(careless.code).toBe(0);
    expect(said('planted.json')).toBe('');
  });

  test('its own steps see the program and the author, and no token', async () => {
    const { workflow, said } = await factory();
    const { code } = await workflow(host('env', 'env > env.txt; git config --list --show-origin >> env.txt 2>&1 || true'));
    expect(code).toBe(0);
    expect(said('env.txt')).toContain('WOZKA_AUTHOR_NAME=Ana');
    expect(said('env.txt')).toMatch(/^WOZKA_BIN=\//m);
    for (const word of [TOKEN, 'extraHeader', 'extraheader', 'github_pat_']) expect(said('env.txt')).not.toContain(word);
  });
});

describe('the compiled program', () => {
  test('is the one in $WOZKA_BIN, and commits', async () => {
    const { workflow, json, log, at } = await factory({ bin: 'release' });
    const { code, said } = await workflow(agent('work', `echo one > cart.ts; ${WRITE('commit.md', 'Add a cart')}`) + step('commit', 'commit --text .wozka/out/commit.md', 'work') + host('which', 'echo "\\"$WOZKA_BIN\\"" > which.json', 'commit'));
    expect({ code, said: code === 0 ? '' : said }).toEqual({ code: 0, said: '' });
    expect(json('commit')).toMatchObject({ result: 'committed' });
    expect(json('which')).toBe(at.layout.bin);
    expect((await log())[0]).toBe('Add a cart');
  });

  test('without an author nothing is committed', async () => {
    const { workflow, said, log } = await factory({ bin: 'release', author: { name: '', email: '' } });
    const result = await workflow(agent('work', `echo one > cart.ts; ${WRITE('commit.md', 'x')}`) + step('commit', 'commit --text .wozka/out/commit.md 2> why.json', 'work')).catch(() => ({ code: 1 }));
    expect(result.code).not.toBe(0);
    expect(said('why.json')).toContain('has no author for its commits');
    expect(await log()).toHaveLength(1);
  });
});

describe('a step that reads the token where the developer stored it on Linux', () => {
  const push = (at: Awaited<ReturnType<typeof factory>>) =>
    at.workflow(agent('work', `echo one > cart.ts; ${WRITE('commit.md', 'Add a cart')}`) + step('commit', 'commit --text .wozka/out/commit.md', 'work') + step('push', 'push 2> why.json', 'commit'))
      .catch((error: Error) => ({ code: 1, said: error.message }));

  test('in a private file; control: without one the push is refused with the command that stores it', async () => {
    // No keyring anywhere, also not that of the person who runs this.
    const { place } = standInKeyring('no program');
    const credentials = { os: 'linux', ...place };
    const at = await factory({ credentials });
    const without = await push(at);
    expect(without.code).not.toBe(0);
    expect(at.said('why.json')).toContain(`wozka credential set github-token ${REPO}`);
    const store = credentialStore(at.at.layout, {}, credentials);
    expect(await store.store(GITHUB_TOKEN.service, REPO, TOKEN, 'made-up token')).toMatchObject({ in: 'file' });
    expect(await push(at)).toMatchObject({ code: 0 });
    expect(await at.onGitHub('cart.ts')).toBe('one\n');
  });

  // Archon gets the address of the bus on Linux only.
  test.skipIf(process.platform !== 'linux')("in the keyring, on a bus that only the user's session names; control: without its address the step finds no keyring", async () => {
    const { place, env, set } = standInKeyring('open');
    set(GITHUB_TOKEN.service, REPO, TOKEN);
    const at = await factory({ credentials: { os: 'linux', ...place } });
    const { DBUS_SESSION_BUS_ADDRESS: bus, XDG_RUNTIME_DIR: runtime } = process.env;
    try {
      delete process.env.DBUS_SESSION_BUS_ADDRESS;
      // The factory looks there too, and the session that runs the tests can have a bus in it.
      process.env.XDG_RUNTIME_DIR = tempDir();
      expect((await push(at)).code).not.toBe(0);
      expect(at.said('why.json')).toContain('No keyring could be reached from here');
      process.env.DBUS_SESSION_BUS_ADDRESS = env.DBUS_SESSION_BUS_ADDRESS!;
      expect(await push(at)).toMatchObject({ code: 0 });
      expect(await at.onGitHub('cart.ts')).toBe('one\n');
    } finally {
      for (const [name, value] of Object.entries({ DBUS_SESSION_BUS_ADDRESS: bus, XDG_RUNTIME_DIR: runtime })) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});
