// A factory with two tickets of a superproject, the stand-in for sbx, and a stand-in for GitHub for each of the repos. One
// address leads to all of them, as api.github.com does. For tests of the steps, the engine and the end of such a ticket.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ArchonEngine, type ArchonEngineOptions } from '../src/engine/archon-engine.ts';
import { exec } from '../src/exec.ts';
import { Git, initRepo } from '../src/git.ts';
import type { HostStepOptions } from '../src/host-steps/host-steps.ts';
import { layoutOf } from '../src/layout.ts';
import { SbxDriver } from '../src/sandbox/sbx-driver.ts';
import { openTicket, type TicketWish } from '../src/sandbox/ticket-sandbox.ts';
import { eventsOf, newEvents, recordEvent } from '../src/state/events.ts';
import { openStore } from '../src/state/store.ts';
import { recordTicket, type Ref } from '../src/state/tickets.ts';
import { Clone } from '../src/worktree/clone.ts';
import { cloneFolder } from '../src/worktree/names.ts';
import { commit } from './git-repos.ts';
import { tempDir } from './helpers.ts';
import { fillStandIn } from './releases.ts';
import { appKeysOf, type StandInGitHub, standInGitHub, TOKEN } from './stand-in-github.ts';
import { standInSbx } from './stand-ins.ts';
import { API, APP, BRANCH, newSuperproject, OTHER, PLACES, PLATFORM, SECRETS, SUBMODULES, TICKET, TITLE } from './superproject-at.ts';

const servers: { stop(): unknown }[] = [];
/** Call it after each test. */
export const stopSuperproject = async (): Promise<void> => {
  for (const server of servers.splice(0)) await server.stop();
};

export interface SuperprojectAtGitHub {
  files?: Parameters<typeof newSuperproject>[0];
  /** Repos that everybody can read, and repos without a token. */
  open?: readonly string[];
  noToken?: readonly string[];
  /** Listed in the machine configuration. */
  listed?: readonly string[];
  /** Whether ticket 12 has its worktree and sandbox already. */
  opened?: boolean;
  secrets?: Record<string, string>;
  /** `readOnly` of the worktrees that are made. */
  readOnly?: readonly string[];
}

