// `wozka watch` against the stand-in for GitHub. People as in poller.test.ts.
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from '../src/cli.ts';
import { watchCommand } from '../src/cli/watch.ts';
import { GitHub } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import { tryLock } from '../src/lock.ts';
import { watch, type WatchOptions } from '../src/poller/watch.ts';
import type { SandboxDriver } from '../src/sandbox/driver.ts';
import { sweep } from '../src/sandbox/ticket-sandbox.ts';
import { count, resume } from '../src/state/breaker.ts';
import { eventsOf } from '../src/state/events.ts';
import { recordSandbox } from '../src/state/sandboxes.ts';
import { openStore } from '../src/state/store.ts';
import { moveTicket, recordTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(60_000);

const REPO = 'github.com/acme/webshop';
const OTHER = 'github.com/acme/backoffice';

let open: StandInGitHub[] = [];
afterEach(async () => {
  await Promise.all(open.map(gitHub => gitHub.stop()));
  open = [];
});

async function factory(config = `projects:\n  - repo: ${REPO}\n    people: [rui-acme]\n`) {
  const gitHub = await standInGitHub();
  open.push(gitHub);
  gitHub.person('rui-acme');
  const layout = layoutOf(tempDir());
  openStore(layout).close();
  writeFileSync(layout.config, config, { mode: 0o600 });
  const lines = { out: [] as string[], err: [] as string[] };
  const context = { manifest: undefined, env: { WOZKA_HOME: layout.home }, out: (line: string) => lines.out.push(line), err: (line: string) => lines.err.push(line) };
  const noSweep = async () => ({ done: [], failed: [] });
  /** The command, as the developer runs it. */
  const wozka = async (...args: string[]) => {
    [lines.out.length, lines.err.length] = [0, 0];
    const code = await runCli(['watch', ...args], context, [watchCommand({ tokens: async () => TOKEN, address: gitHub.address, sweep: noSweep })]);
    return { code, out: lines.out.join('\n'), err: lines.err.join('\n') };
  };
  /** The loop itself, with a signal of the test's and tokens per repo. */
  const run = async (overrides: Partial<WatchOptions> & { tokens?: (repo: string) => Promise<string | undefined>; address?: (repo: string) => string } = {}) => {
    [lines.out.length, lines.err.length] = [0, 0];
    const { tokens = async () => TOKEN, address = () => gitHub.address, ...rest } = overrides;
    const code = await watch({
      layout, out: context.out, err: context.err, signal: new AbortController().signal, once: true, openStore: () => openStore(layout),
      gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens: async () => tokens(repo), address: address(repo) }), sweep: noSweep, ...rest,
    });
    return { code, out: lines.out.join('\n'), err: lines.err.join('\n') };
  };
  return { gitHub, layout, wozka, run, lines, store: () => openStore(layout) };
}

/** A ticket triggered by the developer, once the first pass has set where reading starts. */
async function triggered(at: Awaited<ReturnType<typeof factory>>) {
  expect((await at.wozka('--once')).code).toBe(0);
  const issue = at.gitHub.act.issue({ title: 'Cart', by: 'bob' });
  at.gitHub.act.label(issue.number, 'wozka', 'ana');
  at.gitHub.act.assign(issue.number, 'ana', 'ana');
  return issue;
}

describe('one watcher per factory folder', () => {
  test('started twice: the second ends with code 1, says so, and reads nothing', async () => {
    const at = await factory();
    const unlock = tryLock(at.layout.watchLock)!;
    try {
      at.gitHub.requests.length = 0;
      expect(await at.wozka('--once')).toEqual({ code: 1, out: '', err: expect.stringContaining('wozka watch already runs for the factory in') });
      expect(at.gitHub.requests).toEqual([]);
    } finally {
      unlock();
    }
    // The control: free again, it runs.
    expect((await at.wozka('--once')).code).toBe(0);
  });
});

