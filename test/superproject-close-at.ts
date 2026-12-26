// Ticket 12 of a superproject in `review` with a pull request in each repo that changed, the poller for its repos, and a
// dispatcher as `wozka watch` makes it: for the superproject-close tests. ana is the developer.
import { expect } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CloseOptions } from '../src/close/close.ts';
import { Dispatcher, type DispatchOptions } from '../src/dispatch/dispatch.ts';
import { ArchonEngine } from '../src/engine/archon-engine.ts';
import { GitHub } from '../src/github/api.ts';
import { commitWork, openPullRequest, pushWork } from '../src/host-steps/host-steps.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { eventsOf, finishEventIn, recordEvent } from '../src/state/events.ts';
import { runsOf } from '../src/state/runs.ts';
import { findSandbox } from '../src/state/sandboxes.ts';
import { recordThread } from '../src/state/threads.ts';
import { findTicket, moveTicket } from '../src/state/tickets.ts';
import { worktreesOf } from '../src/state/worktrees.ts';
import { AUTHOR } from './git-repos.ts';
import { writeFiles } from './ticket-factory.ts';
import { API, APP, PLATFORM, TICKET } from './superproject-at.ts';
import { type SuperprojectAtGitHub, superprojectEngine } from './superproject-at-github.ts';
import { TOKEN } from './stand-in-github.ts';

/** What the ticket changes in each repo by default: a file of the submodule `platform-api`, and one of the superproject. */
export const CHANGES: Record<string, string> = { 'libs/api/src/api.ts': 'new\n', 'docs/orders.md': 'orders\n' };
export const APP_CHANGE: Record<string, string> = { 'services/app/app.ts': 'new\n' };

