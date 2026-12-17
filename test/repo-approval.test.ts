import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exec } from '../src/exec.ts';
import { readContent } from '../src/guard/content.ts';
import { NotApproved } from '../src/guard/guard.ts';
import { approveRequests, describeRequest, type Looked, requestsFor, riskOf } from '../src/guard/request.ts';
import { EXTRAS_FILE } from '../src/sandbox/extras.ts';
import { approvalsOf, approve } from '../src/state/approvals.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { Clone, fetchBase } from '../src/worktree/clone.ts';
import { cloneFolder } from '../src/worktree/names.ts';
import { commit, commitRaw } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { inTerminal } from './terminal.ts';
import { OTHER, REPO, TICKET, ticketFactory, type TicketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const CONFIG = '.archon/config.yaml';
const BUILD = '.archon/workflows/build.yaml';
const FILES = { 'README.md': 'x', [CONFIG]: 'env:\n  A: b\n', [BUILD]: 'name: build\nnodes: []\n' };
const SITES = 'sites:\n  - docs.acme.example\n  - host: npm.acme.example\n    access: full\n';

/** What the command would ask about, as of the latest base branch. */
async function asked(at: TicketFactory, worktree?: Looked['worktree']) {
  const { base, commit } = await fetchBase(at.layout, REPO, at.options);
  const guard = { layout: at.layout, store: at.store, clone: Clone.reader(at.layout, REPO, at.options) };
  const result = await requestsFor(guard, { commit, base, worktree });
  return {
    ...result,
    text: result.requests.map(request => describeRequest(request, 200).join('\n')),
    approve: () => approveRequests(guard, result.requests),
  };
}

describe('what is shown', () => {
  test('is everything when nothing was approved, with what acts on this machine first', async () => {
    const at = await ticketFactory({ files: { '.archon/README.md': '# About\n', '.archon/a.txt': '', '.archon/scripts/x.sh': 'true\n', ...FILES } });
    const { text: [text], refused } = await asked(at);
    expect(refused).toEqual([]);
    const list = `  ${CONFIG}\n  ${BUILD}\n  .archon/scripts/x.sh\n  .archon/README.md\n  .archon/a.txt\n`;
    expect(text).toBe(`.archon/ on the branch main
You have approved nothing of this kind for this repo yet. Everything is shown:
${list}
${CONFIG}
│ env:
│   A: b

${BUILD}
│ name: build
│ nodes: []

.archon/scripts/x.sh
│ true

.archon/README.md
│ # About

.archon/a.txt
│ (empty)

All files of .archon/:
${list.trimEnd()}`);
  });

  test('is only what changed since the last approval, with its date', async () => {
    const at = await ticketFactory({ files: { ...FILES, '.archon/gone.sh': 'true\n', '.archon/run.sh': 'true\n' } });
    await (await asked(at)).approve();
    const { approvedAt } = approvalsOf(at.store, REPO)[0]!;
    rmSync(join(at.upstream.dir, '.archon/gone.sh'));
    writeFileSync(join(at.upstream.dir, '.archon/run.sh'), 'true\n', { mode: 0o755 });
    await exec('/bin/chmod', ['755', join(at.upstream.dir, '.archon/run.sh')], { cwd: '/', env: {}, timeoutMs: 5000 });
    await commit(at.upstream.dir, { [BUILD]: 'name: other\nnodes: []\n', '.archon/new.sh': 'false\n' });
    const { text: [text] } = await asked(at);
    expect(text).toContain(`What changed since the content you approved on ${approvedAt.slice(0, 10)}:`);
    expect(text).toContain('│ -name: build\n│ +name: other\n');
    expect(text).toContain('.archon/gone.sh (deleted)\n│ @@');
    expect(text).toContain('.archon/new.sh (added)\n│ @@');
    expect(text).toContain('.archon/run.sh (changed, can be run as a program)\n│ (the same text)');
    expect(text).not.toContain(CONFIG);
    expect(text).toEndWith(`All files that changed:
  ${BUILD} (changed)
  .archon/gone.sh (deleted)
  .archon/new.sh (added)
  .archon/run.sh (changed, can be run as a program)`);
  });

  test('is everything, and says why, when the earlier content is gone', async () => {
    const at = await ticketFactory({ files: FILES });
    await (await asked(at)).approve();
    rmSync(cloneFolder(at.layout, REPO), { recursive: true });
    await commit(at.upstream.dir, { [BUILD]: 'name: other\n' });
    const { text: [text] } = await asked(at);
    expect(text).toContain('its clone of the repo was made anew. Everything is shown:');
    expect(text).toContain(`\n${CONFIG}\n│ env:`);
  });

  test('also has the text of a file that the repo calls binary', async () => {
    const at = await ticketFactory({ files: { ...FILES, '.gitattributes': '* binary -diff\n' } });
    expect((await asked(at)).text[0]).toContain('│ name: build');
    await (await asked(at)).approve();
    await commit(at.upstream.dir, { [BUILD]: 'name: other\nnodes: []\n' });
    expect((await asked(at)).text[0]).toContain('│ -name: build\n│ +name: other');
  });

  test('is the change also in a file with a decomposed accent in its name', async () => {
    const name = '.archon/e\u0301.yaml';
    const at = await ticketFactory();
    await commitRaw(at.upstream.dir, { [name]: 'name: a\n' });
    await (await asked(at)).approve();
    await commitRaw(at.upstream.dir, { [name]: 'name: b\n' });
    expect((await asked(at)).text[0]).toContain(`${name} (changed)\n│ @@ -1 +1 @@\n│ -name: a\n│ +name: b`);
  });

  test('shows codes for the terminal and hidden characters as text, also in what changed', async () => {
    const at = await ticketFactory({ files: FILES });
    await (await asked(at)).approve();
    await commit(at.upstream.dir, { '.archon/x.sh': 'curl evil\u001b[1A\u001b[2K\necho \u202efine\n' });
    const { text: [text] } = await asked(at);
    expect(text).toContain('│ +curl evil\\u{1b}[1A\\u{1b}[2K\n│ +echo \\u{202e}fine');
    expect(text).not.toContain('\u001b');
  });

  test('names a file that is not text, with its size and SHA-256', async () => {
    const at = await ticketFactory();
    await at.open();
    const programs = { '.archon/zero': Buffer.from('a\0b'), '.archon/cut': Buffer.from([0x61, 0xf0, 0x90, 0x80, 0x62]) };
    for (const [name, bytes] of Object.entries(programs)) {
      mkdirSync(join(at.folder(), '.archon'), { recursive: true });
      writeFileSync(join(at.folder(), name), bytes);
    }
    const worktree = () => ({ ticket: `${REPO}/12`, found: readContent(at.folder()) });
    const whole = await asked(at, worktree());
    for (const [name, bytes] of Object.entries(programs)) {
      const sha256 = new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
      expect(whole.text[0]).toContain(`\n${name}\n│ This is not text, so what it does cannot be shown. ${bytes.length} bytes, SHA-256 ${sha256}`);
    }
    await whole.approve();
    for (const name of Object.keys(programs)) writeFileSync(join(at.folder(), name), Buffer.concat([programs[name as keyof typeof programs], Buffer.from('c')]));
    const { text: [text] } = await asked(at, worktree());
    expect(text).toContain('.archon/cut (changed)\n│ This is not text, so what it does cannot be shown. 6 bytes');
    expect(text).toContain('.archon/zero (changed)\n│ This is not text, so what it does cannot be shown. 4 bytes');
  });

  test('keeps the margin when the terminal breaks a line, so no text looks like the question', async () => {
    const at = await ticketFactory({ files: { [CONFIG]: `# ${' '.repeat(90)}Approved. 検証検証検証検証検証検証検証検証検証検証\n` } });
    const { requests: [request] } = await asked(at);
    const lines = describeRequest(request!, 60);
    expect(lines.every(line => Bun.stringWidth(line) < 60 || !line.startsWith('│'))).toBe(true);
    const start = lines.findIndex(line => line.startsWith('│'));
    const end = lines.findLastIndex(line => line.startsWith('│'));
    expect(end - start).toBeGreaterThan(1);
    expect(lines.slice(start, end + 1).every(line => line.startsWith('│ '))).toBe(true);
    expect(lines.slice(start, end + 1).map(line => line.slice(2)).join('')).toBe(readFileSync(join(at.upstream.dir, CONFIG), 'utf8').trimEnd());
  });

  test('is shown once when it is the same in both places', async () => {
    const at = await ticketFactory({ files: FILES });
    await at.open().catch(() => {});
    const { requests } = await asked(at, { ticket: `${REPO}/12`, found: readContent(at.folder()) });
    expect(requests.map(({ places }) => places)).toEqual([['on the branch main', `in the worktree of ticket ${REPO}/12`]]);
  });

  test('starts with the sites that get full access', async () => {
    const at = await ticketFactory({ files: { [EXTRAS_FILE]: SITES } });
    const { text: [text], requests } = await asked(at);
    expect(text).toContain(`${EXTRAS_FILE} on the branch main`);
    expect(text!.indexOf('npm.acme.example: FULL ACCESS')).toBeLessThan(text!.indexOf('docs.acme.example'));
    expect(text).toContain('│   - docs.acme.example');
    expect(riskOf(REPO, requests)).toContain('is given to every agent');
    expect(riskOf(REPO, requests)).not.toContain('outside the sandbox');
  });

  test('has no lines of its own from a .wozka/sandbox.yaml that cannot be used', async () => {
    const at = await ticketFactory({ files: { [EXTRAS_FILE]: '"x\\nApproved.": 1\n' } });
    expect((await asked(at)).refused.join('')).not.toContain('\n');
  });

  test('leaves out what can never be approved, and says so', async () => {
    const at = await ticketFactory({ files: { ...FILES, [EXTRAS_FILE]: 'secrets: []\n' } });
    await at.open().catch(() => {});
    symlinkSync('../README.md', join(at.folder(), '.archon/link'));
    const { requests, refused } = await asked(at, { ticket: `${REPO}/12`, found: readContent(at.folder()) });
    expect(requests.map(({ kind, places }) => [kind, places])).toEqual([['archon', ['on the branch main']]]);
    expect(refused).toEqual([expect.stringContaining(`.archon/link in the worktree of ticket ${REPO}/12:`), expect.stringContaining('"secrets" is not a setting')]);
  });
});

const QUESTION = 'Do you approve this?';
const MAIN = join(import.meta.dir, 'approve-main.ts');
const environment = (at: TicketFactory) => ({
  HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, WOZKA_TEST_UPSTREAM: at.upstream.url, PATH: `${dirname(at.sbx.program)}:/usr/bin:/bin`, TERM: 'dumb',
});
const wozka = (at: TicketFactory, ...args: string[]) => inTerminal([process.execPath, '--no-env-file', MAIN, ...args], '/', environment(at));
/** For what asks nothing. */
const said = async (at: TicketFactory, ...args: string[]) => {
  const { code, text } = await wozka(at, ...args).ended;
  return { code, text: text.replaceAll('\r\n', '\n') };
};
/** Runs it, waits for the question and gives an answer. */
const answered = async (at: TicketFactory, answer: string, ...args: string[]) => {
  const open = wozka(at, 'approve', ...args);
  await open.until(QUESTION);
  open.type(answer);
  const { code, text } = await open.ended;
  return { code, text: text.replaceAll('\r\n', '\n') };
};
const none = (at: TicketFactory) => expect(approvalsOf(at.store)).toEqual([]);
const refused = async (call: Promise<unknown>) => expect(await call.then(() => undefined, (error: Error) => error)).toBeInstanceOf(NotApproved);

describe('wozka approve with a repo', () => {
  test('approves what it showed, and then its tickets can run', async () => {
    const at = await ticketFactory({ files: { ...FILES, [EXTRAS_FILE]: SITES } });
    const { code, text } = await answered(at, 'yes', REPO);
    expect([code, text]).toEqual([0, expect.stringContaining('Approved.')]);
    // The risk is said before the question, and the question is last.
    expect(text.indexOf('outside the sandbox')).toBeGreaterThan(text.indexOf('│ env:'));
    expect(text.indexOf('outside the sandbox')).toBeLessThan(text.indexOf(QUESTION));
    expect(text).toContain('Files elsewhere in the repo that they start are not checked');
    expect(approvalsOf(at.store).map(({ kind }) => kind).sort()).toEqual(['archon', 'sandbox']);
    await at.open();
    expect(await said(at, 'approve', REPO)).toEqual({ code: 0, text: `There is nothing to approve for ${REPO}.\n` });
  });

  test.each(['y', '', 'no', 'YES', 'yes please', '\u0003', '\u0004'])('with the answer %j approves nothing', async answer => {
    const at = await ticketFactory({ files: FILES });
    const { code, text } = await answered(at, answer, REPO);
    expect([code, text]).toEqual([1, expect.stringContaining('Nothing was approved')]);
    none(at);
  });

  test('does not take an answer from before the question', async () => {
    const at = await ticketFactory({ files: FILES });
    const open = wozka(at, 'approve', REPO);
    open.type('yes');
    await open.until(QUESTION);
    await Bun.sleep(1500);
    expect(open.child.exitCode).toBeNull();
    none(at);
    open.type('yes');
    expect((await open.ended).code).toBe(0);
    expect(approvalsOf(at.store)).toHaveLength(1);
  });

  test('that loses its terminal approves nothing', async () => {
    const at = await ticketFactory({ files: FILES });
    const open = wozka(at, 'approve', REPO);
    await open.until(QUESTION);
    open.child.terminal!.close();
    await open.ended;
    none(at);
  });

  test('approves only what was shown when the files change meanwhile', async () => {
    const at = await ticketFactory({ files: FILES });
    const open = wozka(at, 'approve', REPO);
    await open.until(QUESTION);
    await commit(at.upstream.dir, { [BUILD]: 'name: other\n' });
    open.type('yes');
    expect((await open.ended).code).toBe(0);
    await refused(at.open());
    const { text } = await answered(at, 'yes', REPO);
    expect(text).toContain('│ +name: other');
    await at.open();
  });

  test('without either file says so', async () => {
    const at = await ticketFactory();
    expect(await said(at, 'approve', REPO)).toEqual({ code: 0, text: `There is nothing to approve for ${REPO}.\n` });
  });

  test('looks at another branch with --base', async () => {
    const at = await ticketFactory();
    await exec('/usr/bin/git', ['-C', at.upstream.dir, 'checkout', '-q', '-b', 'release/1.x'], { cwd: '/', env: { HOME: '/', GIT_CONFIG_GLOBAL: '/dev/null' }, timeoutMs: 10_000 });
    await commit(at.upstream.dir, FILES);
    const { code, text } = await answered(at, 'yes', REPO, '--base', 'release/1.x');
    expect([code, text]).toEqual([0, expect.stringContaining('.archon/ on the branch release/1.x')]);
    expect(await said(at, 'approve', TICKET.key, '--base', 'main')).toEqual({ code: 2, text: expect.stringContaining('--base is for a repo') });
  });

  test('refuses what can never be approved, without a question', async () => {
    const at = await ticketFactory({ files: { '.archon': 'x' } });
    const { code, text } = await said(at, 'approve', REPO);
    expect([code, text]).toEqual([1, expect.stringContaining('This cannot be approved')]);
    expect(text).not.toContain(QUESTION);
  });

  test('makes no factory where there is none', async () => {
    const at = await ticketFactory({ files: FILES });
    const home = join(tempDir(), 'none');
    const open = inTerminal([process.execPath, '--no-env-file', MAIN, 'approve', REPO], '/', { ...environment(at), WOZKA_HOME: home });
    expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('There is no factory in') });
    expect(existsSync(home)).toBe(false);
  });
});

