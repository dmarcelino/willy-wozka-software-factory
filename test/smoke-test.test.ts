import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pins from '../pins.json';
import { exec, SYSTEM_PATH } from '../src/exec.ts';
import { findGitLfs } from '../src/git.ts';
import { layoutOf } from '../src/layout.ts';
import { runSmokeTest, type SmokeCheck, SMOKE_CHECKS } from '../src/smoke-test.ts';
import { openStore, STEPS } from '../src/state/store.ts';
import { openTickets, recordTicket } from '../src/state/tickets.ts';
import { SMOKE_TEST_TIMEOUT_MS } from '../src/transition.ts';
import { exampleManifest, tempDir, writeProgram } from './helpers.ts';
import { describeLfs } from './lfs-server.ts';
import { fillStandIn, type StandIn, withSbxOfTheSystem } from './releases.ts';
import { type Sbx, type SbxStandIn, standInSbx } from './stand-ins.ts';

// The runner of GitHub with macOS needed 28 seconds for one of these, and once more than 30.
setDefaultTimeout(120_000);

function releaseWith(options: StandIn = {}, factory = '1.0.0') {
  const manifest = exampleManifest();
  const release = tempDir();
  fillStandIn(release, manifest.archon.version, manifest.archon.commit, options);
  const main = join(import.meta.dir, '..', 'src', 'main.ts');
  writeProgram(join(release, 'wozka'), `#!/bin/sh\n[ "$1" = agent-step ] && exec '${process.execPath}' --no-env-file '${main}' "$@"\necho '${JSON.stringify({ manifest: exampleManifest(factory) })}'\n`);
  return { manifest, release, scratch: tempDir() };
}

const IN_A_SANDBOX = ['sandbox isolation', 'sandbox network', 'sandbox host access', 'sandbox connectors', 'sandbox SSH agent'];
const PROVIDERS = ['Claude provider', 'Codex provider'];
const OF_A_TICKET = ['agent step', 'ticket sandbox'];
const failed = (report: Awaited<ReturnType<typeof runSmokeTest>>) => report.checks.filter(check => !check.ok).map(check => check.name);

test('a good release passes every check', async () => {
  const report = await runSmokeTest(releaseWith());
  expect(report).toMatchObject({ ok: true });
  expect(report.checks.map(check => check.name)).toEqual(['versions', 'telemetry is off', ...PROVIDERS, 'host step', 'state store', 'host git', ...IN_A_SANDBOX, ...OF_A_TICKET]);
});

test.each([
  [['telemetry is off'], { telemetry: 'enabled' }],
  [PROVIDERS, { provider: '0.0.1' }],
  [['host step'], { break: 'step' }],
] as [string[], StandIn][])('%j: fails, and the later checks still run', async (names, options) => {
  const report = await runSmokeTest(releaseWith(options));
  expect(report.ok).toBe(false);
  expect(failed(report)).toEqual(names);
  expect(report.checks).toHaveLength(7 + IN_A_SANDBOX.length + OF_A_TICKET.length);
  expect(report.checks.find(check => !check.ok)?.output).not.toBe('');
});

test.each([['Claude provider', 'claude'], ['Codex provider', 'codex']])('"%s" alone fails when Archon refuses only that one', async (name, agent) => {
  const options = releaseWith();
  const archon = join(options.release, 'archon', 'archon');
  renameSync(archon, `${archon}-stand-in`);
  writeProgram(archon, `#!/bin/sh\ncase "$*" in *"/repo --dry-run"*) grep -q 'provider: ${agent}' "$5/.archon/workflows/$3.yaml" && { echo '{"ok": false, "error": "refused"}'; exit 1; } ;; esac\nexec "$0-stand-in" "$@"\n`);
  const report = await runSmokeTest(options);
  expect(failed(report)).toEqual([name]);
  expect(report.checks.find(check => !check.ok)?.output).toContain('refused');
});

