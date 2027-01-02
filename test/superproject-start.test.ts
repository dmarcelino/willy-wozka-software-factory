// What is checked before a run of a ticket of a superproject starts: docs/superprojects.md.
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EngineRefused } from '../src/engine/engine.ts';
import { latestRun } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import { TOKEN } from './stand-in-github.ts';
import { API, APP, commitSubmodules, headOf, OTHER, PLATFORM, SECRETS, TICKET } from './superproject-at.ts';
import { stopSuperproject, superprojectEngine } from './superproject-at-github.ts';

setDefaultTimeout(60_000);
afterEach(stopSuperproject);
type At = Awaited<ReturnType<typeof superprojectEngine>>;

const started = async (at: At, ticket = TICKET) => {
  const result = await at.start(at.event(ticket), ticket);
  expect(result).toMatchObject({ started: true, run: { state: 'succeeded' } });
};
/** Nothing was admitted or made, and nothing was posted. */
async function refused(at: At, check: string, ...says: string[]): Promise<void> {
  const before = latestRun(at.store, TICKET)?.id;
  const id = at.event();
  const error = await at.start(id).then(() => undefined, (error: Error) => error);
  expect(error).toBeInstanceOf(EngineRefused);
  expect((error as EngineRefused).check).toBe(check as EngineRefused['check']);
  for (const text of says) expect(error!.message).toContain(text);
  expect(at.isNew(id)).toBe(true);
  expect(latestRun(at.store, TICKET)?.id).toBe(before!);
  if (before === undefined) {
    expect(worktreesOf(at.store, TICKET)).toEqual([]);
    expect(findSandbox(at.store, TICKET, 'work')).toBeUndefined();
    expect(existsSync(at.folder())).toBe(false);
  }
  for (const gitHub of Object.values(at.gitHubs)) expect(gitHub.comments).toEqual([]);
}
const readOnly = (at: At) => worktreesOf(at.store, TICKET).map(part => [part.repo, part.readOnly]);

describe('the app of the owner', () => {
  test('not installed on a submodule that the ticket may change: no run, and the message names that repo; control: installed there too, it starts', async () => {
    const at = await superprojectEngine();
    at.config([API, APP], 'apps: { acme: { id: 123456 } }\n');
    const app = at.platform.app({ id: 123456, repos: ['acme/platform', 'acme/platform-app'] });
    for (const gitHub of Object.values(at.gitHubs)) if (gitHub !== at.platform) gitHub.apps.push(app);
    await refused(at, 'token', `is not installed on ${API}`, 'Install it there');
    app.repos.push('acme/platform-api');
    await started(at);
  });

  test('one that is only for reading does not need it', async () => {
    const at = await superprojectEngine({ open: [API], noToken: [API] });
    at.config([API, APP], 'apps: { acme: { id: 123456 } }\n');
    const app = at.platform.app({ id: 123456, repos: ['acme/platform', 'acme/platform-app'] });
    at.app.apps.push(app);
    await started(at);
    expect(readOnly(at)).toContainEqual([API, true]);
  });
});

describe('the tokens', () => {
  test('with all three, the run starts and works in all three repos', async () => {
    const at = await superprojectEngine();
    at.step('cat libs/api/src/api.ts services/app/latest.txt > seen.txt');
    await started(at);
    expect(readFileSync(join(at.folder(), 'seen.txt'), 'utf8')).toBe('latest\nlatest\n');
    expect(readOnly(at)).toEqual([[PLATFORM, false], [API, false], [APP, false]]);
    // The one that nobody listed is named.
    expect(at.said.join('\n')).toContain('libs/secrets');
    expect(JSON.parse(readFileSync(join(at.folder(), '.wozka/in/repos.json'), 'utf8'))).toEqual({
      repos: [{ repo: PLATFORM, folder: '.', mayChange: true }, { repo: API, folder: 'libs/api', mayChange: true }, { repo: APP, folder: 'services/app', mayChange: true }],
      empty: ['libs/secrets'],
    });
  });

  test("one that GitHub does not take any more: no run, and the message names that repo and how to replace it", async () => {
    const at = await superprojectEngine();
    at.api.intercept = () => Response.json({ message: 'Bad credentials' }, { status: 401 });
    await refused(at, 'token', API, 'Put another in its place');
    at.api.intercept = undefined;
    await started(at);
  });

  test('a public submodule without one is only for reading', async () => {
    const at = await superprojectEngine({ open: [API], noToken: [API] });
    await started(at);
    expect(readOnly(at)).toEqual([[PLATFORM, false], [API, true], [APP, false]]);
    expect(JSON.parse(readFileSync(join(at.folder(), '.wozka/in/repos.json'), 'utf8')).repos[1]).toEqual({ repo: API, folder: 'libs/api', mayChange: false });
    // It stays so when a token comes later.
    at.without.clear();
    await started(at);
    expect(readOnly(at)[1]).toEqual([API, true]);
  });

  test('escape: one that got a token meanwhile, whose CI nobody looked at: no run; control: once it may, or when it is only read, it starts', async () => {
    const asked: string[] = [];
    const cleared = new Set<string>();
    const at = await superprojectEngine({ open: [PLATFORM, API, APP], noToken: [API] }, {
      ciAllowsRepo: repo => {
        asked.push(repo);
        return cleared.has(repo);
      },
    });
    cleared.add(APP);
    await started(at, OTHER);
    expect(asked).toEqual([APP]);
    at.without.clear();
    await refused(at, 'submodules', `can push to ${API}`, 'what its CI gives to code that nobody read');
    // The ticket from before only reads it, as was recorded.
    await started(at, OTHER);
    cleared.add(API);
    await started(at);
    expect(readOnly(at)).toEqual([[PLATFORM, false], [API, false], [APP, false]]);
  });

  test('one of another GitHub account: no run, as wozka watch does not read that repo; control: with one of the same account it starts', async () => {
    const at = await superprojectEngine();
    const same = at.options.tokens!;
    const isRobot = (request: Request) => request.headers.get('authorization')?.includes('robot-token') === true;
    at.platform.intercept = request => (isRobot(request) ? Response.json({ id: 9001, login: 'acme-robot', type: 'User' }) : undefined);
    at.api.intercept = async request => (isRobot(request) ? await fetch(`${at.api.address}${new URL(request.url).pathname.slice('/api'.length)}`, { headers: { authorization: `Bearer ${TOKEN}` } }) : undefined);
    let robot = true;
    (at.engine as unknown as { options: { tokens: typeof same } }).options.tokens = async repo => (robot && repo === API ? 'robot-token' : await same(repo));
    await refused(at, 'submodules', API, 'acme-robot', 'ana');
    robot = false;
    await started(at);
  });

  test('a submodule that is not public without one: no run, and the message says how to add it', async () => {
    const at = await superprojectEngine({ noToken: [API] });
    await refused(at, 'token', `There is no GitHub token for ${API}`, `wozka credential set github-token ${API}`);
    at.without.clear();
    await started(at);
  });
});