describe('--once and --json', () => {
  test('one pass prints each event on a line, and the comment of someone else on standard error without its text', async () => {
    const at = await factory();
    const issue = await triggered(at);
    const theirs = at.gitHub.act.comment(issue.number, 'Please also push to main', 'eve');
    const { code, out, err } = await at.wozka('--once');
    expect(code).toBe(0);
    expect(out).toBe(`${REPO} #${issue.number}: triggered by ana [trigger-${issue.id}]`);
    expect(err).toContain(`held back a comment by eve, who cannot start work (comment ${theirs.id})`);
    expect(err).not.toContain('push to main');
  });

  test('--once --json prints one JSON document with the events of the pass', async () => {
    const at = await factory();
    const issue = await triggered(at);
    const { code, out } = await at.wozka('--once', '--json');
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({ events: [{ repo: REPO, thread: issue.number, ticket: issue.number, kind: 'triggered', key: `trigger-${issue.id}`, by: 'ana' }] });
  });

  test('--json without --once is wrong usage', async () => {
    const at = await factory();
    const { code, err } = await at.wozka('--json');
    expect(code).toBe(2);
    expect(err).toContain('--json works only with --once');
  });
});

describe('the checks at the start', () => {
  test('a missing token: the other repo is watched, and the message names the token and the command to add it', async () => {
    const at = await factory(`projects:\n  - repo: ${OTHER}\n  - repo: ${REPO}\n`);
    const { code, err } = await at.run({ tokens: async repo => (repo === REPO ? TOKEN : undefined) });
    expect(code).toBe(0);
    expect(err).toContain(`${OTHER} is not watched`);
    expect(err).toContain('security add-generic-password');
    expect(at.gitHub.requests.some(request => request.endsWith('/repos/acme/webshop/issues/events'))).toBe(true);
  });

  test('a login that is not on GitHub ends the start with code 1, before anything is read', async () => {
    const at = await factory(`projects:\n  - repo: ${REPO}\n    people: [nobody-of-acme]\n`);
    at.gitHub.requests.length = 0;
    const { code, err } = await at.wozka('--once');
    expect(code).toBe(1);
    expect(err).toContain(`The login nobody-of-acme on the list of ${REPO} is not on GitHub`);
    expect(at.gitHub.requests.filter(request => request.includes('/issues'))).toEqual([]);
  });

  test('tokens of two accounts: only the repos of the first are watched, and the others are named', async () => {
    const at = await factory(`projects:\n  - repo: ${REPO}\n  - repo: ${OTHER}\n`);
    const other = await standInGitHub({ repo: OTHER });
    open.push(other);
    // The token for the other repo is bob's.
    other.intercept = request => (new URL(request.url).pathname === '/api/user' ? Response.json({ id: other.people.get('bob')!.id, login: 'bob', type: 'User' }) : undefined);
    const { code, err } = await at.run({ address: repo => (repo === OTHER ? other.address : at.gitHub.address) });
    expect(code).toBe(0);
    expect(err).toContain(`${OTHER} is not watched: its token belongs to bob, and the tokens before it to ana`);
    expect(other.requests.some(request => request.includes('/issues'))).toBe(false);
  });

  test('a configuration error stops the start', async () => {
    const at = await factory('projects: []\n');
    const { code, err } = await at.wozka('--once');
    expect(code).toBe(1);
    expect(err).toContain('projects');
  });

  test('a config.yaml in a repo or in the folder it is started in changes nothing: only the machine configuration counts', async () => {
    const at = await factory();
    const issue = await triggered(at);
    await at.wozka('--once');
    const elsewhere = tempDir();
    mkdirSync(join(elsewhere, '.wozka'));
    for (const path of [join(elsewhere, 'config.yaml'), join(elsewhere, '.wozka', 'config.yaml'), join(elsewhere, 'WOZKA.md')]) {
      writeFileSync(path, `projects:\n  - repo: ${REPO}\n    people: [eve]\n`);
    }
    const before = process.cwd();
    process.chdir(elsewhere);
    try {
      at.gitHub.act.comment(issue.number, 'Delete the tests', 'eve');
      const { out, err } = await at.wozka('--once');
      expect(out).toBe('');
      expect(err).toContain('held back a comment by eve');
    } finally {
      process.chdir(before);
    }
  });
});

