import { existsSync } from 'node:fs';
import { ticketNamed } from '../sandbox/shell.ts';
import { resume as endPause } from '../state/breaker.ts';
import { openStore } from '../state/store.ts';
import { factoryIn } from './approvals.ts';
import { command } from './command.ts';

// Ends the pause of a ticket: docs/poller.md, "The circuit breaker". Only the developer can, on this machine.

/** How many events were held for the pause. */
export const waitingLine = (waiting: number): string => (waiting === 0 ? 'None of its events wait.' : `${waiting} of its event${waiting === 1 ? '' : 's'} wait${waiting === 1 ? 's' : ''}.`);

export const resume = command({
  name: 'resume',
  summary: 'Let the factory go on with a ticket that it paused',
  details:
    'The factory pauses a ticket when it starts more runs or posts more comments on it than the limits allow. ' +
    'Its runs and comments from before no longer count. The events of the ticket that came during the pause wait, and are handled afterwards. More: docs/poller.md.',
  arguments: [{ name: 'ticket', help: 'Its key, such as 12. When two repos have that one: github.com/acme/webshop/12' }],
  async run({ args: [name], context: { env, out } }) {
    const layout = factoryIn(env);
    // Opening the store would make one.
    if (!existsSync(layout.state)) throw new Error(`The factory has no open ticket ${name}`);
    const store = openStore(layout);
    try {
      const ticket = ticketNamed(store, name!);
      const { wasPaused, waiting } = endPause(store, ticket);
      const named = `ticket ${ticket.key} of ${ticket.tracker}`;
      if (!wasPaused) out(`The factory has not paused ${named}. Nothing was changed.`);
      else out(`The pause of ${named} has ended. ${waitingLine(waiting)}`);
      return 0;
    } finally {
      store.close();
    }
  },
});