test('without the key `codex` and an OpenAI credential it passes, and installs no Codex in a sandbox', async () => {
  // Neither has one: the test gets no configuration, and the stand-in lists no OpenAI credential.
  const sbx = standInSbx();
  const options = { ...releaseWith(), sbx: sbx.program };
  const report = await runSmokeTest(options);
  expect(report.checks.filter(check => !check.ok || check.skipped !== undefined)).toEqual([]);
  expect(report.checks.map(check => check.name)).toEqual(expect.arrayContaining([...PROVIDERS, ...OF_A_TICKET]));
  // What was installed in a sandbox stands after the script that does it: src/sandbox/toolchain.ts.
  const calls = sbx.calls();
  const installed = calls.flatMap((line, i) => (line.endsWith('}[what](*arguments)') ? [calls[i + 1]!.trim().split(' ')[0]] : []));
  expect(installed).toContain('node');
  expect(installed).not.toContain('codex');
  expect(calls.filter(call => call.startsWith('policy allow') && /openai|chatgpt/.test(call))).toEqual([]);
});

test('a factory or an Archon of another version fails', async () => {
  expect(failed(await runSmokeTest(releaseWith({}, '1.0.1')))).toEqual(['versions']);
  const options = releaseWith();
  options.manifest.archon.commit = 'c'.repeat(40);
  expect(failed(await runSmokeTest(options))).toEqual(['versions']);
});

test('the check of the versions starts no sbx that is in the folders of the system', async () => {
  const options = releaseWith();
  const program = join(options.release, 'wozka');
  // Looks for sbx on its PATH before it answers, as the factory does.
  writeProgram(program, `#!/bin/sh\n[ -n "$PATH" ] && command -v sbx >/dev/null && sbx version >/dev/null\necho '${JSON.stringify({ manifest: options.manifest })}'\n`);
  const asked = withSbxOfTheSystem(program);
  expect(await runSmokeTest(options, SMOKE_CHECKS.filter(({ name }) => name === 'versions'))).toMatchObject({ ok: true });
  expect(asked()).toEqual([]);
  expect(existsSync(join(options.scratch, '.sbx'))).toBe(false);
  // Control: with a PATH it does.
  await exec(program, ['version', '--json'], { cwd: options.scratch, env: { PATH: SYSTEM_PATH, HOME: options.scratch }, timeoutMs: 10_000 });
  expect(asked()).toEqual(['version']);
});

test('output that cannot be read fails the check', async () => {
  const options = releaseWith();
  writeProgram(join(options.release, 'archon', 'archon'), '#!/bin/sh\necho "Nothing you know"\n');
  expect(failed(await runSmokeTest(options))).toEqual(['versions', 'telemetry is off', ...PROVIDERS, 'host step']);
});

test('a check that takes too long fails, and what it started is ended', async () => {
  const options = releaseWith();
  const marker = join(options.scratch, 'survived');
  writeProgram(join(options.release, 'archon', 'archon'), `#!/bin/sh\nsleep 1\ntouch '${marker}'\n`);
  const slow: SmokeCheck = {
    name: 'slow',
    timeoutMs: 200,
    async run({ archon }) {
      await (await archon('home')).run(['version']);
    },
  };
  const report = await runSmokeTest(options, [slow]);
  expect(report.checks[0]).toMatchObject({ ok: false, output: 'No result within 0.2 seconds' });
  await Bun.sleep(1200);
  expect(existsSync(marker)).toBe(false);
});

