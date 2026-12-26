// The run with every part real (real/run.ts) before and beside its ticket, with the stand-ins: what it says before it makes
// anything, how it installs the release, and how it judges a ticket's status.
import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { giveToken, installRelease, problemOf, readyFor, usedBy } from '../real/run.ts';
import { CredentialFiles } from '../src/credentials/file.ts';
import { credentialStore } from '../src/credentials/store.ts';
import { exec } from '../src/exec.ts';
import { layoutOf, prepareHome } from '../src/layout.ts';
import { archonPackageFile, factoryFile } from '../src/platform.ts';
import { tempDir, writeProgram } from './helpers.ts';
import { type Machine, machine, REPO } from './real-at.ts';
import { standInRelease } from './releases.ts';
import { TOKEN } from './stand-in-github.ts';
import { standInKeyring } from './stand-in-keyring.ts';

setDefaultTimeout(120_000);

/** What reads only: `sbx` changes nothing, and GitHub got only reads. */
function madeNothing(at: Machine): void {
  expect(at.gitHub.requests.filter(request => !request.startsWith('GET '))).toEqual([]);
  expect(at.sbx.calls().filter(call => /^(?:create|run|exec|rm|stop|policy set|settings set|secret set)\b/.test(call))).toEqual([]);
}
const refused = async (at: Machine, env: Record<string, string | undefined> = {}, elsewhere: Parameters<typeof readyFor>[1] = at.elsewhere): Promise<string> => {
  const error = await readyFor({ ...at.env, ...env }, elsewhere).then(() => undefined, (error: Error) => error);
  expect(error?.message).toStartWith('The run with every part real cannot start, and nothing was made:\n- ');
  madeNothing(at);
  return error!.message;
};

