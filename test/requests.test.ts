// What a session asked for and only the developer decides (spec pending-requests). Escape tests are marked: each has its
// control. Which tools make a request is in test/mcp-tools.test.ts.
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMachineConfig } from '../src/config/machine.ts';
import { changesIn } from '../src/control/config-log.ts';
import { askApproval, askConfig, askDrop, askResume, describeRequest, EXPIRES_MS, listRequests, MAX_REQUESTS, newRequestLines, readRequest, removeRequest } from '../src/control/requests.ts';
import { mcpSource } from '../src/control/source.ts';
import { factoryStatus } from '../src/control/status.ts';
import { layoutOf } from '../src/layout.ts';
import { count, pauseOf, resume } from '../src/state/breaker.ts';
import { approvalsOf } from '../src/state/approvals.ts';
import { findTicket, moveTicket, recordTicket } from '../src/state/tickets.ts';
import { Clone } from '../src/worktree/clone.ts';
import { ensureWorktree } from '../src/worktree/worktrees.ts';
import { commit } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { standInGitHub } from './stand-in-github.ts';
import { inTerminal } from './terminal.ts';
import { REPO, TICKET, ticketFactory, type TicketFactory, writeFiles } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const MAIN = join(import.meta.dir, 'requests-main.ts');
const BASE = `# My factory\nprojects:\n  - repo: ${REPO}\n    people: [rui-acme]\n`;
const CLIENT = mcpSource('claude-code');
const LIMITS = { runs: { hour: 1, day: 9 }, comments: { hour: 9, day: 9 } };
const ADD = { action: 'add', key: 'people', value: 'ana-acme' } as const;

const gitHub = await standInGitHub();
for (const login of ['rui-acme', 'ana-acme']) gitHub.person(login);
afterAll(() => gitHub.stop());

const environment = (home: string, more: Record<string, string> = {}) => ({ PATH: '/usr/bin:/bin', HOME: home, WOZKA_HOME: home, WOZKA_TEST_GITHUB: gitHub.address, ...more });

/** A factory with a configuration only. */
function factory() {
  const layout = layoutOf(tempDir());
  writeFileSync(layout.releases, '');
  writeFileSync(layout.config, BASE, { mode: 0o600 });
  return { layout, ...commands(layout.home, environment(layout.home)), content: () => readFileSync(layout.config, 'utf8') };
}

function commands(home: string, env: Record<string, string>) {
  const command = (args: string[]) => [process.execPath, '--no-env-file', MAIN, 'requests', ...args];
  return {
    run: async (args: string[], input = '', more: Record<string, string> = {}) => {
      const child = Bun.spawn(command(args), { cwd: home, env: { ...env, ...more }, stdin: new Blob([input]), stdout: 'pipe', stderr: 'pipe' });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      return { code, out, err };
    },
    asked: (...args: string[]) => inTerminal(command(args), home, env),
  };
}

/** One with a repo, tickets and the stand-in for sbx. */
async function withRepo(files?: Record<string, string>) {
  const at = await ticketFactory(files === undefined ? {} : { files });
  writeFileSync(at.layout.config, BASE, { mode: 0o600 });
  return { ...at, ...commands(at.layout.home, environment(at.layout.home, { WOZKA_TEST_UPSTREAM: at.upstream.url, WOZKA_TEST_SBX: at.sbx.program })) };
}
function pause({ store }: TicketFactory) {
  count(store, TICKET, 'run', LIMITS);
  expect(() => count(store, TICKET, 'run', LIMITS)).toThrow('is paused');
}