export async function superprojectAtGitHub({ files, open = [], noToken = [], listed = [API, APP], opened = true, secrets = {}, readOnly = [] }: SuperprojectAtGitHub = {}) {
  const upstreams = await newSuperproject(files);
  const gitHubs: Record<string, StandInGitHub> = {};
  for (const repo of Object.keys(upstreams)) {
    gitHubs[repo] = await standInGitHub({ repo, isPublic: open.includes(repo) });
    servers.push(gitHubs[repo]!);
  }
  const publish = (repo: string, branch = 'main') => new Git(join(upstreams[repo]!.dir, '.git'), { protocol: 'file' }).text(['push', '--quiet', '--force', gitHubs[repo]!.dir, `HEAD:refs/heads/${branch}`]);
  for (const repo of Object.keys(upstreams)) await publish(repo);
  const router = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch: async request => {
      const { pathname, search } = new URL(request.url);
      const name = Object.keys(gitHubs).find(repo => `${pathname}/`.startsWith(`/repos/${repo.slice('github.com/'.length)}/`)) ?? PLATFORM;
      return await fetch(`${gitHubs[name]!.address}${pathname}${search}`, { method: request.method, headers: request.headers, ...(request.method !== 'GET' && { body: await request.text() }) });
    },
  });
  servers.push(router);
  const address = `http://127.0.0.1:${router.port}`;

  const sbx = standInSbx({});
  const layout = layoutOf(join(tempDir(), 'factory'));
  mkdirSync(layout.home);
  const store = openStore(layout);
  for (const ticket of [TICKET, OTHER]) recordTicket(store, ticket);
  const config = (submodules: readonly string[], more = '') =>
    writeFileSync(layout.config, `projects:\n  - repo: ${PLATFORM}\n${submodules.length === 0 ? '' : `    submodules: [${submodules.join(', ')}]\n`}${more}`, { mode: 0o600 });
  config(listed);
  const without = new Set(noToken);
  const values = { ...secrets };
  const options: HostStepOptions = {
    layout, store, address,
    driver: new SbxDriver({ program: sbx.program, resolve: async () => ['203.0.113.1'] }),
    tokens: async repo => (without.has(repo) ? undefined : TOKEN),
    appKeys: appKeysOf(gitHubs[PLATFORM]!),
    remote: repo => {
      const { url, lfsUrl } = gitHubs[repo.toLowerCase()]!;
      return { url, lfsUrl, protocol: 'http' };
    },
    keychain: async name => {
      if (values[name] === undefined) throw new Error(`There is no secret ${name}`);
      return values[name];
    },
  };
  const wish = (more: Partial<TicketWish> = {}): TicketWish => ({
    repo: PLATFORM, title: TITLE, submodules: SUBMODULES.map(({ repo }) => ({ repo, readOnly: readOnly.includes(repo) })), secrets: Object.keys(secrets).map(name => ({ name, keychain: name })), ...more,
  });
  const openIt = (ticket: Ref = TICKET, more: Partial<TicketWish> = {}) => openTicket(options, ticket, wish(more));
  if (opened) await openIt();
  const folder = (path = '', ticket: Ref = TICKET) => join(layout.worktrees, ticket.tracker, ticket.key, path);
  const repoAt = (path: string) => Object.entries(PLACES).find(([, place]) => place === path)?.[0] ?? PLATFORM;
  const write = (names: Record<string, string>, ticket: Ref = TICKET) => {
    for (const [name, content] of Object.entries(names)) {
      mkdirSync(dirname(join(folder('', ticket), name)), { recursive: true });
      writeFileSync(join(folder('', ticket), name), content);
    }
  };
  const place = JSON.stringify({ address, url: '', lfsUrl: '', repos: Object.fromEntries(Object.entries(gitHubs).map(([repo, { url, lfsUrl }]) => [repo, { url, lfsUrl }])) });
  const stepArgs = (args: string[]) => ['--no-env-file', join(import.meta.dir, 'host-step-main.ts'), 'host-step', ...args];
  const env = { HOME: process.env.HOME!, PATH: '/usr/bin:/bin', WOZKA_HOME: layout.home, WOZKA_SBX: sbx.program, WOZKA_TEST_GITHUB_AT: place, WOZKA_AUTHOR_NAME: 'Ana', WOZKA_AUTHOR_EMAIL: 'ana@acme.example' };
  return {
    upstreams, gitHubs, layout, store, options, sbx, config, without, folder, write, wish, address, place, values,
    branch: BRANCH,
    open: openIt,
    platform: gitHubs[PLATFORM]!, api: gitHubs[API]!, app: gitHubs[APP]!, secret: gitHubs[SECRETS]!,
    clone: (repo: string) => new Git(cloneFolder(layout, repo)),
    git: (path = '', ticket: Ref = TICKET) => new Git(Clone.reader(layout, repoAt(path)).worktreeData(folder(path, ticket))!, { worktree: folder(path, ticket) }),
    /** What an agent leaves for a step. */
    text: (name: string, text: string) => {
      write({ [`.wozka/out/${name}`]: text });
      return `.wozka/out/${name}`;
    },
    /** A commit on a repo's base branch on GitHub. */
    change: async (repo: string, names: Record<string, string>) => {
      await commit(upstreams[repo]!.dir, names);
      await publish(repo);
    },
    /** The commit of a branch on GitHub, or '' without one. */
    onGitHub: async (repo: string, branch = BRANCH) => (await gitHubs[repo]!.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { accept: [0, 1] })).stdout.trim(),
    /** A step in a process of its own, as a workflow starts it. */
    hostStep: (args: string[]) => exec(process.execPath, stepArgs(args), { cwd: folder(), timeoutMs: 60_000, env }),
    /** The same, for a test that kills it. */
    startStep: (args: string[]) => Bun.spawn([process.execPath, ...stepArgs(args)], { cwd: folder(), env, stdout: 'ignore', stderr: 'ignore' }),
  };
}
export type AtGitHub = Awaited<ReturnType<typeof superprojectAtGitHub>>;

/** The same with an engine on the stand-in for Archon, and the developer's workflow `build`. */
export async function superprojectEngine(how: SuperprojectAtGitHub = {}, more: Partial<ArchonEngineOptions> = {}) {
  const at = await superprojectAtGitHub({ opened: false, ...how });
  const release = tempDir();
  fillStandIn(release, '0.20.0-wozka.1', 'a'.repeat(40));
  const archon = { program: join(release, 'archon', 'archon'), home: join(tempDir(), 'archon'), launch: tempDir(), tmp: tempDir(), claude: '/made/up/bin/claude' };
  await initRepo(archon.launch);
  mkdirSync(join(archon.home, 'steps'), { recursive: true });
  const said: string[] = [];
  const engine = new ArchonEngine({ ciAllowsRepo: () => true, ...at.options, archon, sbx: at.sbx.program, pollMs: 100, graceMs: 5_000, warn: line => void said.push(line), ...more });
  mkdirSync(at.layout.workflows, { recursive: true });
  writeFileSync(join(at.layout.workflows, 'build.yaml'), 'name: build\ndescription: For a test.\nnodes:\n  - id: work\n    bash: echo\n');
  let n = 0;
  return {
    ...at, engine, said, archon,
    event: (ticket: Ref = TICKET) => {
      const key = `comment-${7000 + ++n}`;
      recordEvent(at.store, { tracker: ticket.tracker, key, ticket, thread: ticket.key, kind: 'comment', actor: 501, happenedAt: at.platform.now(), via: 'comment', comment: key });
      return eventsOf(at.store, ticket).find(found => found.key === key)!.id;
    },
    isNew: (id: number) => newEvents(at.store).some(found => found.id === id),
    /** What the stand-in Archon runs as the workflow, in the worktree. */
    step: (script: string) => writeFileSync(join(archon.home, 'steps', 'build'), script),
    start: (id: number, ticket: Ref = TICKET) => engine.start({ event: id, workflow: 'build', wish: { repo: PLATFORM, title: ticket === TICKET ? TITLE : 'Other' } }),
  };
}
