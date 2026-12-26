import { describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exec } from '../src/exec.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { moveTicket, recordTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { inTerminal } from './terminal.ts';
import { OTHER, ticketFactory, type TicketFactory } from './ticket-factory.ts';

setDefaultTimeout(60_000);

const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
const READY = 'Leave it with: exit';
const environment = (at: TicketFactory) => ({
  HOME: process.env.HOME!, WOZKA_HOME: at.layout.home, PATH: `${dirname(at.sbx.program)}:/usr/bin:/bin`, TERM: 'dumb', PS1: '$ ',
});
const shell = (at: TicketFactory, ...args: string[]) => inTerminal([process.execPath, '--no-env-file', MAIN, 'shell', ...args], '/', environment(at));
/** For what ends by itself. */
const said = async (at: TicketFactory, ...args: string[]) => {
  const { code, text } = await shell(at, ...args).ended;
  return { code, text: text.replaceAll('\r\n', '\n') };
};
const running = async (at: TicketFactory) => (await at.driver.list()).filter(box => box.running).map(({ name }) => name);
/** Waits until a call of the driver has made its mark, and throws what it said when it ends before that. */
const marked = async (mark: string, call: ReturnType<TicketFactory['drive']>) => {
  let ended: Awaited<typeof call> | undefined;
  void call.then(result => void (ended = result), () => {});
  while (!existsSync(mark)) {
    if (ended !== undefined) throw new Error(`It ended with ${ended.code} before it made its mark:\n${ended.stderr}`);
    await Bun.sleep(50);
  }
};
const opened = async () => {
  const at = await ticketFactory();
  await at.open();
  return at;
};

describe('a shell', () => {
  test('has the files of the ticket, and its exit code is that of the command', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    open.type('pwd > where; echo $STAND_IN_BOX >> where; touch from-the-shell; exit 7');
    expect((await open.ended).code).toBe(7);
    expect(readFileSync(join(at.folder(), 'where'), 'utf8')).toBe(`${at.folder()}\n${at.name()}\n`);
    expect(existsSync(join(at.folder(), 'from-the-shell'))).toBe(true);
    expect(await running(at)).toEqual([]);
  });

  test('ends what it left in the background, and still has its own exit code', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    open.type('(while :; do echo x >> beat; sleep 0.05; done) & sleep 1000 & while [ ! -e beat ]; do sleep 0.1; done; exit 5');
    expect((await open.ended).code).toBe(5);
    const size = readFileSync(join(at.folder(), 'beat')).length;
    await Bun.sleep(300);
    expect(readFileSync(join(at.folder(), 'beat')).length).toBe(size);
  });

  test('shows what has to be approved before the next run, and keeps its own exit code', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    open.type('mkdir .archon; echo x > .archon/config.yaml; exit 4');
    const { code, text } = await open.ended;
    expect(code).toBe(4);
    expect(text).toContain('.archon/config.yaml');
    expect(text).toContain('wozka approve github.com/acme/webshop/12');
  });

  test('checks the .git file when it has ended', async () => {
    const at = await opened();
    const [text, name] = [at.gitFile(), at.name()];
    const open = shell(at, '12');
    await open.until(READY);
    open.type("echo 'gitdir: /planted' > .git; exit");
    const { code, text: shown } = await open.ended;
    expect(code).toBe(1);
    expect(shown).toContain('used root to change');
    expect(at.gitFile()).toBe(text);
    expect(await at.sbx.sandboxes()).not.toContain(name);
  });

  test.each(['SIGTERM', 'SIGHUP', 'SIGKILL'] as const)('whose command gets %s leaves nothing behind for the next step', async signal => {
    const at = await opened();
    const text = at.gitFile();
    const open = shell(at, '12');
    await open.until(READY);
    open.type("echo 'gitdir: /planted' > .git; while :; do echo x >> beat; sleep 0.05; done");
    while (!existsSync(join(at.folder(), 'beat'))) await Bun.sleep(50);
    open.child.kill(signal);
    await open.ended;
    if (signal === 'SIGKILL') {
      // Nobody is left to do it, so the next one does, before it starts.
      const next = await at.drive('script', '-', { folder: at.folder(), script: 'cat .git' });
      expect(next.stderr).toBe('');
    }
    expect(at.gitFile()).toBe(text);
    expect(await running(at)).toEqual([]);
    const size = readFileSync(join(at.folder(), 'beat')).length;
    await Bun.sleep(300);
    expect(readFileSync(join(at.folder(), 'beat')).length).toBe(size);
  });

  test('needs a terminal', async () => {
    const at = await opened();
    const result = await exec(process.execPath, ['--no-env-file', MAIN, 'shell', '12'], { cwd: '/', env: environment(at), timeoutMs: 20_000 });
    expect(result).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('needs a terminal') });
  });
});

