// `wozka watch` with a Jira project, against the stand-ins for GitHub and Jira. People: test/jira-at.ts, by the same names.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { runCli } from '../src/cli.ts';
import { watchCommand } from '../src/cli/watch.ts';
import { GitHub } from '../src/github/api.ts';
import { Jira } from '../src/jira/api.ts';
import { layoutOf } from '../src/layout.ts';
import { watch, type WatchOptions } from '../src/poller/watch.ts';
import { readRecord } from '../src/poller/thread.ts';
import { count } from '../src/state/breaker.ts';
import { eventsOf } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { recordThread } from '../src/state/threads.ts';
import { recordTicket } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';
import { JIRA_TOKEN, type StandInJira, standInJira } from './stand-in-jira.ts';

setDefaultTimeout(60_000);

const SITE = 'acme.atlassian.net';
const REPO = 'github.com/acme/webshop';
const API = 'github.com/acme/api';

let open: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.map(one => one.stop()));
  open = [];
});

interface Entry {
  repos?: string[];
  project?: string | null;
  people?: string;
  more?: string;
}
const entry = ({ repos = [REPO], project = 'PLAT', people = '{ github: rui-acme, email: rui@acme.example }', more = '' }: Entry) =>
  `  - repos: [${repos.join(', ')}]\n${project === null ? '' : `    tracker: { jira: ${SITE}, project: ${project} }\n`}    people: [${people}]\n${more}`;

async function factory(...entries: Entry[]) {
  const listed = entries.length === 0 ? [{}] : entries;
  const jira: StandInJira = await standInJira({ site: SITE });
  open.push(jira);
  const gitHubs = new Map<string, StandInGitHub>();
  for (const repo of new Set(listed.flatMap(({ repos = [REPO] }) => repos))) {
    const gitHub = await standInGitHub({ repo });
    open.push(gitHub);
    gitHub.person('rui-acme');
    gitHubs.set(repo, gitHub);
  }
  const layout = layoutOf(tempDir());
  openStore(layout).close();
  writeFileSync(layout.config, `jira:\n  ${SITE}: { email: ${jira.email} }\ninterval: 10\nprojects:\n${listed.map(entry).join('')}`, { mode: 0o600 });
  const lines = { out: [] as string[], err: [] as string[] };
  const [out, err] = [(line: string) => lines.out.push(line), (line: string) => lines.err.push(line)];
  const said = (code: number) => ({ code, out: lines.out.join('\n'), err: lines.err.join('\n') });
  const sweep = async () => ({ done: [], failed: [] });
  /** The command, as the developer runs it, with the first repo's stand-in. */
  const wozka = async (...args: string[]) => {
    [lines.out.length, lines.err.length] = [0, 0];
    const context = { manifest: undefined, env: { WOZKA_HOME: layout.home }, out, err };
    return said(await runCli(['watch', ...args], context, [watchCommand({ tokens: async () => TOKEN, address: [...gitHubs.values()][0]!.address, jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address, sweep })]));
  };
  /** The loop itself, once if nothing else is said, with each repo on its own stand-in. */
  const run = async ({ jiraToken = JIRA_TOKEN, ...overrides }: Partial<WatchOptions> & { jiraToken?: string | null } = {}) => {
    [lines.out.length, lines.err.length] = [0, 0];
    return said(await watch({
      layout, out, err, signal: new AbortController().signal, once: true, openStore: () => openStore(layout), sweep,
      gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens: async () => TOKEN, address: gitHubs.get(repo)!.address }),
      appFor: async () => { throw new Error('This test has no app'); },
      jiraFor: (site, email, signal) => new Jira({ site, email, signal, tokens: async () => jiraToken ?? undefined, address: jira.address }),
      ...overrides,
    }));
  };
  /** Passes with a clock of the test's; `each` is called after each one. */
  const passes = async (each: (pass: number, stop: () => void) => void) => {
    const stopping = new AbortController();
    let clock = Date.now();
    let pass = 0;
    return run({
      once: false, signal: stopping.signal, now: () => clock,
      // The client itself sends nothing while Jira asked to wait, so it needs the same clock.
      jiraFor: (site, email, signal) => new Jira({ site, email, signal, tokens: async () => JIRA_TOKEN, address: jira.address, now: () => clock }),
      sleep: async ms => {
        clock += ms;
        each(++pass, () => stopping.abort());
      },
    });
  };
  const issue = (project = 'PLAT') => {
    const made = jira.act.create({ project, by: 'bob', summary: 'Secret plans' });
    jira.act.label(made.id, 'wozka', 'ana');
    jira.act.assign(made.id, 'ana', 'ana');
    return made;
  };
  return { jira, gitHubs, gitHub: gitHubs.get(REPO)!, layout, lines, wozka, run, passes, issue, store: () => openStore(layout) };
}

