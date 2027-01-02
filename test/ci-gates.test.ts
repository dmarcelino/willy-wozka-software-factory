// No run starts in a repo whose CI would give secrets to code that nobody read: the spec ci-secrets, with the stand-ins for
// GitHub. `ci-gates-watch.test.ts` has the same with `wozka watch` as it runs.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CiGates, LOOK_EVERY_MS } from '../src/ci/gates.ts';
import { checkConfig } from '../src/config/machine.ts';
import { GitHub } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import { chooseRepoIn, recordJiraTicketIn } from '../src/state/jira.ts';
import { openStore, type Store } from '../src/state/store.ts';
import { recordTicket, type Ref } from '../src/state/tickets.ts';
import { recordWorktrees } from '../src/state/worktrees.ts';
import { GATE, put, workflow } from './ci-at.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';

setDefaultTimeout(120_000);

const [SHOP, API, APP] = ['github.com/acme/webshop', 'github.com/acme/api', 'github.com/acme/app'];
const SITE = 'acme.atlassian.net';
const FILE = '.github/workflows/test.yml';
const WAYS_OUT = 'Add a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_secrets accepted --project';
const KEYS = ['ci_secrets', 'ci_rights', 'ci_runners'];
const ALL = Object.fromEntries(KEYS.map(key => [key, 'accepted']));
const REFUSED = (repo: string, project = repo) => `No run starts in ${repo}: its CI would give secrets to code that an agent wrote, before anybody read it. In test.yml: the job e2e gets secrets. ${WAYS_OUT} ${project}`;
const OPEN_AGAIN = (repo: string) => `${repo}: the check found no job in its CI that gives secrets, a token that can write or a runner of the repo's own to code that nobody read. Runs start there.`;

let open: StandInGitHub[] = [];
afterEach(async () => {
  await Promise.all(open.map(one => one.stop()));
  open = [];
});

/** The gates of these projects, each repo on a stand-in of its own, with a clock of the test's. */
async function gatesOf(projects: Record<string, unknown>[], { onlyRead = [], unwatched = [], tokens = async () => TOKEN }: { onlyRead?: string[]; unwatched?: string[]; tokens?: (repo: string) => Promise<string | undefined> } = {}) {
  const jira = projects.some(({ tracker }) => tracker !== undefined) ? { jira: { [SITE]: { email: 'ana@acme.example' } } } : {};
  const configOf = (all: Record<string, unknown>[]) => checkConfig({ ...jira, projects: all });
  let config = configOf(projects);
  const gitHubs = new Map<string, StandInGitHub>();
  for (const repo of config.projects.flatMap(({ repos, submodules = [] }) => [...repos, ...submodules])) {
    const made = await standInGitHub({ repo });
    open.push(made);
    gitHubs.set(repo, made);
  }
  const store: Store = openStore(layoutOf(tempDir()));
  const [out, err]: [string[], string[]] = [[], []];
  const clock = { now: Date.parse('2026-01-05T08:00:00Z') };
  const of = (repo: string) => ({ repo, gitHub: new GitHub({ repo, tokens: () => tokens(repo), address: gitHubs.get(repo)!.address }) });
  const watched = [...gitHubs.keys()].filter(repo => !onlyRead.includes(repo) && !unwatched.includes(repo)).map(of);
  const gates = new CiGates({ repos: watched, onlyRead: onlyRead.map(repo => ({ ...of(repo), superproject: SHOP })), store, config, out: line => out.push(line), err: line => err.push(line), signal: new AbortController().signal, now: () => clock.now });
  return {
    gates, store, out, err, clock, gitHub: (repo = SHOP) => gitHubs.get(repo)!,
    set: (all: Record<string, unknown>[]) => void (config = configOf(all)),
    look: () => gates.look(config),
    /** 10 minutes later. */
    later: async () => {
      clock.now += LOOK_EVERY_MS;
      await gates.look(config);
    },
    allows: (repo = SHOP, key = '12', alone = false) => {
      recordTicket(store, { tracker: repo, key });
      return gates.allows({ tracker: repo, key }, alone);
    },
  };
}

