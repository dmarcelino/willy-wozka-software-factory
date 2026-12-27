import { constants } from 'node:os';
import type { GitHubOptions } from '../github/api.ts';
import { GitHub } from '../github/api.ts';
import { findApp } from '../github/app.ts';
import { type AppKeys, storedAppKeys } from '../github/app-key.ts';
import { storedTokens } from '../github/token.ts';
import { Dispatcher } from '../dispatch/dispatch.ts';
import { Jira, type JiraOptions } from '../jira/api.ts';
import { storedJiraTokens } from '../jira/token.ts';
import { credentialStore } from '../credentials/store.ts';
import { ArchonEngine } from '../engine/archon-engine.ts';
import { findGitLfs } from '../git.ts';
import { archonProgram, claudeProgram, type Layout } from '../layout.ts';
import { watch, type WatchOptions } from '../poller/watch.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { sweep } from '../sandbox/ticket-sandbox.ts';
import { findSbx } from '../sbx.ts';
import { openStore, type Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { factoryIn } from './approvals.ts';
import { type Command, command, UsageError } from './command.ts';

const NAME = 'watch';

/** Only tests take GitHub and Jira from elsewhere, another sweeper, another engine or none, and another way to end the process. */
export const watchCommand = (
  elsewhere: Partial<Pick<GitHubOptions, 'tokens' | 'address'>> & { appKeys?: AppKeys } & { jiraTokens?: JiraOptions['tokens']; jiraAddress?: string } & Partial<Pick<WatchOptions, 'sweep' | 'sleep' | 'now' | 'dispatch'>> & { exit?: (code: number) => void } = {}
): Command => command({
  name: NAME,
  summary: 'Listen to GitHub and Jira for work, in this terminal, until Ctrl-C',
  details:
    'Reads the repos of the machine configuration, and the Jira projects it names as trackers, every 30 seconds, or at its interval, and records what counts as an event: ' +
    'a ticket labelled and assigned to you, comments, approvals, reviews, merges and closes, each only from people who can start work. ' +
    'While triage waits for answers on a Jira ticket, a comment of someone who can edit the issue counts too, or of those the configuration names for it. ' +
    'Each event is a line on standard output; what was ignored or held back is a line on standard error, never with its text. ' +
    'It starts the runs the events call for, such as the triage of a ticket, and a line says when each starts and ends. ' +
    'Ctrl-C ends the runs, and the next start continues them; a second Ctrl-C ends wozka watch at once. Only one runs per factory folder. More: docs/poller.md.',
  options: {
    once: { type: 'boolean', help: 'Read each repo and Jira project once, start no run, then end' },
    json: { type: 'boolean', help: 'With --once: print the events as one JSON document' },
  },
  async run({ values, context: { env, out, err } }) {
    if (values.json && !values.once) throw new UsageError('--json works only with --once', NAME);
    const layout = factoryIn(env);
    const credentials = credentialStore(layout, env);
    const stopping = new AbortController();
    const exit = elsewhere.exit ?? ((code: number) => process.exit(code));
    // The first signal ends the runs and waits for them; a second ends the process at once.
    const stop = (signal: NodeJS.Signals) => {
      if (!stopping.signal.aborted) return stopping.abort();
      err(`wozka watch ended at once, on a second ${signal}. Its runs are still recorded as running: the next start ends them and continues them.`);
      exit(128 + constants.signals[signal]);
    };
    const handlers = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(name => [name, () => stop(name)] as const);
    for (const [name, handler] of handlers) process.on(name, handler);
    try {
      return await watch({
        layout, out, err, signal: stopping.signal, once: values.once, json: values.json,
        openStore: () => openStore(layout),
        gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens: elsewhere.tokens ?? storedTokens(credentials), address: elsewhere.address }),
        appFor: async (repo, id, signal) => await findApp({ repo, id, signal, keys: elsewhere.appKeys ?? storedAppKeys(credentials), tokens: elsewhere.tokens ?? storedTokens(credentials), address: elsewhere.address }),
        jiraFor: (site, email, signal) => new Jira({ site, email, signal, tokens: elsewhere.jiraTokens ?? storedJiraTokens(credentials), address: elsewhere.jiraAddress }),
        sweep: elsewhere.sweep ?? (store => sweep({ layout, store, driver: new SbxDriver({ program: findSbx(env.PATH) }) })),
        dispatch: elsewhere.dispatch ?? ((store, ciAllows, ciAllowsRepo) => dispatcherFor(layout, store, env, { out, err, ciAllows, ciAllowsRepo, tokens: elsewhere.tokens, appKeys: elsewhere.appKeys, address: elsewhere.address, jiraTokens: elsewhere.jiraTokens, jiraAddress: elsewhere.jiraAddress })),
        ...(elsewhere.sleep !== undefined && { sleep: elsewhere.sleep }),
        ...(elsewhere.now !== undefined && { now: elsewhere.now }),
      });
    } finally {
      for (const [name, handler] of handlers) process.off(name, handler);
    }
  },
});

export const watchCli = watchCommand();

/** The engine of the active release, and the dispatcher on it, as `wozka watch` runs them. */
function dispatcherFor(
  layout: Layout,
  store: Store,
  env: Readonly<Record<string, string | undefined>>,
  { out, err, ciAllows, ciAllowsRepo, tokens, appKeys, address, jiraTokens, jiraAddress }: {
    out: (line: string) => void; err: (line: string) => void; ciAllows: (ticket: Ref, alone?: boolean) => boolean; ciAllowsRepo: (repo: string) => boolean; tokens: GitHubOptions['tokens'] | undefined; appKeys: AppKeys | undefined; address: string | undefined;
    jiraTokens: JiraOptions['tokens'] | undefined; jiraAddress: string | undefined;
  }
): Dispatcher {
  const sbx = findSbx(env.PATH);
  const shared = { layout, store, driver: new SbxDriver({ program: sbx }), gitLfs: findGitLfs(env.PATH), tokens: tokens ?? storedTokens(credentialStore(layout, env)), appKeys, address, jiraTokens, jiraAddress };
  const engine = new ArchonEngine({
    ...shared, sbx, ciAllowsRepo, warn: err, raiseAgain: false,
    archon: { program: archonProgram(layout.current), home: layout.archonHome, launch: layout.launch, tmp: layout.tmp, claude: claudeProgram(layout) },
  });
  return new Dispatcher({ ...shared, engine, say: err, out, err, ciAllows, stopRuns: () => engine.stop(), cleanUp: () => engine.cleanUp() });
}
