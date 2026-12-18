import type { GitHubOptions } from '../github/api.ts';
import { GitHub } from '../github/api.ts';
import { keychainTokens } from '../github/token.ts';
import { watch, type WatchOptions } from '../poller/watch.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { sweep } from '../sandbox/ticket-sandbox.ts';
import { findSbx } from '../sbx.ts';
import { openStore } from '../state/store.ts';
import { factoryIn } from './approvals.ts';
import { type Command, command, UsageError } from './command.ts';

const NAME = 'watch';

/** Only tests take GitHub from elsewhere, and another sweeper. */
export const watchCommand = (elsewhere: Partial<Pick<GitHubOptions, 'tokens' | 'address'>> & Partial<Pick<WatchOptions, 'sweep' | 'sleep' | 'now'>> = {}): Command => command({
  name: NAME,
  summary: 'Listen to GitHub for work, in this terminal, until Ctrl-C',
  details:
    'Reads the repos of the machine configuration every 30 seconds, or at its interval, and records what counts as an event: ' +
    'a ticket labelled and assigned to you, comments, approvals, reviews, merges and closes, each only from people who can start work. ' +
    'Each event is a line on standard output; what was ignored or held back is a line on standard error, never with its text. ' +
    'It only reads GitHub. Only one runs per factory folder. More: docs/poller.md.',
  options: {
    once: { type: 'boolean', help: 'Read each repo once, then end' },
    json: { type: 'boolean', help: 'With --once: print the events as one JSON document' },
  },
  async run({ values, context: { env, out, err } }) {
    if (values.json && !values.once) throw new UsageError('--json works only with --once', NAME);
    const layout = factoryIn(env);
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop);
    try {
      return await watch({
        layout, out, err, signal: stopping.signal, once: values.once, json: values.json,
        openStore: () => openStore(layout),
        gitHubFor: (repo, signal) => new GitHub({ repo, signal, tokens: elsewhere.tokens ?? keychainTokens(), address: elsewhere.address }),
        sweep: elsewhere.sweep ?? (store => sweep({ layout, store, driver: new SbxDriver({ program: findSbx(env.PATH) }) })),
        ...(elsewhere.sleep !== undefined && { sleep: elsewhere.sleep }),
        ...(elsewhere.now !== undefined && { now: elsewhere.now }),
      });
    } finally {
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(name, stop);
    }
  },
});

export const watchCli = watchCommand();