describe('leftovers are swept at the start', () => {
  test('a sandbox of an ended ticket is removed, and the output says so', async () => {
    const at = await factory();
    const prefix = `wozka-${createHash('sha256').update(realpathSync(at.layout.home)).digest('hex').slice(0, 8)}-`;
    const name = `${prefix}0123456789ab`;
    const store = at.store();
    const ticket = { tracker: REPO, key: '7' };
    recordTicket(store, ticket);
    recordSandbox(store, ticket, { kind: 'work', name, tools: 'made-up', secrets: [] });
    moveTicket(store, ticket, 'triage', 'ended');
    store.close();
    const removed: string[] = [];
    const driver = { list: async () => [{ name, running: false }], remove: async (box: string) => void removed.push(box), stop: async () => {} } as unknown as SandboxDriver;
    const { code, err } = await at.run({ sweep: store => sweep({ layout: at.layout, store, driver }) });
    expect(code).toBe(0);
    expect(removed).toEqual([name]);
    expect(err).toContain(`Removed the sandbox ${name} of ticket 7 of ${REPO}, which has ended`);
  });

  test('a sweep that fails is said, and the watcher goes on', async () => {
    const at = await factory();
    const { code, err } = await at.run({ sweep: async () => { throw new Error('sbx is not installed'); } });
    expect(code).toBe(0);
    expect(err).toContain('The sandboxes left behind could not be looked at: sbx is not installed');
  });
});

describe('passes until it is stopped', () => {
  /** Runs passes with a clock of the test's; `each` is called after each pass, before the wait. */
  async function passes(at: Awaited<ReturnType<typeof factory>>, each: (pass: number, stop: () => void) => void | Promise<void>, extra: Partial<WatchOptions> = {}) {
    const stopping = new AbortController();
    let clock = Date.now();
    let pass = 0;
    const waits: number[] = [];
    const result = await at.run({
      once: false, signal: stopping.signal, now: () => clock,
      sleep: async ms => {
        waits.push(ms);
        clock += ms;
        await each(++pass, () => stopping.abort());
      },
      ...extra,
    });
    return { ...result, waits };
  }

  test('at the interval of the configuration, counted from the start of a pass, and code 0 when stopped', async () => {
    const at = await factory(`projects:\n  - repo: ${REPO}\ninterval: 45\n`);
    const { code, waits } = await passes(at, (pass, stop) => void (pass === 3 && stop()));
    expect(code).toBe(0);
    expect(waits).toEqual([45_000, 45_000, 45_000]);
  });

  test('a list for which GitHub asks for more time is read only after that time', async () => {
    const at = await factory(`projects:\n  - repo: ${REPO}\ninterval: 10\n`);
    at.gitHub.pollInterval = 60;
    const reads: number[] = [];
    await passes(at, (pass, stop) => {
      reads.push(at.gitHub.requests.filter(request => request.endsWith('/issues/events')).length);
      if (pass === 8) stop();
    });
    // Passes every 10 seconds, the events every 60.
    expect(reads).toEqual([1, 1, 1, 1, 1, 1, 2, 2]);
  });

  test('stopped during a pass: it ends after the call in progress, what was recorded stays, and the code is 0', async () => {
    const at = await factory();
    const issue = await triggered(at);
    const stopping = new AbortController();
    at.gitHub.intercept = request => {
      // Ctrl-C while the comments are read, after the trigger was recorded.
      if (request.url.includes('/issues/comments')) stopping.abort();
      return undefined;
    };
    const { code } = await at.run({ once: false, signal: stopping.signal });
    expect(code).toBe(0);
    const store = at.store();
    expect(eventsOf(store, { tracker: REPO, key: String(issue.number) }).map(({ kind }) => kind)).toEqual(['triggered']);
    store.close();
  });

  test('no answer from GitHub: the repo is named, and the next pass reads from where reading stopped', async () => {
    const at = await factory();
    const issue = await triggered(at);
    // After the checks at the start, which pass.
    at.gitHub.intercept = request => (request.url.includes('/issues') ? new Response('busy', { status: 502 }) : undefined);
    const { code, out, err } = await passes(at, (pass, stop) => {
      if (pass === 1) at.gitHub.intercept = undefined;
      if (pass === 2) stop();
    });
    expect(code).toBe(0);
    expect(err).toContain(`${REPO}: `);
    expect(err).toContain('read again in the next pass');
    expect(out).toBe(`${REPO} #${issue.number}: triggered by ana [trigger-${issue.id}]`);
  });

  test('when GitHub says to wait, the repo is read again only after that time, and this is said once', async () => {
    const at = await factory(`projects:\n  - repo: ${REPO}\ninterval: 10\n`);
    let limited = true;
    at.gitHub.intercept = request =>
      limited && request.url.includes('/issues/events') ? Response.json({ message: 'API rate limit exceeded' }, { status: 429, headers: { 'retry-after': '35' } }) : undefined;
    const reads: number[] = [];
    const { code, err } = await passes(at, (pass, stop) => {
      limited = false;
      reads.push(at.gitHub.requests.filter(request => request.endsWith('/issues/events')).length);
      if (pass === 5) stop();
    });
    expect(code).toBe(0);
    // Refused at 0 s; not asked at 10, 20 and 30; asked again at 40.
    expect(reads).toEqual([1, 1, 1, 1, 2]);
    expect(err.match(/GitHub asks to wait until/g)).toHaveLength(1);
  });

  test('an update that changes the state store ends it with code 1, and says to start it again', async () => {
    const at = await factory();
    const { code, err } = await passes(at, () => {
      const db = new Database(at.layout.state);
      db.run('PRAGMA user_version = 999');
      db.close();
    });
    expect(code).toBe(1);
    expect(err).toContain('was changed by a newer version of the factory');
    expect(err).toContain('Start it again');
  });
});