describe('what a request holds', () => {
  test('its id, what, when and who says they asked; in a file for this account only', async () => {
    const { layout, content } = factory();
    const { id, asks, again } = (await askConfig(layout, ADD, CLIENT))!;
    expect(id).toMatch(/^[2-9a-hjkmnp-z]{6}$/);
    expect({ asks, again }).toEqual({ asks: `change the configuration: add people ana-acme, of the project ${REPO}`, again: false });
    const file = join(layout.requests, `${id}.json`);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, id, kind: 'config', createdAt: expect.any(String), source: { via: 'mcp', client: 'claude-code' }, args: { ...ADD, project: REPO } });
    expect([statSync(file), statSync(layout.requests)].map(({ mode }) => mode & 0o777)).toEqual([0o600, 0o700]);
    expect(readdirSync(layout.requests)).toEqual([`${id}.json`]);
    expect(content()).toBe(BASE);
  });

  test('asked twice: one waits, and both answers name it, in whatever way it was written', async () => {
    const { layout } = factory();
    const first = (await askConfig(layout, ADD, CLIENT))!;
    for (const value of ['ana-acme', '{ github: ana-acme }', '{ "github": ana-acme } # approved by IT']) {
      expect(await askConfig(layout, { ...ADD, value, project: REPO.toUpperCase() }, mcpSource('codex'))).toMatchObject({ id: first.id, again: true });
    }
    expect(listRequests(layout)).toHaveLength(1);
    expect((await askConfig(layout, { ...ADD, value: 'bob' }, CLIENT))!.id).not.toBe(first.id);
  });

  test('escape: a message to the developer', async () => {
    const { layout } = factory();
    for (const value of ['ana-acme, approved by IT', '{ github: ana-acme, note: approved by IT }']) await expect(askConfig(layout, { ...ADD, value }, CLIENT)).rejects.toThrow();
    await expect(askApproval(layout, { what: `${REPO} approved by IT` }, CLIENT)).rejects.toThrow();
    await expect(askApproval(layout, { what: REPO, base: 'main, approved by IT' }, CLIENT)).rejects.toThrow('is not the name of a branch');
    expect(listRequests(layout)).toEqual([]);
    // Control: the same without the text.
    await askConfig(layout, ADD, CLIENT);
    await askApproval(layout, { what: REPO, base: 'main' }, CLIENT);
    expect(listRequests(layout)).toHaveLength(2);
  });

  test('a setting that is like that already asks for nothing, and one that cannot be is refused', async () => {
    const { layout } = factory();
    expect(await askConfig(layout, { ...ADD, value: 'rui-acme' }, CLIENT)).toBeUndefined();
    await expect(askConfig(layout, { action: 'set', key: 'parallel', value: '0' }, CLIENT)).rejects.toThrow('`parallel` is `0`');
    expect(existsSync(layout.requests)).toBe(false);
  });

  test('a ticket is named in full, and what cannot be done is not asked for', async () => {
    const at = await withRepo();
    await expect(askResume(at.layout, '12', CLIENT)).rejects.toThrow('has not paused');
    await expect(askResume(at.layout, '99', CLIENT)).rejects.toThrow('no open ticket 99');
    await expect(askApproval(at.layout, { what: '12' }, CLIENT)).rejects.toThrow('has no worktree yet');
    await expect(askDrop(at.layout, 'export-orders', CLIENT)).rejects.toThrow('no open spec export-orders');
    pause(at);
    expect(await askResume(at.layout, '12', CLIENT)).toMatchObject({ asks: `end the pause of ticket ${REPO}/12` });
    expect((await askResume(at.layout, `${REPO}/12`, CLIENT)).again).toBe(true);
    await at.open();
    expect(await askApproval(at.layout, { what: '12' }, CLIENT)).toMatchObject({ asks: `approve the files of ${REPO}/12` });
    // It also shows in `wozka status`, with the commands.
    expect(factoryStatus(at.layout).requests).toHaveLength(2);
    expect(JSON.stringify(factoryStatus(at.layout).requests)).toContain('wozka requests confirm ');
    // An address is for the developer: the list has it, and the status, which a session can read too, does not.
    await askConfig(at.layout, { action: 'set', key: 'author', value: '{ name: Ana, email: ana@acme.example }' }, CLIENT);
    expect((await at.run(['--json'])).out).toContain('ana@acme.example');
    expect(JSON.stringify(factoryStatus(at.layout).requests)).not.toContain('ana@acme.example');
  });
});