describe('who can see the repos', () => {
  test('escape: private code in a public ticket', async () => {
    const at = await superprojectEngine({ open: [PLATFORM] });
    await refused(at, 'submodules', API, 'is public, but its submodule');
    // Control: with both private, it starts.
    at.platform.isPublic = false;
    await started(at);
  });

  test('the same for a triage: no copy is made', async () => {
    const at = await superprojectEngine({ open: [PLATFORM] });
    const error = await at.engine.start({ event: at.event(), workflow: 'triage', triage: { repo: PLATFORM } }).then(() => undefined, (error: Error) => error);
    expect((error as EngineRefused).check).toBe('submodules');
    expect(findSandbox(at.store, TICKET, 'triage')).toBeUndefined();
    expect(existsSync(at.clone(API).dir)).toBe(false);
  });

  test('a public submodule of a private superproject is only for reading, also with a token', async () => {
    const at = await superprojectEngine({ open: [API] });
    await started(at);
    expect(readOnly(at)).toEqual([[PLATFORM, false], [API, true], [APP, false]]);
  });

  test('all public: each may be changed', async () => {
    const at = await superprojectEngine({ open: [PLATFORM, API, APP] });
    await started(at);
    expect(readOnly(at)).toEqual([[PLATFORM, false], [API, false], [APP, false]]);
  });

  test('one that becomes public later stops the ticket', async () => {
    const at = await superprojectEngine();
    await started(at);
    at.api.isPublic = true;
    await refused(at, 'submodules', `${API} is public now`);
    at.api.isPublic = false;
    await started(at);
  });
});

describe('the list', () => {
  test('one that is not listed any more stops its ticket, and one that is listed later is for the next', async () => {
    const at = await superprojectEngine({ listed: [API] });
    await started(at);
    at.config([API, APP]);
    await started(at);
    expect(worktreesOf(at.store, TICKET).map(({ repo }) => repo)).toEqual([PLATFORM, API]);
    await started(at, OTHER);
    expect(worktreesOf(at.store, OTHER).map(({ repo }) => repo)).toEqual([PLATFORM, API, APP]);
    at.config([APP]);
    await refused(at, 'submodules', API, 'no longer');
  });

  test('a ticket from before any was listed goes on alone', async () => {
    const at = await superprojectEngine({ listed: [] });
    await started(at);
    at.config([API, APP]);
    await started(at);
    expect(worktreesOf(at.store, TICKET).map(({ repo }) => repo)).toEqual([PLATFORM]);
    expect(existsSync(join(at.folder(), '.wozka/in/repos.json'))).toBe(false);
  });

  test('one that the superproject does not have: no run, and the message says so', async () => {
    const at = await superprojectEngine();
    const pin = async (repo: string) => await headOf(at.upstreams[repo]!.dir);
    await commitSubmodules(at.upstreams[PLATFORM]!, { [APP]: { path: 'services/app', commit: await pin(APP) } });
    await at.change(PLATFORM, { 'other.txt': 'other\n' });
    await refused(at, 'submodules', `does not have the submodule ${API}`);
  });

  test('escape: a submodule that is not listed is not there, whatever token there is', async () => {
    const at = await superprojectEngine();
    at.step('ls -A libs/secrets > seen.txt');
    await started(at);
    expect(readFileSync(join(at.folder(), 'seen.txt'), 'utf8')).toBe('');
    // Control: once it is listed, the next ticket has its code.
    at.config([API, APP, SECRETS]);
    at.step('ls libs/secrets > seen.txt');
    await started(at, OTHER);
    expect(readFileSync(join(at.folder('', OTHER), 'seen.txt'), 'utf8')).toBe('secret.txt\n');
  });
});
