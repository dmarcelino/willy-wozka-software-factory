import type { Store } from '../state/store.ts';
import { findSandbox } from '../state/sandboxes.ts';
import { openTickets, type Ref } from '../state/tickets.ts';
import { type Ahead, SandboxLocks } from './locks.ts';
import { type SandboxOptions, useForShell } from './ticket-sandbox.ts';
import { Told } from '../told.ts';

/** The form that names one ticket, such as `github.com/acme/webshop/12`. */
export const nameOf = ({ tracker, key }: Ref) => `${tracker}/${key}`;

/** The open ticket the developer means. Upper and lower case are the same, as for its folder. */
export function ticketNamed(store: Store, name: string): Ref {
  const wanted = name.toLowerCase();
  const found = openTickets(store).filter(ticket => [ticket.key, nameOf(ticket)].some(its => its.toLowerCase() === wanted));
  const [ticket, ...more] = found;
  if (ticket === undefined) throw new Told(`The factory has no open ticket ${name}`);
  if (more.length > 0) throw new Told(`There is more than one ticket ${name}. Name one of them:\n${found.map(nameOf).join('\n')}`);
  return ticket;
}

/**
 * The shell ends its jobs when it is left. One in the background, such as a server, keeps the terminal, and sbx
 * would wait for it.
 */
const BASH = ['bash', '-c', `exec bash --rcfile <(echo '[ ! -f ~/.bashrc ] || . ~/.bashrc; trap "kill -KILL -- \\$(jobs -p | sed s/^/-/) 2> /dev/null" EXIT')`];

export interface ShellOptions extends SandboxOptions {
  /** Ports of the sandbox to open on this machine while the shell is there. */
  ports: readonly number[];
  say: (line: string) => void;
}

/** Says who uses the ticket, for a command that waits for nobody. */
export function inTheWay(name: string, who: Ahead | 'shell'): string {
  if (who === 'step') return `An agent is working in the sandbox of ticket ${name}, or the factory is checking its files or bringing them up to date. Try again when that is done`;
  if (who === 'run') return `A run of ticket ${name} is active. Try again when it has ended`;
  return `There is a shell in the sandbox of ticket ${name} already`;
}

/** Opens a shell in the sandbox of the ticket, in the developer's terminal, and returns its exit code. */
export async function openShell(options: ShellOptions, ticket: Ref): Promise<number> {
  const { driver, store, ports, say, signal } = options;
  const name = nameOf(ticket);
  await driver.assertReady();
  const known = findSandbox(store, ticket, 'work')?.name;
  if (known === undefined || !(await driver.list()).some(box => box.name === known)) {
    throw new Told(`Ticket ${name} has no sandbox. It gets one when the factory works on it`);
  }
  const started = `A run of ticket ${name} has started, so the shell was closed. Files saved in the worktree are still there`;
  const ended = await useForShell(options, ticket, async (box, locks) => {
    const first = await locks.ahead();
    if (first !== undefined) return first;
    for (const port of ports) say(`Port ${port}: http://localhost:${await driver.publishPort(box.name, port)}`);
    say(`This is the sandbox of ticket ${name}. Leave it with: exit`);
    // Without this, a closed terminal would leave it running until somebody else needs the sandbox.
    const stop = () => void driver.stop(box.name).catch(() => {});
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    try {
      const code = await driver.terminal(box.name, BASH, { env: box.env, folder: box.folder });
      // Still before the sandbox is given back, so a run that closed the shell is waiting for it.
      return (await locks.ahead()) === undefined ? (code ?? 1) : 'closed';
    } finally {
      signal?.removeEventListener('abort', stop);
      await driver.closePorts(box.name).catch(() => {});
    }
  }, say).catch(async (error: Error) => {
    // A run also stops a sandbox that is still starting for the shell.
    if ((await new SandboxLocks(options.layout, ticket, 'work').ahead()) === undefined) throw error;
    throw new Error(`${started}.\n${error.message}`);
  });
  if (typeof ended === 'string') throw new Error(inTheWay(name, ended));
  if (ended.result === 'closed' || ended.result === 'step' || ended.result === 'run') throw new Error(started);
  return ended.result;
}
