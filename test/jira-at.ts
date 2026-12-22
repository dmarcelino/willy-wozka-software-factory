// The poller for Jira against the stand-ins: a Jira project PLAT whose tickets are for one or more repos on the stand-in for
// GitHub. People, by the same name on both sides: `ana` is the developer and holds the tokens, `rui` (`rui-acme` on GitHub) is
// on the project's list, `bob` can edit issues, `eve` can only comment, `robot` is an app and `cleo` a service desk customer.
import { writeFileSync } from 'node:fs';
import { GitHub } from '../src/github/api.ts';
import { adfFingerprint } from '../src/jira/adf.ts';
import { Jira } from '../src/jira/api.ts';
import { type Layout, layoutOf } from '../src/layout.ts';
import { type JiraReader, newJiraMemory, readJira } from '../src/poller/jira/read.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import type { Labels } from '../src/poller/rules.ts';
import { readRecord } from '../src/poller/thread.ts';
import { announceComment } from '../src/state/comments.ts';
import { recordThread } from '../src/state/threads.ts';
import { openStore, type Store } from '../src/state/store.ts';
import type { Ref } from '../src/state/tickets.ts';
import { tempDir } from './helpers.ts';
import { type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';
import { documentOf, JIRA_TOKEN, type StandInJira, standInJira } from './stand-in-jira.ts';

export const SITE = 'acme.atlassian.net';
export const REPO = 'github.com/acme/webshop';
const BOTH: Labels = { trigger: 'wozka', approved: 'approved', mode: 'label+assignee' };

let open: { stop(): Promise<void> }[] = [];
/** For `afterEach` of a test file: stops the stand-ins that `jiraAt` started. */
export async function stopAll(): Promise<void> {
  await Promise.all(open.map(one => one.stop()));
  open = [];
}

export interface JiraReaderWish {
  jira: StandInJira;
  store: Store;
  layout: Layout;
  /** By repo, in the order of the entry. */
  gitHubs: ReadonlyMap<string, StandInGitHub>;
  project?: string;
  labels?: Labels;
  /** The names of roles, as `inform` has them, with who is in them. Without it, whoever can edit an issue can inform. */
  inform?: { roles: string[]; members: string[] };
}

/** The readers of a Jira project and of each of its repos, on stand-ins and a store that are there already. */
export function readersOf({ jira, store, layout, gitHubs, project = 'PLAT', labels = BOTH, inform }: JiraReaderWish) {
  const said: string[] = [];
  const say = (line: string) => void said.push(line);
  const repoReaders: RepoReader[] = [...gitHubs].map(([repo, gitHub]) => ({
    repo, gitHub: new GitHub({ repo, tokens: async () => TOKEN, address: gitHub.address }), store, layout, labels, memory: newMemory(), say,
    who: { developer: gitHub.people.get('ana')!.id, people: new Set([(gitHub.people.get('rui-acme') ?? gitHub.person('rui-acme')).id]) },
  }));
  const idOf = (login: string) => jira.people.get(login)!.id;
  const reader: JiraReader = {
    site: jira.site, project, repos: [...gitHubs.keys()], jira: new Jira({ site: jira.site, email: jira.email, tokens: async () => JIRA_TOKEN, address: jira.address }), store, layout, labels,
    who: { developer: idOf('ana'), people: new Set([idOf('rui')]) }, informs: { inform: inform?.roles, roleMembers: new Set(inform?.members.map(idOf)) },
    gitHubOf: repo => repoReaders.find(other => other.repo === repo), memory: newJiraMemory(), say,
  };
  /** A pass as `wozka watch` makes it: GitHub first, then Jira. */
  const pass = async () => {
    const repos = [];
    for (const one of repoReaders) repos.push(...(await readRepo(one)));
    return { repos, jira: await readJira(reader) };
  };
  return { said, reader, repoReaders, pass };
}

export async function jiraAt({ repos = [REPO], mode = 'label+assignee', project = 'PLAT', inform }: { repos?: string[]; mode?: Labels['mode']; project?: string; inform?: JiraReaderWish['inform'] } = {}) {
  const jira = await standInJira({ site: SITE });
  open.push(jira);
  const gitHubs = new Map<string, StandInGitHub>();
  for (const repo of repos) {
    const gitHub = await standInGitHub({ repo });
    open.push(gitHub);
    gitHubs.set(repo, gitHub);
  }
  const layout = layoutOf(tempDir());
  const store = openStore(layout);
  writeFileSync(
    layout.config,
    `jira:\n  ${SITE}: { email: ${jira.email} }\ntrigger: { mode: ${mode} }\nprojects:\n  - repos: [${repos.join(', ')}]\n    tracker: { jira: ${SITE}, project: ${project} }\n    people: [{ github: rui-acme, email: rui@acme.example }]\n`,
    { mode: 0o600 }
  );
  const wish: JiraReaderWish = { jira, store, layout, gitHubs, project, labels: { ...BOTH, mode }, ...(inform !== undefined && { inform }) };
  let readers = readersOf(wish);
  // The first pass only sets where reading starts.
  await readers.pass();
  /** Each stand-in has a clock of its own, which moves on with what is done there. What is done next comes after all of it. */
  const sync = () => {
    const latest = Math.max(...[jira, ...gitHubs.values()].map(one => Date.parse(one.now())));
    for (const one of [jira, ...gitHubs.values()]) one.clockTo(latest);
  };
  const pass = async () => {
    const events = await readers.pass();
    sync();
    return events;
  };
  /** The events from Jira of a pass, such as `triggered PLAT-7 by Ana Lima`. */
  const kinds = async () => (await pass()).jira.map(({ kind, thread, by }) => `${kind} ${thread} by ${by?.name ?? 'nobody'}`);
  /** An issue that the developer triggered, and the pass that recorded it. */
  const ticket = async (fields: Parameters<StandInJira['act']['create']>[0] = {}) => {
    const issue = jira.act.create({ project, by: 'bob', summary: 'Cart', description: 'Add a cart.', ...fields });
    jira.act.label(issue.id, 'wozka', 'ana');
    if (mode === 'label+assignee') jira.act.assign(issue.id, 'ana', 'ana');
    await pass();
    return { issue, ref: { tracker: SITE, key: issue.key } as Ref };
  };
  return {
    jira, gitHubs, gitHub: gitHubs.get(repos[0]!)!, layout, store, wish, sync, pass, kinds, ticket,
    get reader() {
      return readers.reader;
    },
    get said() {
      return readers.said;
    },
    get repoReaders() {
      return readers.repoReaders;
    },
    /** A new process: what was kept in memory is lost. */
    restart: () => void (readers = readersOf(wish)),
    record: (ref: Ref) => readRecord({ store, layout }, ref)!,
    /** A pull request of a ticket, as the host step opens and records it. */
    pullOf: (ref: Ref, repo = repos[0]!) => {
      sync();
      const pull = gitHubs.get(repo)!.act.pull({ head: `wozka/${ref.key}-cart` });
      recordThread(store, { tracker: repo, key: String(pull.number) }, ref, 'pull-request', pull.created_at);
      return pull.number;
    },
    /** Announces a comment on a Jira ticket as a host step does. Both clocks count from the last pass, so it is about now at Jira too. */
    announce: (ref: Ref, text: string) => {
      const announced = { ticket: ref, thread: ref, fingerprint: adfFingerprint(documentOf(text)) };
      announceComment(store, announced);
      return announced;
    },
    /** The paths of the calls to Jira since the last time this was asked. */
    calls: () => jira.requests.splice(0).map(({ call }) => call.replace('/rest/api/3', '')),
  };
}
export type JiraAt = Awaited<ReturnType<typeof jiraAt>>;