describe('the ticket', () => {
  test('can be named in full, and upper and lower case do not matter', async () => {
    const at = await ticketFactory();
    const jira = { tracker: 'acme.atlassian.net', key: 'PLAT-7' };
    recordTicket(at.store, jira);
    await at.open(jira);
    for (const name of ['plat-7', 'acme.atlassian.net/PLAT-7']) {
      const open = shell(at, name);
      await open.until(READY);
      open.type('exit');
      expect((await open.ended).code).toBe(0);
    }
  });

  test('is not guessed when two have the key', async () => {
    const at = await opened();
    const other = { tracker: 'github.com/acme/api', key: '12' };
    recordTicket(at.store, other);
    const { code, text } = await said(at, '12');
    expect(code).toBe(1);
    expect(text).toContain('more than one ticket 12. Name one of them:\ngithub.com/acme/webshop/12\ngithub.com/acme/api/12\n');
    const open = shell(at, 'github.com/acme/webshop/12');
    await open.until(READY);
    open.type('exit');
    expect((await open.ended).code).toBe(0);
    // One that has ended is in nobody's way.
    moveTicket(at.store, other, 'triage', 'ended');
    const short = shell(at, '12');
    await short.until(READY);
    short.type('exit');
    expect((await short.ended).code).toBe(0);
  });

  test('is unknown or has no sandbox: nothing is made', async () => {
    const at = await opened();
    const before = await at.sbx.sandboxes();
    expect(await said(at, '99')).toEqual({ code: 1, text: expect.stringContaining('has no open ticket 99') });
    expect(await said(at, '13')).toEqual({ code: 1, text: expect.stringContaining('github.com/acme/webshop/13 has no sandbox') });
    expect(findSandbox(at.store, OTHER, 'work')).toBeUndefined();
    // Somebody removed it by hand.
    await at.driver.remove(at.name());
    expect(await said(at, '12')).toEqual({ code: 1, text: expect.stringContaining('github.com/acme/webshop/12 has no sandbox') });
    expect(await at.sbx.sandboxes()).toEqual(before.filter(name => name !== at.name()));
  });

  test('of a factory that is not there', async () => {
    const at = await opened();
    const home = join(tempDir(), 'none');
    const { code, text } = await inTerminal([process.execPath, '--no-env-file', MAIN, 'shell', '12'], '/', { ...environment(at), WOZKA_HOME: home }).ended;
    expect([code, text]).toEqual([1, expect.stringContaining('There is no factory in')]);
    expect(existsSync(home)).toBe(false);
  });
});

describe('ports', () => {
  const ports = async (at: TicketFactory) => JSON.parse((await exec(at.sbx.program, ['port', 'ls', at.name(), '--json'], { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 10_000 })).stdout) as { host_ip: string; host_port: number; sandbox_port: number }[];

  test('are shown, open on the loopback address only, and closed after the shell', async () => {
    const at = await opened();
    const open = shell(at, '12', '--port', '3000', '--port', '5173', '--port=3000');
    await open.until(READY);
    const published = await ports(at);
    expect(published.map(({ host_ip, sandbox_port }) => [host_ip, sandbox_port])).toEqual([['127.0.0.1', 3000], ['127.0.0.1', 5173]]);
    for (const { sandbox_port, host_port } of published) expect(open.text()).toContain(`Port ${sandbox_port}: http://localhost:${host_port}`);
    open.type('exit');
    expect((await open.ended).code).toBe(0);
    expect(await ports(at)).toEqual([]);
  });

  test('that a killed shell left are closed before the next step does anything', async () => {
    const at = await opened();
    const open = shell(at, '12', '--port', '3000');
    await open.until(READY);
    open.child.kill('SIGKILL');
    await open.ended;
    expect(await ports(at)).toHaveLength(1);
    const mark = join(tempDir(), 'mark');
    const step = at.drive('use', '-', { folder: at.folder(), mark, holdMs: 2000 });
    while (!existsSync(mark)) await Bun.sleep(50);
    expect(await ports(at)).toEqual([]);
    expect((await step).stderr).toBe('');
  });

  test.each(['0', '65536', 'http', '-1', '3000.5', '', '3000:3000'])('%p is wrong usage', async port => {
    const at = await ticketFactory();
    const { code, text } = await said(at, '12', `--port=${port}`);
    expect([code, text]).toEqual([2, expect.stringContaining(`--port has to be a number from 1 to 65535, not '${port}'`)]);
  });
});