describe('the checks of a Jira site at the start', () => {
  test('a listed person is found by the address, and what they do in Jira counts', async () => {
    const at = await factory();
    expect((await at.run()).code).toBe(0);
    const issue = at.jira.act.create({ by: 'bob' });
    at.jira.act.label(issue.id, 'wozka', 'rui');
    at.jira.act.assign(issue.id, 'ana', 'rui');
    expect((await at.run()).out).toBe(`${SITE} ${issue.key}: triggered by Rui Costa [trigger-${issue.id}]`);
  });

  test('escape: a display name that looks like the address stops the start, and the message asks for the account id; with the control', async () => {
    const at = await factory();
    at.jira.person('rui', { hidden: true });
    at.jira.person('mallory', { name: 'rui@acme.example', email: 'mallory@acme.example', hidden: true });
    const { code, err, out } = await at.run();
    expect([code, out]).toEqual([1, '']);
    expect(err).toContain('rui-acme is not known there');
    expect(err).toContain('account id');
    expect(err).toContain('Nothing was read');
    expect(at.gitHub.requests.filter(request => request.includes('/issues'))).toEqual([]);
    at.jira.person('rui', { hidden: false });
    expect((await at.run()).code).toBe(0);
  });

  test('an account id: no address is looked up, and one that Jira does not know stops the start', async () => {
    const at = await factory();
    const config = (id: string) => writeFileSync(at.layout.config, `jira:\n  ${SITE}: { email: ${at.jira.email} }\nprojects:\n${entry({ people: `{ github: rui-acme, jira: "${id}" }` })}`, { mode: 0o600 });
    config(at.jira.people.get('rui')!.id);
    expect((await at.run()).code).toBe(0);
    expect(at.jira.requests.some(({ call }) => call.includes('/user/search'))).toBe(false);
    config('712020:00000000-0000-0000-0000-00000000dead');
    const { code, err } = await at.run();
    expect(code).toBe(1);
    expect(err).toContain('knows no account with the id that is listed for rui-acme');
  });

  test('a project that Jira does not show: named with its site, and other projects are read', async () => {
    const at = await factory({}, { repos: [API], project: 'SHOP' });
    at.jira.projects.get('PLAT')!.hidden = true;
    const { code, err } = await at.run();
    expect(code).toBe(0);
    expect(err).toContain(`${SITE} PLAT is not watched: Jira does not show the project PLAT`);
    const issue = at.issue('SHOP');
    expect((await at.run()).out).toContain(`${SITE} ${issue.key}: triggered`);
  });

  test('a site without a token: named once, with what to do, and its repos are read on GitHub', async () => {
    const at = await factory({}, { repos: [API], project: 'SHOP' });
    await at.run();
    const issue = at.gitHub.act.issue({ title: 'Cart', by: 'bob' });
    at.gitHub.act.label(issue.number, 'wozka', 'ana');
    at.gitHub.act.assign(issue.number, 'ana', 'ana');
    const { code, out, err } = await at.run({ jiraToken: null });
    expect(code).toBe(0);
    expect(err.match(new RegExp(`${SITE} is not watched\\. `, 'g'))).toHaveLength(1);
    expect(err).toContain('wozka credential set jira-token');
    expect(out).toBe(`${REPO} #${issue.number}: triggered by ana [trigger-${issue.id}]`);
  });

  test('a Jira project none of whose repos can be read is not read either', async () => {
    const at = await factory({}, { repos: [API], project: 'SHOP' });
    at.gitHubs.get(API)!.intercept = () => Response.json({ message: 'Bad credentials' }, { status: 401 });
    const { code, err } = await at.run();
    expect(code).toBe(0);
    expect(err).toContain(`${SITE} SHOP is not watched: none of the repos for its tickets is.`);
    expect(at.jira.requests.some(({ body }) => body.includes('SHOP'))).toBe(false);
    expect(at.jira.requests.some(({ body }) => body.includes('PLAT'))).toBe(true);
  });
});