describe('per repo', () => {
  test('escape: a job with secrets refuses the repo, with one line; control: with GITHUB_TOKEN it does not', async () => {
    const at = await gatesOf([{ repo: SHOP }, { repo: API }]);
    await put(at.gitHub(), { [FILE]: workflow() });
    await put(at.gitHub(API), { [FILE]: workflow({ secret: 'GITHUB_TOKEN' }) });
    await at.look();
    await at.look();
    await at.later();
    expect([at.allows(), at.allows(API)]).toEqual([false, true]);
    expect([at.out, at.err]).toEqual([[], [REFUSED(SHOP)]]);
  });

  test('the message is the one of docs/poller.md', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await put(at.gitHub(), { [FILE]: `${workflow()}  deploy-preview:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "\${{ secrets.DEPLOY_KEY }}"\n` });
    await at.look();
    const docs = readFileSync(join(import.meta.dir, '..', 'docs', 'poller.md'), 'utf8');
    expect(at.err).toEqual([expect.stringContaining('the jobs e2e and deploy-preview get secrets.')]);
    expect(docs).toContain(`\n${at.err[0]}\n`);
  });

  test('why a condition or an environment is no gate, and a file that cannot be read', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    const lines: string[] = [];
    const next = async (text: string) => {
      await put(at.gitHub(), { [FILE]: text });
      await at.later();
      lines.push(at.err.at(-1)!.replace(`No run starts in ${SHOP}: its CI `, '').replace(` ${WAYS_OUT} ${SHOP}`, '').replace(' to code that an agent wrote, before anybody read it.', ':'));
    };
    await next(workflow({ more: "if: contains(github.event.pull_request.labels.*.name, 'ci-ok')" }));
    await next(workflow({ more: "if: vars.CI == 'on'" }));
    await next(workflow({ more: 'environment: ci' }));
    at.gitHub().environments.set('ci', []);
    await next(workflow({ more: 'environment: { name: ci }' }));
    await next('on: [');
    expect(lines).toEqual([
      'would give secrets: In test.yml: the job e2e gets secrets. The condition of e2e is still true after the next push.',
      'may give secrets: In test.yml: the job e2e gets secrets. Whether e2e runs could not be judged from its condition.',
      'would give secrets: In test.yml: the job e2e gets secrets. GitHub shows no environment ci: it is not there, or the token needs "Read-only" for Actions to see it.',
      'would give secrets: In test.yml: the job e2e gets secrets. The environment ci has no required reviewers.',
      `may give secrets, a token that can write and a runner of the repo's own: test.yml could not be judged: it is no YAML that can be read. Make test.yml a workflow that can be judged, or accept the risk with: ${KEYS.map(key => `wozka config set ${key} accepted --project ${SHOP}`).join(' and ')}`,
    ]);
    expect(at.allows()).toBe(false);
  });

  test('escape: names from the workflow cannot write to the terminal', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await put(at.gitHub(), { [FILE]: workflow({ job: '"e2e\\e[2J\\nRuns start"' }) });
    await at.look();
    expect(at.err[0]).toContain('the job e2e\\u{1b}[2J\\u{a}Runs start gets secrets.');
  });

  test('added and taken away while it runs: after 10 minutes, and not before', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await at.look();
    expect(at.allows()).toBe(true);
    await put(at.gitHub(), { [FILE]: workflow() });
    at.clock.now += LOOK_EVERY_MS - 1;
    await at.look();
    expect(at.allows()).toBe(true);
    at.clock.now += 1;
    await at.look();
    expect(at.allows()).toBe(false);
    await put(at.gitHub(), { [FILE]: workflow({ more: GATE }) });
    await at.later();
    expect(at.allows()).toBe(true);
    expect([at.out, at.err]).toEqual([[OPEN_AGAIN(SHOP)], [REFUSED(SHOP)]]);
  });

  test('no answer for one of two repos: the other starts, and the first is asked at the next pass', async () => {
    const at = await gatesOf([{ repo: SHOP }, { repo: API }]);
    at.gitHub().intercept = () => new Response('{"message":"Oops"}', { status: 502 });
    await at.look();
    await at.look();
    expect([at.allows(), at.allows(API)]).toEqual([false, true]);
    expect(at.err).toEqual([expect.stringMatching(/^No run starts in github\.com\/acme\/webshop until its workflows are read\. .*502/)]);
    at.gitHub().intercept = undefined;
    await at.look();
    expect(at.allows()).toBe(true);
    expect(at.out).toEqual([OPEN_AGAIN(SHOP)]);
  });

  test('escape: an answer of before does not count when a later look gets none', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await at.look();
    at.gitHub().intercept = () => new Response('', { status: 500 });
    await at.later();
    expect(at.allows()).toBe(false);
  });

  test('GitHub asks to wait: it is not asked before', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    const until = Date.now() + 60_000;
    at.clock.now = Date.now();
    at.gitHub().intercept = () => new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(until / 1000)) } });
    await at.look();
    at.gitHub().intercept = undefined;
    at.gitHub().requests.length = 0;
    await at.look();
    expect([at.allows(), at.gitHub().requests]).toEqual([false, []]);
    at.clock.now = until + 5_000;
    await at.look();
    expect(at.allows()).toBe(true);
  });

  test('another CI system is named once, and refuses nothing', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await put(at.gitHub(), { '.circleci/config.yml': 'version: 2.1\n' });
    await at.look();
    await at.later();
    expect(at.allows()).toBe(true);
    expect(at.err).toEqual([`${SHOP}: which secrets .circleci/config.yml gives to code that nobody read cannot be seen from here. Look at the settings of that CI system (docs/github.md, "Secrets in CI").`]);
  });
});