describe('the check of the state store', () => {
  const check = SMOKE_CHECKS.filter(({ name }) => name === 'state store');
  const ticket = { tracker: 'github.com/acme/webshop', key: '12' };

  test('passes without a store, and makes one in the scratch folder only', async () => {
    const options = releaseWith();
    expect(await runSmokeTest(options, check)).toMatchObject({ ok: true, checks: [{ name: 'state store', ok: true }] });
    expect(readdirSync(options.scratch)).toEqual(['state.db']);
  });

  test('passes with a copy, and keeps what it holds', async () => {
    const layout = layoutOf(tempDir());
    const before = recordTicket(openStore(layout), ticket);
    const options = releaseWith();
    expect(await runSmokeTest({ ...options, state: layout.state }, check)).toMatchObject({ ok: true });
    expect(readdirSync(options.scratch)).toEqual([]);
    expect(openTickets(openStore(layout))).toEqual([before]);
  });

  test('fails when the copy is damaged or of a newer version', async () => {
    const layout = layoutOf(tempDir());
    openStore(layout, { steps: [...STEPS, 'CREATE TABLE extra (id INTEGER) STRICT'] }).close();
    const newer = await runSmokeTest({ ...releaseWith(), state: layout.state }, check);
    expect(newer.checks).toMatchObject([{ ok: false, output: expect.stringContaining('newer version of the factory') }]);
    writeFileSync(layout.state, 'This is not a database. '.repeat(500));
    const damaged = await runSmokeTest({ ...releaseWith(), state: layout.state }, check);
    expect(damaged.checks).toMatchObject([{ ok: false, output: expect.stringContaining('is damaged') }]);
  });
});

/**
 * Runs one check from a copy of the source in which `search` was replaced, in a process of its own.
 * That shows what the check finds without the factory needing a way to switch a protection off.
 */
async function checkWith(name: string, changes: Record<string, [search: string, replacement: string]>, { gitLfs, sbx }: { gitLfs?: string | undefined; sbx?: string } = {}) {
  const root = join(import.meta.dir, '..');
  const copy = join(tempDir(), 'copy');
  cpSync(join(root, 'src'), join(copy, 'src'), { recursive: true });
  cpSync(join(root, 'pins.json'), join(copy, 'pins.json'));
  // A release whose program is that copy.
  writeProgram(join(copy, 'wozka'), `#!/bin/sh\nexec '${process.execPath}' --no-env-file '${join(copy, 'src', 'main.ts')}' "$@"\n`);
  for (const [file, [search, replacement]] of Object.entries(changes)) {
    const path = join(copy, 'src', file);
    const source = readFileSync(path, 'utf8');
    expect(source.split(search)).toHaveLength(2);
    writeFileSync(path, source.replace(search, () => replacement));
  }
  // A path that a shell would split or end early.
  const scratch = join(tempDir(), "it's a folder");
  mkdirSync(scratch);
  const code = `
    import { runSmokeTest, SMOKE_CHECKS } from ${JSON.stringify(join(copy, 'src', 'smoke-test.ts'))};
    const options = { manifest: {}, release: ${JSON.stringify(copy)}, scratch: ${JSON.stringify(scratch)}, gitLfs: ${JSON.stringify(gitLfs)}, sbx: ${JSON.stringify(sbx)} };
    console.log(JSON.stringify(await runSmokeTest(options, SMOKE_CHECKS.filter(check => check.name === ${JSON.stringify(name)}))));`;
  const { stdout, stderr } = await exec(process.execPath, ['--no-env-file', '-e', code], { cwd: '/', env: { HOME: process.env.HOME!, PATH: '/usr/bin:/bin' }, timeoutMs: 60_000 });
  if (stdout === '') throw new Error(stderr);
  return (JSON.parse(stdout) as Awaited<ReturnType<typeof runSmokeTest>>).checks;
}
const FOLLOW_THE_WORKTREE: [string, string] = ['return [`--git-dir=${this.dir}`, ...(worktree', "if (worktree !== undefined) return ['-C', worktree];\n    return [`--git-dir=${this.dir}`, ...(worktree"];
const ADD = "['--literal-pathspecs', 'add', '--force', '--pathspec-from-file=-', '--pathspec-file-nul']";
const MARK: [string, string] = ["['update-index', '-z', '--skip-worktree', '--stdin']", "['update-index', '-z', '--no-skip-worktree', '--stdin']"];
const REFUSE = 'await assertAllowed(worktree, folder, changes.map(({ name }) => name), part, others, only);';