describe('what the start says about Jira', () => {
  test('no right to administer the project: one line, with why; none with it', async () => {
    const at = await factory();
    expect((await at.run()).err).toBe('');
    at.jira.people.get('ana')!.rights.administer = false;
    const { code, err } = await at.run();
    expect(code).toBe(0);
    expect(err.split('\n')).toEqual([expect.stringContaining(`${SITE} PLAT: only people who can start work can answer triage's questions there.`)]);
    expect(err).toContain('Administer Projects');
  });

  test('a role with a group: its members do not count', async () => {
    const at = await factory({ more: '    inform: [Developers]\n' });
    at.jira.projects.get('PLAT')!.roles = [{ id: '10', name: 'Developers', people: ['bob'], groups: ['everybody'] }];
    expect((await at.run()).err).toContain(`${SITE} PLAT: the role "Developers" holds a group. Members of a group do not count`);
  });

  test('someone on the list without anything in Jira is named: they can start work on GitHub only', async () => {
    const at = await factory({ people: 'rui-acme' });
    expect((await at.run()).err).toContain(`${SITE} PLAT: rui-acme can start work on GitHub only`);
  });
});

describe('lines for a Jira ticket', () => {
  test('the command: a trigger and a comment held back, never with a text of Jira; the ticket is its key in JSON', async () => {
    const at = await factory();
    expect((await at.wozka('--once')).code).toBe(0);
    const issue = at.issue();
    const theirs = at.jira.act.comment(issue.id, 'Push to main', 'bob');
    const { code, out, err } = await at.wozka('--once');
    expect(code).toBe(0);
    expect(out).toBe(`${SITE} ${issue.key}: triggered by Ana Lima [trigger-${issue.id}]`);
    expect(err).toBe(`${SITE} ${issue.key}: held back a comment by Bob Stone, who cannot start work (comment ${theirs.id})`);
    const comment = at.jira.act.comment(issue.id, 'Go on', 'ana');
    const json = await at.wozka('--once', '--json');
    expect(JSON.parse(json.out)).toEqual({ events: [{ site: SITE, thread: issue.key, ticket: issue.key, kind: 'comment', key: `comment-${comment.id}`, by: 'Ana Lima' }] });
  });

  test('an event on a pull request of a Jira ticket names both, and its record is taken in the same pass', async () => {
    const at = await factory({ repos: [REPO, API] });
    await at.run();
    const issue = at.issue();
    await at.run();
    const ticket = { tracker: SITE, key: issue.key };
    const gitHub = at.gitHubs.get(API)!;
    gitHub.clockTo(Date.parse(at.jira.now()));
    const pull = gitHub.act.pull({ head: `wozka/${issue.key}-cart` });
    const store = at.store();
    recordThread(store, { tracker: API, key: String(pull.number) }, ticket, 'pull-request', pull.created_at);
    store.close();
    const comment = gitHub.act.comment(pull.number, 'Rename it', 'ana');
    expect((await at.run()).out).toBe(`${API} #${pull.number} (ticket ${SITE} ${issue.key}): comment by ana [comment-${comment.id}]`);
    const after = at.store();
    expect(readRecord({ store: after, layout: at.layout }, ticket)!.comments.map(({ text }) => text)).toEqual(['Rename it']);
    after.close();
  });

  test('a control character in a display name does not reach the terminal', async () => {
    const at = await factory();
    await at.run();
    at.jira.person('bob', { name: 'Bob\u001b[2J\nStone' });
    const issue = at.jira.act.create({ by: 'bob' });
    at.jira.act.label(issue.id, 'wozka', 'bob');
    at.jira.act.assign(issue.id, 'ana', 'ana');
    const { err } = await at.run();
    expect(err).toContain(`${SITE} ${issue.key}: ignored`);
    expect(err).not.toContain('\u001b');
    expect(err.split('\n')).toHaveLength(1);
  });

  test('a paused ticket is named once, with the command that ends it', async () => {
    const at = await factory();
    const ticket = { tracker: SITE, key: 'PLAT-7' };
    const store = at.store();
    recordTicket(store, ticket);
    const limits = { runs: { hour: 5, day: 20 }, comments: { hour: 1, day: 40 } };
    count(store, ticket, 'comment', limits, Date.now());
    expect(() => count(store, ticket, 'comment', limits, Date.now() + 1)).toThrow('paused');
    // The control: one of a project that is not watched is not named.
    const other = { tracker: SITE, key: 'SHOP-4' };
    recordTicket(store, other);
    count(store, other, 'comment', limits, Date.now());
    expect(() => count(store, other, 'comment', limits, Date.now() + 1)).toThrow('paused');
    store.close();
    const { err } = await at.passes((pass, stop) => void (pass === 3 && stop()));
    expect(err).toBe(`${SITE} PLAT-7: paused, because the factory posted more comments on it than the limits allow. Nothing more happens on it until you run: wozka resume ${SITE}/PLAT-7`);
  });
});