describe('accepted', () => {
  test('for one project only, from the next pass, with the jobs named; and taken back', async () => {
    const at = await gatesOf([{ repo: SHOP }, { repo: API }]);
    for (const repo of [SHOP, API]) await put(at.gitHub(repo), { [FILE]: workflow() });
    await at.look();
    expect([at.allows(), at.allows(API)]).toEqual([false, false]);
    at.set([{ repo: SHOP, ci_secrets: 'accepted' }, { repo: API }]);
    await at.look();
    expect([at.allows(), at.allows(API)]).toEqual([true, false]);
    expect(at.err.at(-1)).toBe(`${SHOP}: you accepted that its CI gives secrets to code nobody read. In test.yml: the job e2e gets secrets.`);
    at.set([{ repo: SHOP }, { repo: API }]);
    await at.look();
    expect(at.allows()).toBe(false);
    expect(at.err).toEqual([REFUSED(SHOP), REFUSED(API), expect.stringContaining('you accepted'), REFUSED(SHOP)]);
  });

  test('all three: also when GitHub gives no answer; escape: one of them does not cover that', async () => {
    const at = await gatesOf([{ repo: SHOP, ...ALL }]);
    at.gitHub().intercept = () => new Response('', { status: 500 });
    await at.look();
    expect(at.allows()).toBe(true);
    expect(at.err).toEqual([expect.stringContaining('its workflows could not be read')]);
    at.set([{ repo: SHOP, ci_secrets: 'accepted' }]);
    await at.look();
    expect(at.allows()).toBe(false);
  });

  test('a mistake about it is refused, with the project and what to write', () => {
    const mistake = (project: object, top: object = {}) => {
      try {
        checkConfig({ projects: [{ repo: SHOP, ...project }], ...top });
        return 'taken';
      } catch (error) {
        return (error as Error).message;
      }
    };
    for (const key of KEYS) {
      expect(mistake({ [key]: true })).toBe(`The machine configuration: The project ${SHOP}: \`${key}\` can only be \`accepted\`. Write that, or remove the key`);
      for (const value of ['yes', 'Accepted', 'self-hosted', null, ['accepted'], '']) expect(mistake({ [key]: value })).toContain('can only be `accepted`');
      expect(mistake({}, { [key]: 'accepted' })).toContain(`\`${key}\``);
      expect(mistake({ [key]: 'accepted' })).toBe('taken');
    }
  });

  const RIGHTS = `No run starts in ${SHOP}: its CI may give a token that can write to code that an agent wrote, before anybody read it. In test.yml: the job e2e states no rights, and neither does its workflow. Add \`permissions: { contents: read }\` to test.yml, or a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_rights accepted --project ${SHOP}`;
  const plain = (more: Parameters<typeof workflow>[0] = {}) => workflow({ secret: 'GITHUB_TOKEN', ...more });

  test('refused for rights alone, with the block to add; accepted while it runs, and named as accepted; fixed', async () => {
    const at = await gatesOf([{ repo: SHOP }]);
    await put(at.gitHub(), { [FILE]: plain({ rights: '' }) });
    await at.look();
    await at.look();
    expect([at.allows(), at.err]).toEqual([false, [RIGHTS]]);
    at.set([{ repo: SHOP, ci_rights: 'accepted' }]);
    await at.look();
    await at.look();
    expect([at.allows(), at.err.slice(1)]).toEqual([true, [`${SHOP}: you accepted that its CI may give a token that can write to code nobody read. In test.yml: the job e2e states no rights, and neither does its workflow.`]]);
    at.set([{ repo: SHOP }]);
    await put(at.gitHub(), { [FILE]: plain() });
    await at.later();
    expect([at.allows(), at.err.length, at.out]).toEqual([true, 2, [OPEN_AGAIN(SHOP)]]);
  });

  test('escape: one kind accepted, another found; both are named, each once; control: with the other key too', async () => {
    const at = await gatesOf([{ repo: SHOP, ci_runners: 'accepted' }]);
    await put(at.gitHub(), { [FILE]: plain({ runner: 'self-hosted', rights: '{ contents: write }' }) });
    await at.look();
    await at.later();
    expect(at.allows()).toBe(false);
    expect(at.err).toEqual([
      `No run starts in ${SHOP}: its CI would give a token that can write to code that an agent wrote, before anybody read it. In test.yml: the job e2e gets a token that can write (contents). Add \`permissions: { contents: read }\` in the place of its rights in test.yml, or a gate to the job (docs/github.md, "Secrets in CI"), or accept the risk with: wozka config set ci_rights accepted --project ${SHOP}`,
      `${SHOP}: you accepted that its CI gives a runner of the repo's own to code nobody read. In test.yml: the job e2e runs on a runner of the repo's own (self-hosted).`,
    ]);
    at.set([{ repo: SHOP, ci_runners: 'accepted', ci_rights: 'accepted' }]);
    await at.look();
    expect(at.allows()).toBe(true);
    expect(at.err).toHaveLength(3);
    // The rights are fixed, and the runner is still there: the repo opens again with a line of its own.
    at.set([{ repo: SHOP, ci_runners: 'accepted' }]);
    await at.look();
    await put(at.gitHub(), { [FILE]: plain({ runner: 'self-hosted' }) });
    await at.later();
    expect([at.allows(), at.out]).toEqual([true, [`${SHOP}: you accepted what is left of what its CI gives to code that nobody read. Runs start there.`]]);
  });

  test('escape: `ci_secrets` from before rights counted; control: with a block that only reads', async () => {
    const at = await gatesOf([{ repo: SHOP, ci_secrets: 'accepted' }]);
    await put(at.gitHub(), { [FILE]: workflow({ rights: '' }) });
    await at.look();
    expect([at.allows(), at.err]).toEqual([false, [RIGHTS, `${SHOP}: you accepted that its CI gives secrets to code nobody read. In test.yml: the job e2e gets secrets.`]]);
    await put(at.gitHub(), { [FILE]: workflow() });
    await at.later();
    expect(at.allows()).toBe(true);
  });

  test('escape: a file that cannot be judged, with one key; control: with all three', async () => {
    const at = await gatesOf([{ repo: SHOP, ci_secrets: 'accepted' }]);
    await put(at.gitHub(), { [FILE]: 'on: [' });
    await at.look();
    expect(at.allows()).toBe(false);
    expect(at.err).toEqual([expect.stringMatching(/^No run starts in .*test\.yml could not be judged: it is no YAML that can be read\./)]);
    at.set([{ repo: SHOP, ...ALL }]);
    await at.look();
    expect(at.allows()).toBe(true);
    expect(at.err.at(-1)).toStartWith(`${SHOP}: you accepted that its CI may give secrets, a token that can write and a runner of the repo's own to code nobody read. test.yml could not be judged`);
  });
});