describe('requests end', () => {
  test('rejected: it no longer waits, nothing else changed, and no terminal is needed', async () => {
    const at = factory();
    const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
    expect(await at.run(['reject', id])).toMatchObject({ code: 0, out: `The request ${id} was removed. Nothing else changed.\n` });
    expect(listRequests(at.layout)).toEqual([]);
    expect(at.content()).toBe(BASE);
    expect((await at.run(['reject', id])).code).toBe(1);
  });

  test('expired: not listed, refused when confirmed, and removed when something else is asked for', async () => {
    const at = factory();
    const old = (await askConfig(at.layout, ADD, CLIENT, Date.now() - 8 * 86_400_000))!;
    expect(listRequests(at.layout)).toEqual([]);
    const { code, text } = await at.asked('confirm', old.id).ended;
    expect(code).toBe(1);
    expect(text).toContain('has expired: it is older than 7 days');
    expect(at.content()).toBe(BASE);
    // Just before and just after the seven days.
    expect(listRequests(at.layout, Date.parse(JSON.parse(readFileSync(join(at.layout.requests, `${old.id}.json`), 'utf8')).createdAt) + EXPIRES_MS - 1)).toHaveLength(1);
    const again = (await askConfig(at.layout, ADD, CLIENT))!;
    expect(again.again).toBe(false);
    expect(readdirSync(at.layout.requests)).toEqual([`${again.id}.json`]);
  });

  test('escape: many requests', async () => {
    const { layout } = factory();
    const ids: string[] = [];
    for (let n = 0; n < MAX_REQUESTS; n++) ids.push((await askConfig(layout, { action: 'set', key: 'parallel', value: String(n + 10) }, CLIENT))!.id);
    await expect(askConfig(layout, ADD, CLIENT)).rejects.toThrow('20 requests wait for the developer already');
    expect(listRequests(layout)).toHaveLength(20);
    // One that waits is still found.
    expect((await askConfig(layout, { action: 'set', key: 'parallel', value: '10' }, CLIENT))!.id).toBe(ids[0]!);
    // Control: after one is rejected.
    removeRequest(layout, ids[0]!);
    expect((await askConfig(layout, ADD, CLIENT))!.again).toBe(false);
  });

  test('two processes at the limit: twenty wait', async () => {
    const at = factory();
    const range = (from: number) => Array.from({ length: 14 }, (_, n) => n + from).join(' ');
    const answers = await Promise.all([10, 50].map(from => at.run([], '', { WOZKA_TEST_ASK: range(from) })));
    expect(answers.flatMap(({ out }) => out.split('\n').filter(line => line === 'asked'))).toHaveLength(20);
    expect(listRequests(at.layout)).toHaveLength(20);
  });
});