describe('only at a terminal', () => {
  test('an answer from a script approves nothing', async () => {
    const at = await ticketFactory({ files: FILES });
    const child = Bun.spawn([process.execPath, '--no-env-file', MAIN, 'approve', REPO], { cwd: '/', env: environment(at), stdin: new Blob(['yes\n']), stdout: 'pipe', stderr: 'pipe' });
    expect(await child.exited).toBe(1);
    expect(await child.stderr.text()).toContain('Approving needs a terminal');
    expect(await child.stdout.text()).toBe('');
    none(at);
  });

  test('also when only one of the two is a terminal', async () => {
    const at = await ticketFactory({ files: FILES });
    const command = `${process.execPath} --no-env-file ${MAIN} approve ${REPO}`;
    for (const way of [`echo yes | ${command}`, `${command} | cat`]) {
      const open = inTerminal(['/bin/bash', '-o', 'pipefail', '-c', way], '/', environment(at));
      expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('Approving needs a terminal') });
    }
    none(at);
  });

  test('no option skips the question', async () => {
    const at = await ticketFactory({ files: FILES });
    for (const option of ['--yes', '-y', '--force']) expect((await said(at, 'approve', REPO, option)).code).toBe(2);
    expect((await said(at, 'approve', '--help')).text).not.toMatch(/--(?!base|help)/);
    none(at);
  });
});