describe('a ticket in several repos', () => {
  const superproject = [{ repo: SHOP, submodules: [API, APP] }];
  const parts = (at: { store: Store }, readOnly: string[]) => {
    recordTicket(at.store, { tracker: SHOP, key: '12' });
    recordWorktrees(at.store, { tracker: SHOP, key: '12' }, [SHOP, API].map(repo => ({ repo, branch: 'wozka/12-cart', base: 'main', folder: 'x', ownBranch: true, path: repo === SHOP ? '' : 'api', readOnly: readOnly.includes(repo) })));
  };

  test('escape: the repo of a submodule that its tickets push to; the message names the project', async () => {
    const at = await gatesOf(superproject);
    await put(at.gitHub(APP), { [FILE]: workflow() });
    await at.look();
    expect([at.allows(SHOP), at.allows(API)]).toEqual([false, true]);
    expect(at.err).toEqual([REFUSED(APP, SHOP)]);
  });

  test('a ticket that is worked on alone: only its own repo counts; escape: that one does', async () => {
    const at = await gatesOf(superproject);
    await put(at.gitHub(APP), { [FILE]: workflow() });
    await at.look();
    expect([at.allows(SHOP, '12', true), at.allows(SHOP, '12')]).toEqual([true, false]);
    await put(at.gitHub(SHOP), { [FILE]: workflow() });
    await at.later();
    expect(at.allows(SHOP, '12', true)).toBe(false);
  });

  test('no answer whether tickets only read a submodule: they wait, one line says why, and it is asked at the next pass', async () => {
    const at = await gatesOf(superproject, { onlyRead: [APP] });
    at.gitHub(APP).isPublic = true;
    await at.look();
    expect(at.allows()).toBe(true);
    at.gitHub(APP).intercept = () => new Response('{"message":"Oops"}', { status: 502 });
    await at.later();
    await at.look();
    expect([at.allows(), at.allows(SHOP, '12', true)]).toEqual([false, true]);
    expect(at.err).toEqual([expect.stringMatching(/^No new ticket of github\.com\/acme\/webshop starts until it is known whether it can push to github\.com\/acme\/app\. .*502/)]);
    at.gitHub(APP).intercept = undefined;
    await at.look();
    expect(at.allows()).toBe(true);
    expect([at.out, at.err.length]).toEqual([[`${APP}: tickets of ${SHOP} still only read it, so it keeps no run from starting.`], 1]);
    // With every risk accepted nothing waits, so nothing is said.
    at.set([{ ...superproject[0]!, ...ALL }]);
    at.gitHub(APP).intercept = () => new Response('', { status: 502 });
    await at.later();
    expect([at.allows(), at.err.length]).toEqual([true, 1]);
  });

  test('GitHub asks to wait before it says whether tickets only read a submodule: it is not asked before', async () => {
    const at = await gatesOf(superproject, { onlyRead: [APP] });
    at.gitHub(APP).isPublic = true;
    at.clock.now = Date.now();
    await at.look();
    const until = Date.now() + 2 * LOOK_EVERY_MS;
    at.gitHub(APP).intercept = () => new Response('{"message":"API rate limit exceeded"}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(until / 1000)) } });
    await at.later();
    at.gitHub(APP).intercept = undefined;
    at.gitHub(APP).requests.length = 0;
    await at.look();
    expect([at.allows(), at.gitHub(APP).requests]).toEqual([false, []]);
    at.clock.now = until + 5_000;
    await at.look();
    expect(at.allows()).toBe(true);
  });

  test('control: a submodule that tickets only read; escape: once it has a token, they do not', async () => {
    let token: string | undefined;
    const at = await gatesOf(superproject, { onlyRead: [APP], tokens: async repo => (repo === APP ? token : TOKEN) });
    await put(at.gitHub(APP), { [FILE]: workflow() });
    await at.look();
    await at.later();
    expect([at.allows(), at.err]).toEqual([true, []]);
    token = TOKEN;
    await at.later();
    expect(at.allows()).toBe(false);
    expect(at.err).toEqual([`No run starts in ${APP}: it is not watched, so nobody looked at what its CI gives to code that nobody read. Start wozka watch again.`]);
    // Public, while the superproject is not: with a token too, tickets only read it.
    at.gitHub(APP).isPublic = true;
    await at.later();
    expect(at.allows()).toBe(true);
    at.gitHub(SHOP).isPublic = true;
    await at.later();
    expect(at.allows()).toBe(false);
  });

  test('escape: for one repo, asked when a run starts: one that was only read is refused at once, and not after 10 minutes', async () => {
    const at = await gatesOf(superproject, { onlyRead: [APP] });
    await put(at.gitHub(API), { [FILE]: workflow() });
    await at.look();
    expect([SHOP, API, APP].map(repo => at.gates.allowsRepo(repo))).toEqual([true, false, false]);
    expect(at.err.at(-1)).toBe(`No run starts in ${APP}: it is not watched, so nobody looked at what its CI gives to code that nobody read. Start wozka watch again.`);
    at.set([{ ...superproject[0]!, ...ALL }]);
    await at.look();
    expect([API, APP].map(repo => at.gates.allowsRepo(repo))).toEqual([true, true]);
  });

  test('with a worktree, its parts count: one that is only read does not, and one of another repo is not asked', async () => {
    const at = await gatesOf(superproject);
    await put(at.gitHub(API), { [FILE]: workflow() });
    await put(at.gitHub(APP), { [FILE]: workflow() });
    await at.look();
    parts(at, [API]);
    expect([at.allows(SHOP, '12'), at.allows(SHOP, '13')]).toEqual([true, false]);
    const other = await gatesOf(superproject);
    await put(other.gitHub(API), { [FILE]: workflow() });
    await other.look();
    parts(other, []);
    expect(other.allows(SHOP, '12')).toBe(false);
  });

  test('escape: a repo that is not watched, and one that is not in the configuration any more', async () => {
    const at = await gatesOf(superproject, { unwatched: [API] });
    await at.look();
    expect([at.allows(), at.allows()]).toEqual([false, false]);
    at.set([{ repo: API }]);
    await at.look();
    expect(at.allows()).toBe(false);
    expect(at.err).toEqual([
      `No run starts in ${API}: it is not watched, so nobody looked at what its CI gives to code that nobody read. Start wozka watch again.`,
      `No run starts in ${SHOP}: it is not in the machine configuration any more.`,
    ]);
  });

  test('a Jira ticket: before its repo is chosen only when every repo is refused, and then by its repo', async () => {
    const at = await gatesOf([{ repos: [SHOP, API], tracker: { jira: SITE, project: 'PLAT' } }]);
    await put(at.gitHub(API), { [FILE]: workflow() });
    await at.look();
    const ref = (key: string): Ref => {
      const made = { tracker: SITE, key };
      recordTicket(at.store, made);
      at.store.transaction(db => recordJiraTicketIn(db, made, { issueId: key.slice(5) }));
      return made;
    };
    const [one, two, three] = [ref('PLAT-1'), ref('PLAT-2'), ref('PLAT-3')];
    at.store.transaction(db => chooseRepoIn(db, two, SHOP));
    at.store.transaction(db => chooseRepoIn(db, three, API));
    expect([one, two, three].map(ticket => at.gates.allows(ticket))).toEqual([true, true, false]);
    await put(at.gitHub(SHOP), { [FILE]: workflow() });
    await at.later();
    expect(at.gates.allows(one)).toBe(false);
  });
});
