import { existsSync } from 'node:fs';
import { layoutOf, resolveHome } from '../layout.ts';
import { SbxDriver } from '../sandbox/sbx-driver.ts';
import { openShell, ticketNamed } from '../sandbox/shell.ts';
import { findSbx } from '../sbx.ts';
import { openStore } from '../state/store.ts';
import { command, UsageError } from './command.ts';

const NAME = 'shell';

export const shell = command({
  name: NAME,
  summary: "Open a shell in the sandbox of a ticket, to look at, run and test its code",
  details:
    'The shell has the files, tools and sites an agent has, and nothing else of this machine. It closes when an agent starts to work on the ticket.\n' +
    'Do not open the worktree in an editor or a terminal of this machine while an agent works: git can start programs an agent has planted there.',
  arguments: [{ name: 'ticket', help: 'Its key, such as 12. When two repos have that one: github.com/acme/webshop/12' }],
  options: { port: { type: 'string', value: 'number', multiple: true, help: 'Open this port of the sandbox on localhost. The application has to listen on 0.0.0.0. Can be given more than once' } },
  async run({ values, args: [ticket], context: { env, err } }) {
    const ports = [...new Set((values.port ?? []).map(portNumber))];
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('A shell needs a terminal, and this was started without one');
    const layout = layoutOf(resolveHome(env));
    // Opening the store would make one.
    if (!existsSync(layout.state)) throw new Error(`There is no factory in ${layout.home}`);
    const store = openStore(layout);
    const stopping = new AbortController();
    const stop = () => stopping.abort();
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(name, stop);
    try {
      return await openShell({ layout, store, driver: new SbxDriver({ program: findSbx(env.PATH) }), ports, say: err, signal: stopping.signal }, ticketNamed(store, ticket!));
    } finally {
      for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.off(name, stop);
      store.close();
    }
  },
});

function portNumber(text: string): number {
  const port = /^\d{1,5}$/.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65_535) throw new UsageError(`--port has to be a number from 1 to 65535, not '${text}'`, NAME);
  return port;
}