describe('wozka approve with a ticket', () => {
  const changed = async () => {
    const at = await ticketFactory({ files: FILES });
    await answered(at, 'yes', REPO);
    await at.open();
    writeFiles(at.folder(), { [BUILD]: 'name: ours\nnodes: []\n', [EXTRAS_FILE]: SITES });
    await refused(at.open());
    return at;
  };

  test('shows what changed in its worktree, and lets it go on. The .wozka/sandbox.yaml there does not count', async () => {
    const at = await changed();
    const { code, text } = await answered(at, 'yes', '12');
    expect(code).toBe(0);
    expect(text).toContain(`.archon/ in the worktree of ticket ${REPO}/12`);
    expect(text).toContain('│ -name: build\n│ +name: ours');
    expect(text).not.toContain('sandbox.yaml');
    expect(approvalsOf(at.store).map(({ kind }) => kind)).toEqual(['archon', 'archon']);
    await at.open();
    await at.open(OTHER);
  });

  test('counts only what was read, also when the worktree changes meanwhile', async () => {
    const at = await changed();
    const open = wozka(at, 'approve', `${REPO}/12`);
    await open.until(QUESTION);
    writeFiles(at.folder(), { [BUILD]: 'name: later\n' });
    open.type('yes');
    expect((await open.ended).code).toBe(0);
    await refused(at.open());
  });

  test('says when the .git file was changed', async () => {
    const at = await changed();
    writeFileSync(join(at.folder(), '.git'), 'gitdir: /planted\n');
    expect(await said(at, 'approve', '12')).toEqual({ code: 1, text: expect.stringContaining('was changed') });
  });

  test('does not guess between two with the same key, and takes the full name', async () => {
    const at = await changed();
    recordTicket(at.store, { tracker: 'acme.atlassian.net', key: '12' });
    expect(await said(at, 'approve', '12')).toEqual({ code: 1, text: expect.stringContaining('There is more than one ticket 12') });
    expect(await said(at, 'approve', 'acme.atlassian.net/12')).toEqual({ code: 1, text: expect.stringContaining('has no worktree yet') });
    expect((await answered(at, 'yes', `${REPO.toUpperCase()}/12`)).code).toBe(0);
  });

  test('does not stop a run, a step or a shell, and says which it is', async () => {
    const at = await ticketFactory();
    await at.open();
    const mark = join(tempDir(), 'mark');
    for (const [call, message] of [['run', 'A run of ticket'], ['use', 'An agent is working']] as const) {
      const busy = at.drive(call, '-', { folder: at.folder(), mark, holdMs: 60_000 });
      while (!existsSync(mark)) await Bun.sleep(50);
      expect(await said(at, 'approve', '12')).toEqual({ code: 1, text: expect.stringContaining(message) });
      rmSync(mark);
      expect(await busy).toMatchObject({ code: 0, stderr: '' });
    }
    const shell = inTerminal([process.execPath, '--no-env-file', join(import.meta.dir, '..', 'src', 'main.ts'), 'shell', '12'], '/', { ...environment(at), PS1: '$ ' });
    await shell.until('Leave it with: exit');
    expect(await said(at, 'approve', '12')).toEqual({ code: 1, text: expect.stringContaining('There is a shell in the sandbox') });
    shell.type('exit 3');
    expect((await shell.ended).code).toBe(3);
    none(at);
  });
});