export async function inReview(changes: Record<string, string> = CHANGES, how: SuperprojectAtGitHub & { draft?: boolean } = {}) {
  const at = await superprojectEngine({ opened: true, ...how }, { raiseAgain: false });
  const { store, options } = at;
  at.platform.act.issue({ title: 'Export orders', by: 'bob', number: 12 });
  recordThread(store, TICKET, TICKET, 'issue', at.platform.now());
  // The trigger, as the poller records it: comments and reviews count from its time on.
  recordEvent(store, { tracker: PLATFORM, key: 'triggered-9000', ticket: TICKET, thread: '12', kind: 'triggered', actor: at.platform.people.get('ana')!.id, happenedAt: at.platform.now(), via: 'label' });
  store.transaction(db => finishEventIn(db, eventsOf(store, TICKET)[0]!.id));
  writeFiles(at.layout.workflows, { 'review-fix.yaml': 'name: review-fix\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n' });
  const step = (script: string) => writeFileSync(join(at.archon.home, 'steps', 'review-fix'), script);
  step('true');

  const clients = Object.fromEntries([API, APP, PLATFORM].map(repo => [repo, new GitHub({ repo, tokens: async () => TOKEN, address: at.address })]));
  const who = (repo: string) => ({ developer: at.gitHubs[repo]!.people.get('ana')!.id, people: new Set<number>() });
  const readers = [API, APP, PLATFORM].map((repo): RepoReader => ({
    repo, gitHub: clients[repo]!, store, layout: at.layout, who: who(repo), labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: () => {},
    ...(repo !== PLATFORM && { superproject: PLATFORM }), gitHubOf: other => ({ gitHub: clients[other]!, who: who(other) }),
  }));
  /** A pass of the poller: the submodules first, as `wozka watch` reads them. */
  const poll = async () => {
    for (const reader of readers) await readRepo(reader);
  };
  await poll();

  /** Commits, pushes and opens a pull request in each changed repo, as the steps of a run do. */
  const propose = async (files: Record<string, string>, { open = true, draft = false } = {}) => {
    at.write(files);
    await commitWork(options, TICKET, { author: AUTHOR, text: at.text('commit.md', 'Export the orders') });
    await pushWork(options, TICKET);
    if (open) await openPullRequest(options, TICKET, { text: at.text('pull-request.md', 'Export orders'), draft });
  };
  moveTicket(store, TICKET, 'triage', 'build');
  if (Object.keys(changes).length > 0) await propose(changes, { draft: how.draft });
  const pullOf = (repo: string) => at.gitHubs[repo]!.pulls.at(-1)!.number;

  const [out, err]: [string[], string[]] = [[], []];
  const dispatcherOf = (more: Partial<DispatchOptions> = {}) =>
    new Dispatcher({ ciAllows: () => true, ...options, engine: at.engine, say: line => err.push(line), out: line => out.push(line), err: line => err.push(line), stopRuns: () => at.engine.stop(), cleanUp: () => at.engine.cleanUp(), ...more });
  const dispatcher = dispatcherOf();
  /** What `wozka watch` is after a restart: an engine and a dispatcher of their own. */
  const restarted = () => {
    const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...options, archon: at.archon, sbx: at.sbx.program, pollMs: 100, graceMs: 5_000, warn: () => {}, raiseAgain: false });
    return dispatcherOf({ engine, stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
  };
  const start = async (by = dispatcher) => {
    await poll();
    await by.pass();
  };
  const pass = async (by = dispatcher) => {
    await start(by);
    await by.settled();
  };
  const mark = (name: string) => join(at.archon.home, `mark-${name}`);
  return {
    ...at, step, poll, propose, pullOf, out, err, dispatcher, dispatcherOf, restarted, start, pass, mark,
    close: { ...options, engine: at.engine, say: (line: string) => void err.push(line) } satisfies CloseOptions as CloseOptions,
    /** A run of `review-fix` that says it works, and ends with `then` once `go` is called. */
    holding: (then = 'true') => step(`touch "${mark('fixing')}"; while [ ! -f "${mark('go')}" ]; do sleep 0.05; done; ${then}`),
    isFixing: () => existsSync(mark('fixing')),
    go: () => writeFileSync(mark('go'), ''),
    stage: () => findTicket(store, TICKET)?.stage,
    runs: () => runsOf(store, TICKET).filter(({ workflow }) => workflow === 'review-fix').map(({ state }) => state),
    events: (kind: string) => eventsOf(store, TICKET).filter(event => event.kind === kind).map(({ state }) => state),
    read: (name: string) => readFileSync(join(at.folder(), name), 'utf8'),
    /** The comments the factory posted, by repo. */
    said: (repo: string) => at.gitHubs[repo]!.comments.filter(({ user }) => user.login === 'ana').map(({ number, body }) => ({ number, body })),
    issue: () => at.platform.issues.find(({ number }) => number === 12)!,
    /** What GitHub does when a person merges: a squash of the pull request's change on the base branch, or a merge commit. */
    merge: async (repo: string, { squash = false, number }: { squash?: boolean; number?: number } = {}) => {
      const gitHub = at.gitHubs[repo]!;
      const pull = gitHub.pulls.find(one => one.number === (number ?? gitHub.pulls.at(-1)!.number))!;
      const [head, main] = [(await gitHub.git.text(['rev-parse', `refs/heads/${pull.head}`])).trim(), (await gitHub.git.text(['rev-parse', 'refs/heads/main'])).trim()];
      const tree = (await gitHub.git.text(['merge-tree', '--write-tree', main, head])).trim();
      const made = (await gitHub.git.text(['commit-tree', tree, '-p', main, ...(squash ? [] : ['-p', head]), '-m', 'merged'], { author: AUTHOR })).trim();
      await gitHub.git.text(['update-ref', 'refs/heads/main', made]);
      gitHub.act.merge(pull.number, 'bob');
      return head;
    },
  };
}
export type InReview = Awaited<ReturnType<typeof inReview>>;

/** Whether the worktree of the API is at the latest commit of its base branch, as after its pull request was settled or dropped. */
export const isBack = async (at: InReview) => (await at.git('libs/api').text(['rev-parse', 'HEAD'])).trim() === (await at.onGitHub(API, 'main'));

/** Nothing of the ticket is left, on GitHub or on this machine. */
export const isGone = async (at: InReview) => {
  expect([await at.onGitHub(PLATFORM), await at.onGitHub(API)]).toEqual(['', '']);
  expect(worktreesOf(at.store, TICKET)).toEqual([]);
  expect(existsSync(at.folder())).toBe(false);
  expect(findSandbox(at.store, TICKET, 'work')).toBeUndefined();
};