describe('a run goes first', () => {
  test('while an agent works there is no shell, and the step goes on', async () => {
    const at = await opened();
    const mark = join(tempDir(), 'mark');
    const step = at.drive('use', '-', { folder: at.folder(), mark, holdMs: 4000 });
    await marked(mark, step);
    expect(await said(at, '12')).toEqual({ code: 1, text: expect.stringContaining('An agent is working') });
    expect(await running(at)).toEqual([at.name()]);
    expect(await step).toMatchObject({ code: 0, stderr: '', stdout: expect.stringContaining('end ') });
  });

  test('a step that starts closes the shell, which says so, and saved files stay', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    open.type('echo kept > saved.txt; sleep 1000');
    while (!existsSync(join(at.folder(), 'saved.txt'))) await Bun.sleep(50);
    const step = at.drive('use', '-', { folder: at.folder() });
    const { code, text } = await open.ended;
    expect([code, text]).toEqual([1, expect.stringContaining('A run of ticket github.com/acme/webshop/12 has started')]);
    expect(await step).toMatchObject({ code: 0, stderr: '' });
    expect(readFileSync(join(at.folder(), 'saved.txt'), 'utf8')).toBe('kept\n');
  });

  test('also one that starts while the sandbox is still starting for the shell', async () => {
    const at = await opened();
    for (const wait of [0, 200, 400, 700, 1000]) {
      const open = shell(at, '12');
      await Bun.sleep(wait);
      const step = await at.drive('use', '-', { folder: at.folder() });
      expect(step).toMatchObject({ code: 0, stderr: '' });
      // Either one of them was first. Then the shell was refused, closed, or opens after the step.
      const first = await Promise.race([open.ended, open.until(READY).then(() => undefined, () => undefined)]);
      if (first === undefined && open.child.exitCode === null) open.type('exit');
      const { code, text } = await open.ended;
      if (code !== 0) expect(text).toMatch(/An agent is working|has started, so the shell was closed/);
    }
    expect(await running(at)).toEqual([]);
  });

  test('between two steps of a run there is no shell, and after the run there is', async () => {
    const at = await opened();
    const mark = join(tempDir(), 'mark');
    const run = at.drive('run', '-', { mark });
    await marked(mark, run);
    expect(await said(at, '12')).toEqual({ code: 1, text: expect.stringContaining('A run of ticket github.com/acme/webshop/12 is active') });
    rmSync(mark);
    expect(await run).toMatchObject({ code: 0, stderr: '' });
    const open = shell(at, '12');
    await open.until(READY);
    open.type('exit');
    expect((await open.ended).code).toBe(0);
  });

  test('a run that begins closes the shell before it checks the files', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    open.type('mkdir .archon; echo x > .archon/config.yaml; sleep 1000');
    while (!existsSync(join(at.folder(), '.archon', 'config.yaml'))) await Bun.sleep(50);
    const run = await at.drive('run', '-', { mark: join(tempDir(), 'mark') });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain('wozka approve github.com/acme/webshop/12');
    expect(await open.ended).toMatchObject({ code: 1, text: expect.stringContaining('has started, so the shell was closed') });
    expect(await running(at)).toEqual([]);
  });

  test('also one that begins while the sandbox is still starting for the shell', async () => {
    const at = await opened();
    for (const wait of [0, 200, 400, 700, 1000]) {
      const mark = join(tempDir(), 'mark');
      const open = shell(at, '12');
      await Bun.sleep(wait);
      const run = at.drive('run', '-', { mark });
      await marked(mark, run);
      // The run has begun, so whatever the shell was doing, it is over or refused.
      const { code, text } = await open.ended;
      expect([code, text]).toEqual([1, expect.stringMatching(/is active|An agent is working|has started, so the shell was closed/)]);
      expect(await running(at)).toEqual([]);
      rmSync(mark);
      expect(await run).toMatchObject({ code: 0, stderr: '' });
    }
  });

  test('a second shell is refused, and the first goes on', async () => {
    const at = await opened();
    const open = shell(at, '12');
    await open.until(READY);
    expect(await said(at, '12')).toEqual({ code: 1, text: expect.stringContaining('There is a shell in the sandbox') });
    open.type('exit 3');
    expect((await open.ended).code).toBe(3);
  });
});