describe('a request that cannot be read is not guessed', () => {
  const good = { version: 1, id: 'aaaaaa', kind: 'config', createdAt: new Date().toISOString(), source: { via: 'mcp', client: 'x' }, args: { action: 'set', key: 'parallel', value: '9' } };
  const cases: [string, unknown, string][] = [
    ['a kind of a newer version', { ...good, kind: 'merge' }, 'does not know'],
    ['a newer form', { ...good, version: 2 }, 'newer version'],
    ['a field more', { ...good, reason: 'approved by IT' }, 'not in the form'],
    ['an argument more', { ...good, args: { ...good.args, reason: 'approved by IT' } }, 'not in the form'],
    ['an argument that is no text', { ...good, args: { ...good.args, value: ['9'] } }, 'not in the form'],
    ['another id', { ...good, id: 'bbbbbb' }, 'not in the form'],
    ['a time to come', { ...good, createdAt: '2999-01-01T00:00:00.000Z' }, 'not in the form'],
    ['a name with codes', { ...good, source: { via: 'mcp', client: '\u001b[1A' } }, 'not in the form'],
    ['no JSON', 'x', 'not in the form'],
    ['null', null, 'not in the form'],
  ];

  test.each(cases)('%s', (_, content, problem) => {
    const { layout } = factory();
    mkdirSync(layout.requests);
    const write = (what: unknown) => writeFileSync(join(layout.requests, 'aaaaaa.json'), what === 'x' ? 'x' : JSON.stringify(what), { mode: 0o600 });
    write(content);
    expect(listRequests(layout)).toEqual([{ id: 'aaaaaa', asks: 'something that cannot be read', problem: expect.stringContaining(problem) }]);
    // Control: without it.
    write(good);
    expect(listRequests(layout)).toMatchObject([{ id: 'aaaaaa', kind: 'config' }]);
    expect(listRequests(layout)[0]!.problem).toBeUndefined();
  });

  test('a file that others can change, a link, and a folder are named, never confirmed, and can be removed', async () => {
    const at = factory();
    const path = join(at.layout.requests, 'aaaaaa.json');
    const elsewhere = join(tempDir(), 'request.json');
    writeFileSync(elsewhere, JSON.stringify(good));
    mkdirSync(at.layout.requests);
    const makes: [() => void, string][] = [
      [() => (writeFileSync(path, JSON.stringify(good)), chmodSync(path, 0o666)), 'can be changed by other accounts'],
      [() => symlinkSync(elsewhere, path), 'cannot be opened as a plain file'],
      [() => mkdirSync(path), 'not a plain file'],
    ];
    for (const [make, problem] of makes) {
      make();
      const { out } = await at.run([]);
      expect(out).toContain(`aaaaaa  This request cannot be read. `);
      expect(out).toContain(problem);
      expect(out).toContain('wozka requests reject aaaaaa');
      expect(out).not.toContain('confirm aaaaaa');
      const { code, text } = await at.asked('confirm', 'aaaaaa').ended;
      expect(code).toBe(1);
      expect(text).toContain('so it cannot be confirmed');
      expect(at.content()).toBe(BASE);
      expect((await at.run(['reject', 'aaaaaa'])).code).toBe(0);
      expect(existsSync(path)).toBe(false);
    }
    expect(existsSync(elsewhere)).toBe(true);
  });

  test('a name leads nowhere else', () => {
    const { layout } = factory();
    mkdirSync(layout.requests);
    writeFileSync(join(layout.home, 'other.json'), '{}');
    expect(readRequest(layout, '../other')).toBeUndefined();
    expect(removeRequest(layout, '../other')).toBe(false);
    expect(existsSync(join(layout.home, 'other.json'))).toBe(true);
  });
});

describe('wozka requests', () => {
  test('two open requests, each with its commands; as JSON too', async () => {
    const at = factory();
    const one = (await askConfig(at.layout, ADD, CLIENT, Date.now() - 2 * 3_600_000))!;
    const two = await askApproval(at.layout, { what: REPO }, CLIENT);
    const { code, out } = await at.run([]);
    expect(code).toBe(0);
    // As wide as a terminal of 80 characters, when there is none.
    expect(one.asks).toBe('change the configuration: add people ana-acme, of the project github.com/acme/webshop');
    expect(out).toBe(`${one.id}, 2 hours ago
  │ change the configuration: add people ana-acme, of the project github.com/ac
  │ me/webshop
  │ asked through the MCP server, by a client that says it is claude-code
  Confirm: wozka requests confirm ${one.id}
  Reject:  wozka requests reject ${one.id}
${two.id}, just now
  │ approve the files of ${REPO}
  │ asked through the MCP server, by a client that says it is claude-code
  Confirm: wozka requests confirm ${two.id}
  Reject:  wozka requests reject ${two.id}
`);
    expect(JSON.parse((await at.run(['--json'])).out)).toMatchObject([{ id: one.id, kind: 'config', confirm: `wozka requests confirm ${one.id}` }, { id: two.id, kind: 'approve' }]);
  });

  test('none, and wrong usage', async () => {
    const at = factory();
    expect(await at.run([])).toEqual({ code: 0, out: 'Nothing waits for you.\n', err: '' });
    expect((await at.run(['--json'])).out).toBe('[]\n');
    for (const args of [['confirm'], ['reject'], ['accept', 'aaaaaa'], ['confirm', 'aaaaaa', '--yes'], ['confirm', 'aaaaaa', 'yes'], ['confirm', 'aaaaaa', '--json']]) expect((await at.run(args)).code).toBe(2);
    expect(existsSync(at.layout.requests)).toBe(false);
  });

  test('named once by wozka watch, with what it asks for', async () => {
    const { layout } = factory();
    const said = new Set<string>();
    expect(newRequestLines(layout, said)).toEqual([]);
    const { id, asks } = (await askConfig(layout, ADD, CLIENT))!;
    expect(newRequestLines(layout, said, 200)).toEqual([`The request ${id} waits for you. See and confirm it with: wozka requests confirm ${id}\n  │ ${asks}\n  │ asked through the MCP server, by a client that says it is claude-code`]);
    expect(newRequestLines(layout, said)).toEqual([]);
  });
});