describe('the check of git', () => {
  test('passes, also in a folder with a space and a quote in its name', async () => {
    expect(await checkWith('host git', {})).toEqual([{ name: 'host git', ok: true, durationMs: expect.any(Number) }]);
  });

  test.each([
    ['the place of the git data', { 'git.ts': FOLLOW_THE_WORKTREE }, /the git of the factory ran what was planted: .*filter/],
    ['the setting for hooks', { 'git.ts': ["  'core.hooksPath': '/dev/null',\n", ''] }, /git with Archon's settings ran what was planted: hook$/],
    ['the setting for the monitor', { 'git.ts': ["  'core.fsmonitor': 'false',\n", ''] }, /git with Archon's settings ran what was planted: monitor$/],
    ['the refusal of a repo in the folder of a submodule', { 'worktree/commit.ts': [REFUSE, ''] }, /a repo in the folder of a submodule was not refused/],
    ['the mark on the submodules', { 'worktree/worktrees.ts': MARK }, /git with Archon's settings, in a superproject ran what was planted: nested filter$/],
    ['the git of a run, with the system\'s in its place,', { 'run-git.ts': ['PATH: `${bin}${delimiter}${SYSTEM_PATH}`', 'PATH: SYSTEM_PATH'] }, /the git of a run ran what was planted: .*filter/],
    ['what the git of a run starts', { 'run-git.ts': ['exec ${SYSTEM_GIT} -c', 'exec /usr/bin/true -c'] }, /The git of a run gave another answer to git status than the factory's own/],
  ] as [string, Record<string, [string, string]>, RegExp][])('fails when %s is left out', async (_, changes, message) => {
    const [check] = await checkWith('host git', changes);
    expect(check).toMatchObject({ ok: false, output: expect.stringMatching(message) });
  });

  test('fails when a commit takes everything, also without the refusal before it', async () => {
    const all = "['add', '--all']";
    expect((await checkWith('host git', { 'worktree/commit.ts': [ADD, all] }))[0]).toMatchObject({ ok: false, output: expect.stringContaining('A commit should hold new.txt. It holds:\n.wozka/out/text.md') });
    const without: [string, string] = [REFUSE, `if (changes.length === 0) await worktree.text(${all});`];
    // The mark in the index still keeps git out of the submodule. The check fails all the same, because nothing was refused.
    expect((await checkWith('host git', { 'worktree/commit.ts': without }))[0]).toMatchObject({ ok: false, output: expect.stringContaining('was not refused') });
    const [check] = await checkWith('host git', { 'worktree/commit.ts': without, 'worktree/worktrees.ts': MARK });
    expect(check).toMatchObject({ ok: false, output: expect.stringContaining('the git of the factory ran what was planted: submodule filter') });
  });

  test('fails when plain git runs nothing that was planted', async () => {
    const [check] = await checkWith('host git', { 'git.ts': ['exec(SYSTEM_GIT, args, { cwd: dir, env, timeoutMs: 30_000 })', "exec('/usr/bin/true', args, { cwd: dir, env, timeoutMs: 30_000 })"] });
    expect(check).toMatchObject({ ok: false, output: expect.stringContaining('so nothing was tested') });
  });
});

test('the check of Git LFS is left out, without a word, when there is no git-lfs', async () => {
  expect(await checkWith('Git LFS', {})).toEqual([]);
});

describeLfs('the check of Git LFS', () => {
  const program = findGitLfs(process.env.PATH);

  test('passes, also in a folder with a space and a quote in its name', async () => {
    expect(await checkWith('Git LFS', {}, { gitLfs: program })).toEqual([{ name: 'Git LFS', ok: true, durationMs: expect.any(Number) }]);
  });

  test.each([
    ['the address', ["    'lfs.url': url,\n", ''], /address named in the repo/],
    ['the address for uploads', ["    'lfs.pushurl': url,\n", ''], /address named in the repo/],
    ['the filter', ["'filter.lfs.process'", "'filter.lfs.unused'"], /./],
    ['what undoes the exclusions of a repo', ["    'lfs.fetchexclude': '',\n", ''], /should hold "real one"/],
    ['the place of the git data', FOLLOW_THE_WORKTREE, /not committed/],
  ] as [string, [string, string], RegExp][])('fails when %s is left out', async (_, change, message) => {
    const [check] = await checkWith('Git LFS', { 'git.ts': change }, { gitLfs: program });
    expect(check).toMatchObject({ ok: false, output: expect.stringMatching(message) });
  });
});

describe('checks in the sandbox of a ticket', () => {
  // As above: what the checks make of an answer. The sandbox suite runs them with the real sbx.
  async function runWith(options: SbxStandIn, prepare: (sbx: Sbx) => void = () => {}) {
    const sbx = standInSbx(options);
    prepare(sbx);
    const report = await runSmokeTest({ ...releaseWith(), sbx: sbx.program }, SMOKE_CHECKS.filter(check => check.needsSandbox === 'ticket'));
    return { report, left: await sbx.sandboxes(), calls: sbx.calls() };
  }

  test('pass, and use one sandbox with the name of the caller', async () => {
    const { program, calls, sandboxes } = standInSbx();
    const report = await runSmokeTest({ ...releaseWith(), sbx: program, sandboxName: 'wozka-check-00ff' });
    expect(report.checks.filter(check => !check.ok || check.skipped !== undefined)).toEqual([]);
    expect(report.checks.map(({ name }) => name).slice(-2)).toEqual(OF_A_TICKET);
    const made = calls().filter(call => call.startsWith('create '));
    expect(made.map(call => /--name (\S+)/.exec(call)?.[1])).toEqual(['wozka-check-00ff', 'wozka-check-00ff']);
    expect(await sandboxes()).toEqual([]);
  });

  test.each([
    ['the `.git` file is not restored', 'ticket sandbox', { 'sandbox/git-file.ts': ["if (isFileWith(path, text)) return 'same';", "if (text !== '') return 'same';"] }, /was not restored$/],
    ['a step goes on after a change of it', 'ticket sandbox', { 'sandbox/ticket-sandbox.ts': ["=== 'restored') files.push(join(part.path, '.git'));", "=== 'restored') files.push();"] }, /the step did not fail$/],
    ['sending to a registry is not blocked', 'ticket sandbox', { 'sandbox/sites.ts': ['const listed = merged(sites);', "const listed = merged(sites).map(site => ({ ...site, access: 'full' as const }));"] }, /could send to registry\.npmjs\.org/],
    ["Claude's address is open past the proxy", 'ticket sandbox', { 'sandbox/sites.ts': ["methods: access === 'read' ? SENDING : ['TRACE'] });", "methods: SENDING, ...(access === 'full' && { resource: 'unused.example.com' }) });"] }, /https:\/\/api\.anthropic\.com/],
    ['Claude Code answers from this machine', 'agent step', { 'layout.ts': [`'#!/bin/sh\\nexec "\${0%/*}/../current/wozka" agent-step --home "\${0%/*}/.." -- "$@"\\n'`, `'#!/bin/sh\\necho "${pins.claude.version} (Claude Code)"\\n'`] }, /did not run in the sandbox of the ticket/],
  ] as [string, string, Record<string, [string, string]>, RegExp][])('fail when %s', async (_, name, changes, message) => {
    const { program, sandboxes } = standInSbx();
    const [check] = await checkWith(name, changes, { sbx: program });
    expect(check).toMatchObject({ name, ok: false, output: expect.stringMatching(message) });
    expect(await sandboxes()).toEqual([]);
  });

  test('pass from such a copy without a change', async () => {
    for (const name of OF_A_TICKET) expect(await checkWith(name, {}, { sbx: standInSbx().program })).toEqual([{ name, ok: true, durationMs: expect.any(Number) }]);
  });

  test('fail when the version of Claude Code is another one, or it does not start', async () => {
    const other = writeProgram(join(tempDir(), 'claude'), '#!/bin/sh\necho "0.0.1 (Claude Code)"\n');
    for (const [claude, message] of [[other, `should report ${pins.claude.version}`], ['/not/there', 'did not start']] as const) {
      const { report, left } = await runWith({ claude });
      expect(failed(report)).toEqual(['agent step']);
      expect(report.checks[0]?.output).toContain(message);
      expect(left).toEqual([]);
    }
  });

  test('fail when the attempt was not made', async () => {
    const { report } = await runWith({}, sbx => sbx.withoutRoot());
    expect(failed(report)).toEqual(['ticket sandbox']);
    expect(report.checks[1]?.output).toContain('could not be changed from the sandbox, so it was not tested');
    const without = await runWith({ break: 'curl' });
    expect(failed(without.report)).toEqual(OF_A_TICKET);
    expect(without.report.checks[0]?.output).toContain('was not tested');
    expect(without.left).toEqual([]);
  });

  test.each([
    ['the image cannot be downloaded', { break: 'create claude' }, 'the image could not be downloaded'],
    ['nobody is signed in to Claude', { claudeSignIn: false }, 'Nobody is signed in to Claude'],
    ['a default of sandboxes does not hold', { settings: { 'telemetry.disabled': false } }, 'telemetry'],
    ['sbx does not run', { service: 'unavailable' }, 'not reachable'],
  ] as [string, SbxStandIn, string][])('are skipped, with the reason, when %s', async (_, options, reason) => {
    const { report, left } = await runWith(options);
    expect(report).toMatchObject({ ok: true, checks: OF_A_TICKET.map(name => ({ name, ok: true, skipped: expect.stringContaining(reason) })) });
    expect(left).toEqual([]);
  });

  test('do not begin before the other sandbox is gone', async () => {
    const sbx = standInSbx({ break: 'rm' });
    const report = await runSmokeTest({ ...releaseWith(), sbx: sbx.program });
    expect(failed(report)).toEqual(['sandbox removed']);
    expect(report.checks.slice(-2).map(({ skipped }) => skipped)).toEqual(Array(2).fill('The sandbox of the earlier checks could not be removed.'));
  });
});

test('every check has a name of its own and a time limit', () => {
  expect(new Set(SMOKE_CHECKS.map(check => check.name)).size).toBe(SMOKE_CHECKS.length);
  for (const check of SMOKE_CHECKS) expect(check.timeoutMs).toBeGreaterThan(0);
});

test('the limit for the whole test is above those of all checks, and of making, checking and removing a sandbox', () => {
  const checks = SMOKE_CHECKS.reduce((sum, check) => sum + check.timeoutMs, 0);
  const sandbox = 120_000 + 4 * 30_000;
  expect(SMOKE_TEST_TIMEOUT_MS).toBeGreaterThan(checks + sandbox);
});

test('the example in docs/smoke-test.md works as written', async () => {
  const root = join(import.meta.dir, '..');
  const code = /```ts\n([\s\S]*?)```/.exec(readFileSync(join(root, 'docs', 'smoke-test.md'), 'utf8'))?.[1];
  const file = join(tempDir(), 'example.ts');
  writeFileSync(file, code!.replace('../src/', `${root}/src/`));
  const { example } = (await import(file)) as { example: SmokeCheck };
  expect(await runSmokeTest(releaseWith(), [example])).toMatchObject({ ok: true, checks: [{ name: 'run list', ok: true }] });
});
