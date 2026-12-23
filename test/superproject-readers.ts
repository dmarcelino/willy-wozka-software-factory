// The pollers of a superproject and its two submodules, each repo on a stand-in for GitHub of its own. The stand-ins give
// the same numbers and ids, so a comparison by number alone shows. People: `ana` is the developer, `rui-acme` is on the
// project's list, `bob` can write to every repo, `eve` can read.
import { writeFileSync } from 'node:fs';
import { GitHub, type GitHubError } from '../src/github/api.ts';
import { layoutOf } from '../src/layout.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import type { Labels } from '../src/poller/rules.ts';
import { readRecord } from '../src/poller/thread.ts';
import { watch, type WatchOptions } from '../src/poller/watch.ts';
import { eventsOf } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { recordThread } from '../src/state/threads.ts';
import type { Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';
import { API, APP, PLATFORM } from './superproject-at.ts';

const LABELS: Labels = { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' };

let open: StandInGitHub[] = [];
/** For `afterEach` of a test file: stops the stand-ins that `superprojectReaders` started. */
export async function stopReaders(): Promise<void> {
  await Promise.all(open.map(one => one.stop()));
  open = [];
}

export async function superprojectReaders() {
  const at = new Map<string, StandInGitHub>();
  for (const repo of [PLATFORM, API, APP]) {
    const gitHub = await standInGitHub({ repo });
    open.push(gitHub);
    gitHub.person('rui-acme');
    at.set(repo, gitHub);
  }
  const gitHub = (repo: string) => at.get(repo)!;
  const layout = layoutOf(tempDir());
  writeFileSync(layout.config, `projects:\n  - repo: ${PLATFORM}\n    submodules: [${API}, ${APP}]\n    people: [rui-acme]\n`, { mode: 0o600 });
  const store = openStore(layout);
  const said: string[] = [];
  const failures: string[] = [];
  const who = { developer: gitHub(PLATFORM).people.get('ana')!.id, people: new Set([gitHub(PLATFORM).people.get('rui-acme')!.id]) };
  const readerOf = (repo: string): RepoReader => ({
    repo, ...(repo !== PLATFORM && { superproject: PLATFORM }), gitHub: new GitHub({ repo, tokens: async () => TOKEN, address: gitHub(repo).address }), store, layout, who, labels: LABELS, memory: newMemory(),
    say: line => void said.push(line), gitHubOf: name => readers.get(name), gitHubFailed: (name: string, error: GitHubError) => void failures.push(`${name}: ${error.message}`),
  });
  // The order of `wozka watch`: the submodules first.
  const readers = new Map([API, APP, PLATFORM].map(repo => [repo, readerOf(repo)]));
  /** Each stand-in has a clock of its own. What is done next comes after everything that was done in any. */
  const sync = () => {
    const latest = Math.max(...[...at.values()].map(one => Date.parse(one.now())));
    for (const one of at.values()) one.clockTo(latest);
  };
  const pass = async () => {
    const events = [];
    for (const reader of readers.values()) events.push(...(await readRepo(reader)));
    sync();
    return events.map(({ repo, kind, thread, by, ticket }) => `${kind} ${repo.split('/')[2]}#${thread} by ${by?.login ?? 'nobody'} for ${ticket.key}`);
  };
  /** An issue of a repo with the trigger, set by the developer. */
  const triggered = (repo = PLATFORM, by = 'ana') => {
    const issue = gitHub(repo).act.issue({ title: 'Export orders', body: 'As CSV.', by: 'bob' });
    gitHub(repo).act.label(issue.number, 'wozka', by);
    gitHub(repo).act.assign(issue.number, 'ana', by);
    return issue;
  };
  /** A ticket of the superproject. */
  const ticket = async (): Promise<Ref> => {
    const { number } = triggered();
    await pass();
    return { tracker: PLATFORM, key: String(number) };
  };
  /** A pull request of a ticket, as the host step opens and records it. */
  const pullOf = (ref: Ref, repo: string): number => {
    sync();
    const pull = gitHub(repo).act.pull({ head: `wozka/${ref.key}-export-orders` });
    recordThread(store, { tracker: repo, key: String(pull.number) }, ref, 'pull-request', pull.created_at);
    return pull.number;
  };
  /** `wozka watch --once` with this configuration. What it printed, and the calls each repo got. */
  const watched = async (overrides: Partial<WatchOptions> & { tokens?: (repo: string) => Promise<string | undefined> } = {}) => {
    const { tokens = async () => TOKEN, ...rest } = overrides;
    const [out, err]: [string[], string[]] = [[], []];
    for (const one of at.values()) one.requests.length = 0;
    const code = await watch({
      layout, out: line => out.push(line), err: line => err.push(line), signal: new AbortController().signal, once: true, openStore: () => openStore(layout),
      gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens, address: gitHub(repo).address }), appFor: async () => { throw new Error('This test has no app'); }, sweep: async () => ({ done: [], failed: [] }), ...rest,
    });
    sync();
    return { code, out, err, lists: (repo: string) => gitHub(repo).requests.filter(call => /\/issues\/(?:events|comments)$|\/reviews$/.test(call.split('?')[0]!)).length };
  };
  return {
    gitHub, layout, store, said, failures, readers, sync, pass, triggered, ticket, pullOf, watched,
    events: (ref: Ref) => eventsOf(store, ref).map(({ kind, tracker, thread }) => `${kind} ${tracker.split('/')[2]}#${thread}`),
    record: (ref: Ref) => readRecord({ store, layout }, ref)!,
  };
}