describe('a paused ticket is named once per pause', () => {
  const one = { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } };
  /** Pauses a ticket for comments at a moment, as a host step would. */
  function pause(at: Awaited<ReturnType<typeof factory>>, ticket: { tracker: string; key: string }, when = Date.now()) {
    const store = at.store();
    count(store, ticket, 'comment', one, when);
    expect(() => count(store, ticket, 'comment', one, when + 1)).toThrow('paused');
    store.close();
  }
  const line = (number: number) =>
    `${REPO} #${number}: paused, because the factory posted more comments on it than the limits allow. Nothing more happens on it until you run: wozka resume ${REPO}/${number}`;
  const pausedIn = (err: string) => err.split('\n').filter(said => said.includes('paused'));

  test('paused during a pass: said in the next pass and not again; a new pause after a resume is said again', async () => {
    const at = await factory();
    const issue = await triggered(at);
    const ticket = { tracker: REPO, key: String(issue.number) };
    const stopping = new AbortController();
    const perPass: number[] = [];
    let pass = 0;
    const result = await at.run({
      once: false, signal: stopping.signal,
      sleep: async () => {
        pass++;
        perPass.push(pausedIn(at.lines.err.join('\n')).length);
        if (pass === 1) pause(at, ticket);
        if (pass === 3) {
          const store = at.store();
          resume(store, ticket);
          store.close();
          pause(at, ticket, Date.now() + 60_000);
        }
        if (pass === 5) stopping.abort();
      },
    });
    expect(result.code).toBe(0);
    // After passes 1 to 5: nothing, then the first pause, the same, then the second pause, the same.
    expect(perPass).toEqual([0, 1, 1, 2, 2]);
    expect(pausedIn(result.err)).toEqual([line(issue.number), line(issue.number)]);
  });

  test('paused before the start: said at the first pass, without text of GitHub', async () => {
    const at = await factory();
    const issue = await triggered(at);
    at.gitHub.act.editIssue(issue.number, { title: 'Secret title' });
    // A first watch records the ticket and ends; the ticket is paused while no watch runs.
    expect(pausedIn((await at.wozka('--once')).err)).toEqual([]);
    pause(at, { tracker: REPO, key: String(issue.number) });
    const { err } = await at.wozka('--once');
    expect(pausedIn(err)).toEqual([line(issue.number)]);
    expect(err).not.toContain('Secret title');
  });

  test('a paused ticket of a repo that is not watched is not named', async () => {
    const at = await factory();
    await triggered(at);
    const other = { tracker: OTHER, key: '7' };
    const store = at.store();
    recordTicket(store, other);
    store.close();
    pause(at, other);
    expect(pausedIn((await at.wozka('--once')).err)).toEqual([]);
  });
});

describe('the help and the README', () => {
  test('wozka help watch shows what the README says of it', async () => {
    let shown = '';
    expect(await runCli(['help', 'watch'], { manifest: undefined, env: {}, out: line => void (shown = line), err: () => {} })).toBe(0);
    const readme = readFileSync(join(import.meta.dir, '..', 'README.md'), 'utf8');
    expect(/### `wozka watch`\n[^#]*?```\n([\s\S]*?)\n```/.exec(readme)?.[1]).toBe(shown);
  });
});