describe('what is missing is named before anything is made', () => {
  test('control: with everything there, it is ready, and nothing was made', async () => {
    const at = await machine();
    expect(await readyFor(at.env, at.elsewhere)).toMatchObject({ repo: REPO, release: at.release, sbx: at.sbx.program, developer: { login: 'ana' } });
    madeNothing(at);
  });

  test.each([
    ['WOZKA_TEST_GITHUB', undefined, 'Set WOZKA_TEST_GITHUB to a repo made for tests'],
    ['WOZKA_TEST_GITHUB', 'acme/factory-tests', 'Set WOZKA_TEST_GITHUB to a repo made for tests'],
    ['WOZKA_TEST_MODEL', undefined, 'Set WOZKA_TEST_MODEL=1 to agree that it uses your Claude plan'],
    ['WOZKA_SANDBOX_RELEASE', undefined, 'Set WOZKA_SANDBOX_RELEASE to the full path'],
    ['WOZKA_SANDBOX_RELEASE', 'draft', 'Set WOZKA_SANDBOX_RELEASE to the full path'],
    ['PATH', '/nowhere', 'sbx was not found'],
  ])('%s as %p', async (name, value, said) => {
    const message = await refused(await machine(), { [name]: value });
    expect(message).toContain(said);
    // The only one.
    expect(message.split('\n- ')).toHaveLength(2);
  });

  test('files of the release', async () => {
    const at = await machine();
    const message = await refused(at, { WOZKA_SANDBOX_RELEASE: tempDir() });
    expect(message).toContain(`has no install.sh, version.txt, checksums.txt, ${factoryFile()}, ${archonPackageFile()}.`);
  });

  test.each([
    ['sbx is not signed in', { signedIn: false }, 'sbx is not ready'],
    ['nobody is signed in to Claude', { claudeSignIn: false }, 'Nobody is signed in to Claude in sbx'],
  ] as const)('%s', async (_, sbx, said) => {
    expect(await refused(await machine({ sbx }))).toContain(said);
  });

  test('a token, one that GitHub does not take, and one that may administer the repo', async () => {
    const at = await machine();
    const none = await refused(at, {}, { ...at.elsewhere, tokens: async () => undefined });
    expect(none).toContain('token');
    expect(none.split('\n- ')).toHaveLength(2);
    expect(await refused(at, {}, { ...at.elsewhere, tokens: async () => 'another' })).toContain('401');
    expect(await refused(await machine({ isAdmin: true }))).toContain('Administration');
  });

  test('a repo without a commit', async () => {
    const message = await refused(await machine({ isEmpty: true }));
    expect(message).toContain(`${REPO} is empty. Push a first commit with a file.`);
    expect(message.split('\n- ')).toHaveLength(2);
  });

  test('CI that gives secrets to code nobody read', async () => {
    const at = await machine();
    await at.put({ '.github/workflows/test.yml': 'on: pull_request\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ${{ secrets.KEY }}\n' });
    expect(await refused(at)).toContain('gives secrets to code that nobody read');
  });

  test('a repo that the developer\'s own factory watches, in the usual folder and in the one of WOZKA_HOME', async () => {
    const at = await machine({ watches: 'github.com/ACME/Factory-Tests' });
    expect(await refused(at)).toContain(`Your own factory watches ${REPO}`);
    const other = tempDir();
    expect(await refused(at, { WOZKA_HOME: other })).toContain(`Your own factory watches ${REPO}`);
    const elsewhere = await machine();
    writeFileSync(join(other, 'config.yaml'), `projects:\n  - repo: ${REPO}\n`, { mode: 0o600 });
    expect(await refused(elsewhere, { WOZKA_HOME: other })).toContain(`Your own factory watches ${REPO}`);
  });

  test('one in another folder, found by the `wozka` on the PATH', async () => {
    const at = await machine();
    const factory = layoutOf(join(tempDir(), 'factory'));
    mkdirSync(join(factory.releases, '1.0.0'), { recursive: true, mode: 0o700 });
    writeProgram(join(factory.releases, '1.0.0', 'wozka'), '#!/bin/sh\n');
    symlinkSync('releases/1.0.0', factory.current);
    await prepareHome(factory);
    writeFileSync(factory.config, `projects:\n  - repo: ${REPO}\n`, { mode: 0o600 });
    expect(await refused(at, { PATH: `${at.sbx.dir}:${factory.bin}` })).toContain(`Your own factory watches ${REPO}`);
  });

  test('a configuration of the developer that cannot be read', async () => {
    const at = await machine();
    writeFileSync(join(at.home, '.wozka', 'config.yaml'), 'projects: 7\n', { mode: 0o600 });
    expect(await refused(at)).toContain(`Whether your own factory watches ${REPO} is not known`);
  });

  test('several at once, all in one error', async () => {
    const at = await machine({ watches: REPO, sbx: { claudeSignIn: false } });
    const message = await refused(at, { WOZKA_TEST_MODEL: undefined, WOZKA_SANDBOX_RELEASE: undefined }, { ...at.elsewhere, tokens: async () => undefined });
    for (const said of ['WOZKA_TEST_MODEL=1', 'WOZKA_SANDBOX_RELEASE', 'Nobody is signed in to Claude', 'Your own factory watches', 'GitHub token']) expect(message).toContain(said);
    expect(message.split('\n- ')).toHaveLength(6);
  });
});

describe('the installation', () => {
  test('the release is installed as a user does it, into the folder of the run alone', async () => {
    const at = await machine();
    const release = await standInRelease('1.0.0');
    const layout = layoutOf(join(tempDir(), 'factory'));
    // On macOS the token of the developer is found in the keychain. Here it is in no place of this machine.
    const program = await installRelease({ ...(await readyFor({ ...at.env, WOZKA_SANDBOX_RELEASE: release }, at.elsewhere)), release }, layout);
    expect(program).toBe(join(layout.bin, 'wozka'));
    const { stdout } = await exec(program, ['status', '--json'], { cwd: '/', env: { HOME: at.home, PATH: '/usr/bin:/bin' }, timeoutMs: 30_000 });
    expect(JSON.parse(stdout)).toMatchObject({ watching: false, tickets: [] });
    expect(readFileSync(join(at.home, '.wozka', 'config.yaml'), 'utf8')).toBe('projects:\n  - repo: github.com/acme/webshop\n');
    expect(await at.sbx.sandboxes()).toEqual([]);
  });

  test.each(['open', 'locked', 'no bus'] as const)('the token of a file goes in a file of the new factory, and not in the keyring, which is: %s', async state => {
    const keyring = standInKeyring(state);
    const layout = layoutOf(tempDir());
    const own = credentialStore(layout, keyring.env, { os: 'linux', ...keyring.place });
    await giveToken({ env: keyring.env, repo: REPO, tokens: async () => TOKEN }, layout, own);
    expect(keyring.items()).toEqual([]);
    expect(await own.read('wozka-github', REPO, 'token')).toBe(TOKEN);
    expect(new CredentialFiles(layout.credentials).read('wozka-github', REPO, 'token')).toBe(TOKEN);
  });

  test('a token that the new factory finds by itself is not written to a file', async () => {
    const keyring = standInKeyring();
    keyring.set('wozka-github', REPO, TOKEN);
    const layout = layoutOf(tempDir());
    await giveToken({ env: keyring.env, repo: REPO, tokens: async () => TOKEN }, layout, credentialStore(layout, keyring.env, { os: 'linux', ...keyring.place }));
    expect(existsSync(layout.credentials)).toBe(false);
  });
});