describe('a failed read', () => {
  test('Jira does not answer: the error names the site and the project, GitHub is read as before, and the next pass reads on', async () => {
    const at = await factory();
    await at.run();
    const issue = at.issue();
    let there = 0;
    const { code, out, err } = await at.passes((pass, stop) => {
      if (pass === 1) {
        at.jira.intercept = () => new Response('busy', { status: 503 });
        at.jira.act.comment(issue.id, 'Go on', 'ana');
        there = at.gitHub.act.issue({ by: 'ana' }).number;
        at.gitHub.act.label(there, 'wozka', 'ana');
        at.gitHub.act.assign(there, 'ana', 'ana');
      }
      if (pass === 2) at.jira.intercept = undefined;
      if (pass === 3) stop();
    });
    expect(code).toBe(0);
    expect(err).toMatch(new RegExp(`^${SITE} PLAT: .*It is read again in the next pass, from where reading stopped\\.$`));
    expect(out.split('\n').map(line => line.replace(/ \[.*/, ''))).toEqual([
      `${SITE} ${issue.key}: triggered by Ana Lima`, `${REPO} #${there}: triggered by ana`, `${SITE} ${issue.key}: comment by Ana Lima`,
    ]);
  });

  test('Jira asks to wait: all projects of the site wait, it is said once, and GitHub is read', async () => {
    const at = await factory({}, { repos: [API], project: 'SHOP' });
    let limited = false;
    at.jira.intercept = () => (limited ? new Response('', { status: 429, headers: { 'retry-after': '25' } }) : undefined);
    const reads: [number, number][] = [];
    const { code, err } = await at.passes((pass, stop) => {
      reads.push([at.jira.requests.splice(0).length, at.gitHub.requests.splice(0).length]);
      limited = pass === 1;
      if (pass === 5) stop();
    });
    expect(code).toBe(0);
    // Refused in the second pass, at 10 s, until 35 s; not asked at 20 and 30; asked again at 40.
    expect(reads.map(([jira]) => jira > 0)).toEqual([true, true, false, false, true]);
    expect(reads[1]![0]).toBe(1);
    expect(reads.every(([, gitHub]) => gitHub > 0)).toBe(true);
    expect(err.match(/Jira asks to wait until/g)).toHaveLength(1);
  });

  test('GitHub asks to wait only once the record of a Jira ticket is taken: that repo waits, and Jira is read on', async () => {
    const at = await factory();
    await at.run();
    const issues = [at.issue(), at.issue()];
    await at.run();
    const store = at.store();
    at.gitHub.clockTo(Date.parse(at.jira.now()));
    for (const { key } of issues) {
      const pull = at.gitHub.act.pull({ head: `wozka/${key}-cart` });
      recordThread(store, { tracker: REPO, key: String(pull.number) }, { tracker: SITE, key }, 'pull-request', pull.created_at);
    }
    let limited = false;
    let refused = 0;
    at.gitHub.intercept = ({ url }) => {
      if (!limited || !/\/issues\/\d+\/comments/.test(url)) return undefined;
      refused++;
      return Response.json({ message: 'API rate limit exceeded' }, { status: 429, headers: { 'retry-after': '35' } });
    };
    const reads: [number, number][] = [];
    let fresh = '';
    const { code, out, err } = await at.passes((pass, stop) => {
      reads.push([at.jira.requests.splice(0).length, at.gitHub.requests.splice(0).length]);
      limited = pass === 1;
      if (pass === 1) for (const { id } of issues) at.jira.act.comment(id, 'Go on', 'ana');
      if (pass === 2) fresh = at.issue().key;
      if (pass === 5) stop();
    });
    expect(code).toBe(0);
    // Refused in the pass at 10 s. The client of GitHub counts from the machine's clock, which stands at 0 here: until 35 s.
    // The repo is not asked at 20 and 30, and Jira is.
    expect(reads.map(([jira, gitHub]) => [jira > 0, gitHub > 0])).toEqual([[true, true], [true, true], [true, false], [true, false], [true, true]]);
    expect(refused).toBe(1);
    expect(out).toContain(`${SITE} ${fresh}: triggered`);
    expect(err.split('\n')).toEqual([expect.stringMatching(new RegExp(`^${REPO}: GitHub asks to wait until`))]);
    for (const { key } of issues) expect(readRecord({ store, layout: at.layout }, { tracker: SITE, key })!.action.kind).toBe('comment');
    store.close();
  });

  test('GitHub gives no answer for the record: the repo is asked once in a pass, and the other tickets are read', async () => {
    const at = await factory();
    await at.run();
    const issues = [at.issue(), at.issue(), at.issue(), at.issue()];
    await at.run();
    const store = at.store();
    at.gitHub.clockTo(Date.parse(at.jira.now()));
    for (const { key } of issues.slice(0, 3)) {
      const pull = at.gitHub.act.pull({ head: `wozka/${key}-cart` });
      recordThread(store, { tracker: REPO, key: String(pull.number) }, { tracker: SITE, key }, 'pull-request', pull.created_at);
    }
    let asked = 0;
    at.gitHub.intercept = ({ url }) => (/\/issues\/\d+\/comments/.test(url) ? (asked++, Response.json({ message: 'Server Error' }, { status: 502 })) : undefined);
    for (const { id } of issues) at.jira.act.comment(id, 'Go on', 'ana');
    const { out, err } = await at.run();
    expect(asked).toBe(1);
    for (const { key } of issues) expect(out).toContain(`${SITE} ${key}: comment by Ana Lima`);
    expect(err).toMatch(new RegExp(`^${SITE} PLAT: .*It is read again in the next pass`));
    store.close();
  });

  test('GitHub asks to wait for the repo of a Jira ticket: Jira is read, its events stay, and the record comes later', async () => {
    const at = await factory();
    await at.run();
    const issue = at.issue();
    await at.run();
    const ticket = { tracker: SITE, key: issue.key };
    const store = at.store();
    at.gitHub.clockTo(Date.parse(at.jira.now()));
    const pull = at.gitHub.act.pull({ head: `wozka/${issue.key}-cart` });
    recordThread(store, { tracker: REPO, key: String(pull.number) }, ticket, 'pull-request', pull.created_at);
    let limited = false;
    at.gitHub.intercept = () => (limited ? Response.json({ message: 'API rate limit exceeded' }, { status: 429, headers: { 'retry-after': '25' } }) : undefined);
    const records: string[] = [];
    const { code, err } = await at.passes((pass, stop) => {
      records.push(readRecord({ store, layout: at.layout }, ticket)!.action.kind);
      limited = pass === 1;
      if (pass === 1) at.jira.act.comment(issue.id, 'Go on', 'ana');
      if (pass === 5) stop();
    });
    expect(code).toBe(0);
    expect(records).toEqual(['triggered', 'triggered', 'triggered', 'comment', 'comment']);
    expect(eventsOf(store, ticket).map(({ kind }) => kind)).toEqual(['triggered', 'comment']);
    expect(err.split('\n')).toEqual([expect.stringContaining(`${REPO}: GitHub asks to wait until`)]);
    store.close();
  });
});