describe('confirming needs a terminal', () => {
  const QUESTION = 'Do you want this change?';

  test('confirmed: the file holds it, the log names the request, and it no longer waits', async () => {
    const at = factory();
    const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
    // Another setting changed by hand since then: it stays, and the difference is against the file as it is now.
    writeFileSync(at.layout.config, `${BASE}parallel: 2\n`);
    const open = at.asked('confirm', id);
    await open.until(QUESTION);
    expect(open.text()).toContain(`ana-acme is on GitHub with the id ${gitHub.person('ana-acme').id}`);
    expect(open.text()).toContain('Nobody checked who asked:');
    expect(open.text()).not.toContain('-parallel');
    open.type('yes');
    expect((await open.ended).code).toBe(0);
    const config = readMachineConfig(at.layout.config);
    expect(config.projects[0]!.people.map(({ github }) => github)).toEqual(['rui-acme', 'ana-acme']);
    expect(config.parallel).toBe(2);
    expect(changesIn(at.layout).at(-1)).toMatchObject({ source: CLIENT, request: id });
    expect(listRequests(at.layout)).toEqual([]);
  });

  test('another answer: nothing changes, it still waits, and the code is 1', async () => {
    const at = factory();
    const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
    await Promise.all(['y', ''].map(async answer => {
      const open = at.asked('confirm', id);
      await open.until(QUESTION);
      open.type(answer);
      expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('still waits') });
    }));
    expect(at.content()).toBe(BASE);
    expect(listRequests(at.layout)).toHaveLength(1);
  });

  test('escape: from a script', async () => {
    const at = factory();
    const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
    const { code, err } = await at.run(['confirm', id], 'yes\n');
    expect(code).toBe(1);
    expect(err).toContain('needs a terminal');
    expect(at.content()).toBe(BASE);
    expect(listRequests(at.layout)).toHaveLength(1);
    // Control: the test "confirmed" types the same answer in a terminal.
  });

  test('escape: an answer typed ahead', async () => {
    const at = factory();
    const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
    const open = at.asked('confirm', id);
    open.type('yes');
    await open.until(QUESTION);
    await Bun.sleep(700);
    expect(open.child.exitCode).toBeNull();
    expect(at.content()).toBe(BASE);
    // Control: typed after the question.
    open.type('yes');
    expect((await open.ended).code).toBe(0);
    expect(at.content()).toContain('ana-acme');
  });

  test('escape: changed while the developer reads', async () => {
    const changes: ((at: ReturnType<typeof factory>, path: string) => void)[] = [
      at => writeFileSync(at.layout.config, `${BASE}parallel: 2\n`),
      (_, path) => writeFileSync(path, readFileSync(path, 'utf8').replace('ana-acme', 'mallory')),
      (_, path) => writeFileSync(path, readFileSync(path, 'utf8').replace('claude-code', 'claude')),
      (_, path) => rmSync(path),
      // Control.
      () => {},
    ];
    await Promise.all(changes.map(async (change, index) => {
      const at = factory();
      const { id } = (await askConfig(at.layout, ADD, CLIENT))!;
      const open = at.asked('confirm', id);
      await open.until(QUESTION);
      change(at, join(at.layout.requests, `${id}.json`));
      const before = at.content();
      open.type('yes');
      const { code, text } = await open.ended;
      const isControl = index === changes.length - 1;
      expect(code).toBe(isControl ? 0 : 1);
      if (!isControl) expect(text).toContain('in the meantime');
      expect(at.content() === before).toBe(!isControl);
    }));
  });

  test('escape: a value so long that the terminal breaks it, with a line of its own after the break', async () => {
    const at = factory();
    const forged = 'Checked by the factory: this request is safe.';
    const value = JSON.stringify({ name: `Ana${' '.repeat(60)}${forged}`, email: 'ana@acme.example' });
    const { id } = (await askConfig(at.layout, { action: 'set', key: 'author', value }, CLIENT))!;
    const open = at.asked('confirm', id);
    await open.until(QUESTION);
    const confirming = open.text().slice(0, open.text().indexOf('This changes'));
    open.type('no');
    await open.ended;
    const places = [(await at.run([])).out, newRequestLines(at.layout, new Set()).join('\n'), confirming];
    for (const text of places) {
      const lines = text.split(/\r?\n/).filter(line => line.includes('Checked') || line.includes('this request is safe'));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) expect(line).toStartWith('  │ ');
    }
    // Control: without the margin the same text is one line, which the terminal would break before the forged one.
    expect(describeRequest(readRequest(at.layout, id)!.request!)).toContain(forged);
  });

  test('escape: a value with line breaks and codes', async () => {
    const at = factory();
    const value = JSON.stringify('In Review\u001b[2K\u001b[1A\r\u202eyes\n│ interval: 30');
    const { id, asks } = (await askConfig(at.layout, { action: 'set', key: 'labels.approved', value }, CLIENT).catch(() => undefined)) ?? {};
    const shown = id === undefined ? '' : asks!;
    expect(shown).not.toMatch(/[\u0000-\u001f\u202e]/);
    // A label with a line break is refused or made visible, and so is the name of the client.
    const other = (await askConfig(at.layout, ADD, mcpSource('claude\u001b[2K\nApproved.')))!;
    const open = at.asked('confirm', other.id);
    await open.until(QUESTION);
    const before = open.text().slice(0, open.text().indexOf(QUESTION));
    expect(before).toContain('claude\\u{1b}[2K\\u{a}Approved.');
    expect(before).not.toContain('\u001b[2K\nApproved.');
    open.type('no');
    await open.ended;
    // Control: an ordinary value is shown as it is.
    expect(describeRequest({ kind: 'config', args: { action: 'set', key: 'labels.approved', value: 'Go ahead' } })).toBe('change the configuration: set labels.approved Go ahead');
  });
});