test('why a ticket does not go on by itself', () => {
  const run = (state: 'running' | 'succeeded' | 'failed' | 'interrupted') => ({ id: 3, workflow: 'trivial', state, result: state === 'failed' ? 'failed: the time limit' : state, startedAt: '', usage: [] });
  const at = { stage: 'build' as const, runs: [run('succeeded')], waitsFor: { for: 'nothing' as const, text: 'nothing' } };
  const deadline = Date.parse('2026-01-05T09:00:00Z');
  expect(problemOf(at, deadline)).toEqual({});
  expect(problemOf({ ...at, runs: [run('succeeded'), run('running')] }, deadline)).toEqual({});
  expect(problemOf({ ...at, runs: [run('failed'), run('running')] }, deadline).now).toBe('Run 3, trivial, failed: the time limit.');
  expect(problemOf({ ...at, stage: 'ended' }, deadline).now).toContain('ended before its pull request');
  expect(problemOf({ ...at, pause: { reason: 'runs' } as never }, deadline).now).toBe('The ticket is paused, because it had more runs than the limits allow.');
  expect(problemOf({ ...at, waitsFor: { for: 'approval', text: 'your approval of files' } }, deadline).soon).toBe('The ticket waits for your approval of files, which this run cannot give.');
  // A limit that resets in time is waited for, also by a run that it interrupted.
  const limit = (until: string) => ({ ...at, runs: [run('interrupted')], waitsFor: { for: 'limit' as const, text: 'the weekly limit', until } });
  expect(problemOf(limit('2026-01-05T08:15:00Z'), deadline)).toEqual({});
  expect(problemOf(limit('2026-01-06T08:15:00Z'), deadline).soon).toContain('the weekly limit until 2026-01-06T08:15:00Z');
});

test('what a run used: the time and the tokens of each, and the workflow that triage chose', () => {
  const usage = [{ model: 'claude-example', input: 1200, output: 340, cacheRead: 56_000, cacheWrite: 7_000 }];
  const [startedAt, endedAt] = ['2026-01-05T08:00:00.000Z', '2026-01-05T08:01:30.000Z'];
  expect(usedBy({ runs: [
    { id: 1, workflow: 'triage', state: 'succeeded', result: 'succeeded', startedAt, endedAt, chose: 'trivial', usage },
    { id: 2, workflow: 'trivial', state: 'failed', result: 'failed', startedAt, endedAt, usage: [] },
  ] })).toEqual([
    'Triage chose trivial',
    'triage succeeded after 1.5 minutes. Tokens: claude-example: 1,200 in, 340 out, 56,000 read from the cache, 7,000 written to it',
    'trivial failed after 1.5 minutes. Tokens: none recorded',
  ]);
  // A triage that a limit interrupted, and the run that continued it.
  const triage = { workflow: 'triage', startedAt, endedAt, usage: [] };
  expect(usedBy({ runs: [{ ...triage, id: 1, state: 'interrupted', result: 'interrupted' }, { ...triage, id: 2, state: 'succeeded', result: 'succeeded', chose: 'trivial' }] })[0]).toBe('Triage chose trivial');
});