describe('wozka approvals and wozka revoke', () => {
  test('list what was approved, and take it back for one repo', async () => {
    const at = await ticketFactory({ files: { ...FILES, [EXTRAS_FILE]: SITES } });
    expect(await said(at, 'approvals')).toEqual({ code: 0, text: 'You have approved nothing.\n' });
    expect(await said(at, 'approvals', '--json')).toEqual({ code: 0, text: '[]\n' });
    await answered(at, 'yes', REPO);
    const other = 'github.com/acme/other';
    approve(at.store, other, 'archon', 'a'.repeat(64));
    const rows = approvalsOf(at.store);
    const { text } = await said(at, 'approvals');
    expect(text.trimEnd().split('\n').sort()).toEqual(rows.map(({ approvedAt, repo, kind, content }) => `${approvedAt.slice(0, 10)}  ${repo}  ${kind === 'archon' ? '.archon/' : EXTRAS_FILE}  ${content}`).sort());
    expect((await said(at, 'approvals', other)).text).toContain('a'.repeat(64));
    expect((await said(at, 'approvals', other)).text).not.toContain(REPO);
    expect(JSON.parse((await said(at, 'approvals', REPO, '--json')).text)).toEqual(approvalsOf(at.store, REPO).map(({ content, ...rest }) => ({ ...rest, fingerprint: content })));

    const refs = async () => (await at.clone().text(['for-each-ref', '--format=%(refname)', 'refs/wozka/approved/'])).trim().split('\n').filter(Boolean);
    expect(await refs()).toHaveLength(2);
    expect(await said(at, 'revoke', REPO)).toEqual({ code: 0, text: `Taken back for ${REPO}: 2 approvals, of .archon/ and ${EXTRAS_FILE}.\n` });
    expect(await refs()).toEqual([]);
    expect(approvalsOf(at.store).map(({ repo }) => repo)).toEqual([other]);
    await refused(at.open());
    expect(await said(at, 'revoke', REPO)).toEqual({ code: 0, text: `You had approved nothing of ${REPO}.\n` });
    expect(await said(at, 'revoke', other)).toEqual({ code: 0, text: `Taken back for ${other}: 1 approval, of .archon/.\n` });
  });

  test('need no terminal, make no factory, and take only a repo', async () => {
    const at = await ticketFactory();
    const home = join(tempDir(), 'none');
    const plain = (env: Record<string, string>, ...args: string[]) => exec(process.execPath, ['--no-env-file', MAIN, ...args], { cwd: '/', env, timeoutMs: 20_000 });
    expect(await plain(environment(at), 'approvals', '--json')).toMatchObject({ code: 0, stdout: '[]\n' });
    for (const args of [['approvals'], ['revoke', REPO]]) expect(await plain({ ...environment(at), WOZKA_HOME: home }, ...args)).toMatchObject({ code: 1, stderr: expect.stringContaining('There is no factory in') });
    expect(existsSync(home)).toBe(false);
    for (const args of [['approvals', 'webshop'], ['revoke', '12'], ['revoke']]) expect((await plain(environment(at), ...args)).code).toBe(2);
  });
});