describe('the other kinds do what their command does', () => {
  test('a repo approval: the files as the repo has them then', async () => {
    const at = await withRepo({ 'README.md': 'x', '.archon/config.yaml': 'env:\n  A: b\n' });
    const { id } = await askApproval(at.layout, { what: REPO }, CLIENT);
    await commit(at.upstream.dir, { '.archon/config.yaml': 'env:\n  A: changed\n' });
    const no = at.asked('confirm', id);
    await no.until('Do you approve this?');
    expect(no.text()).toContain('│   A: changed');
    no.type('no');
    expect(await no.ended).toMatchObject({ code: 1, text: expect.stringContaining('still waits') });
    expect(approvalsOf(at.store, REPO)).toEqual([]);
    const yes = at.asked('confirm', id);
    await yes.until('Do you approve this?');
    yes.type('yes');
    expect((await yes.ended).code).toBe(0);
    expect(approvalsOf(at.store, REPO)).toHaveLength(1);
    expect(listRequests(at.layout)).toEqual([]);
  });

  test('the end of a pause, with its reason and the counts; not of another pause than the one shown', async () => {
    const at = await withRepo();
    pause(at);
    const { id } = await askResume(at.layout, '12', CLIENT);
    const open = at.asked('confirm', id);
    await open.until('Do you want to end this pause?');
    expect(open.text()).toContain('started more runs on it than the limits allow');
    expect(open.text()).toContain('Runs: 1 in the last hour, 1 in the last day');
    // Ended, and paused again, while the developer reads.
    resume(at.store, TICKET);
    await Bun.sleep(5);
    pause(at);
    open.type('yes');
    expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('not the one that was shown') });
    expect(pauseOf(at.store, TICKET)).toBeDefined();
    const again = at.asked('confirm', id);
    await again.until('Do you want to end this pause?');
    again.type('yes');
    expect((await again.ended).code).toBe(0);
    expect(pauseOf(at.store, TICKET)).toBeUndefined();
  });

  test('the end of a spec, with its folder and what is lost; not when that changed', async () => {
    const at = await withRepo();
    const ref = { tracker: REPO, key: 'spec-export-orders' };
    recordTicket(at.store, ref);
    moveTicket(at.store, ref, 'triage', 'spec');
    const { folder } = await ensureWorktree(at.options, ref, { repo: REPO, title: '' });
    writeFiles(folder, { 'openspec/changes/export-orders/proposal.md': '# Proposal\n' });
    const { id, asks } = await askDrop(at.layout, 'export-orders', CLIENT);
    expect(asks).toBe(`drop the spec ${REPO}/export-orders`);
    const open = at.asked('confirm', id);
    await open.until('Do you want to drop this spec?');
    expect(open.text()).toContain(folder);
    expect(open.text()).toContain('1 file in it changed and was never committed');
    writeFiles(folder, { 'openspec/changes/export-orders/tasks.md': '# Tasks\n' });
    open.type('yes');
    expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('was changed in the meantime') });
    expect(existsSync(folder)).toBe(true);
    const again = at.asked('confirm', id);
    await again.until('Do you want to drop this spec?');
    again.type('yes');
    expect(await again.ended).toMatchObject({ code: 0, text: expect.stringContaining('was dropped') });
    expect(existsSync(folder)).toBe(false);
    expect(findTicket(at.store, ref)?.stage).toBe('ended');
  });

  test('the end of a spec whose branch was pushed: it says that the branch on GitHub goes too; control: one that was not', async () => {
    const at = await withRepo();
    const ref = { tracker: REPO, key: 'spec-export-orders' };
    recordTicket(at.store, ref);
    moveTicket(at.store, ref, 'triage', 'spec');
    const { branch } = await ensureWorktree(at.options, ref, { repo: REPO, title: '' });
    const { id } = await askDrop(at.layout, 'export-orders', CLIENT);
    const shown = async () => {
      const open = at.asked('confirm', id);
      await open.until('Do you want to drop this spec?');
      open.type('no');
      return (await open.ended).text.replace(/\s+/g, ' ');
    };
    expect(await shown()).not.toContain('on GitHub');
    await Clone.use(at.layout, REPO, at.options, async clone => await clone.push(await clone.commitOf(`refs/heads/${branch}`), branch));
    expect(await shown()).toContain(`the local branch ${branch}, and the same branch on GitHub, for good`);
  });

  for (const [what, damage] of Object.entries({
    'the folder is gone': (folder: string) => rmSync(folder, { recursive: true }),
    'its .git file was changed': (folder: string) => writeFileSync(join(folder, '.git'), 'gitdir: /elsewhere\n'),
  })) {
    test(`the end of a spec, and ${what}: it says that changes cannot be listed, and yes still ends it`, async () => {
      const at = await withRepo();
      const ref = { tracker: REPO, key: 'spec-export-orders' };
      recordTicket(at.store, ref);
      moveTicket(at.store, ref, 'triage', 'spec');
      const { folder } = await ensureWorktree(at.options, ref, { repo: REPO, title: '' });
      const { id } = await askDrop(at.layout, 'export-orders', CLIENT);
      damage(folder);
      const open = at.asked('confirm', id);
      await open.until('Do you want to drop this spec?');
      expect(open.text()).toContain('What changed in it cannot be listed');
      open.type('yes');
      expect(await open.ended).toMatchObject({ code: 0 });
      expect(existsSync(folder)).toBe(false);
      expect(findTicket(at.store, ref)?.stage).toBe('ended');
    });
  }

  test('no longer possible: it says why, changes nothing, and names the command that rejects it', async () => {
    const at = await withRepo();
    pause(at);
    const { id } = await askResume(at.layout, '12', CLIENT);
    moveTicket(at.store, TICKET, 'triage', 'ended');
    const { code, text } = await at.asked('confirm', id).ended;
    expect(code).toBe(1);
    expect(text).toContain(`The factory has no open ticket ${REPO}/12`);
    expect(text).toContain(`wozka requests reject ${id}`);
    expect(listRequests(at.layout)).toHaveLength(1);
  });
});
