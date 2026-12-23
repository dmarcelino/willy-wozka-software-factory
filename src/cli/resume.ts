import { existsSync } from 'node:fs';
import { budgetOf } from '../control/status.ts';
import type { Layout } from '../layout.ts';
import { ticketNamed } from '../sandbox/shell.ts';
import { resume as endPause } from '../state/breaker.ts';
import { forgetPlan, holdOf } from '../state/plan.ts';
import { openStore } from '../state/store.ts';
import { factoryIn } from './approvals.ts';
import { command, UsageError } from './command.ts';

// Ends the pause of a ticket: docs/poller.md, "The circuit breaker". Or forgets how much of the Claude plan is used, so
// that the factory looks again: docs/usage.md. Only the developer can, on this machine.

const NAME = 'resume';

/** How many events were held for the pause. */
export const waitingLine = (waiting: number): string => (waiting === 0 ? 'None of its events wait.' : `${waiting} of its event${waiting === 1 ? '' : 's'} wait${waiting === 1 ? 's' : ''}.`);

export const resume = command({
  name: NAME,
  summary: 'Let the factory go on with a ticket that it paused, or look again how much of the Claude plan is used',
  details:
    'The factory pauses a ticket when it starts more runs or posts more comments on it than the limits allow. ' +
    'Its runs and comments from before no longer count. The events of the ticket that came during the pause wait, and are handled afterwards. More: docs/poller.md.\n' +
    'With --usage in place of a ticket, the factory forgets what it knows of the use of your Claude plan, and runs that met a limit no longer wait. The next run reads the figures anew. ' +
    'For when a limit was reset early or you moved to a larger plan. It changes neither the budget nor the count of runs. More: docs/usage.md.',
  arguments: [{ name: 'ticket', optional: true, help: 'Its key, such as 12. When two repos have that one: github.com/acme/webshop/12' }],
  options: { usage: { type: 'boolean', help: 'Forget how much of the Claude plan is used. Not together with a ticket' } },
  async run({ values, args: [name], context: { env, out } }) {
    if (values.usage && name !== undefined) throw new UsageError('Name a ticket or give --usage, not both', NAME);
    if (!values.usage && name === undefined) throw new UsageError('Missing argument <ticket>, or --usage', NAME);
    const layout = factoryIn(env);
    if (name === undefined) {
      for (const line of lookAgain(layout)) out(line);
      return 0;
    }
    // Opening the store would make one.
    if (!existsSync(layout.state)) throw new Error(`The factory has no open ticket ${name}`);
    const store = openStore(layout);
    try {
      const ticket = ticketNamed(store, name);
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

/** Forgets the figures of the plan, and says what that did. */
function lookAgain(layout: Layout): string[] {
  const nothing = 'No figure of the Claude plan was known and no run waited for a limit, so nothing was changed.';
  // Opening the store would make one.
  if (!existsSync(layout.state)) return [nothing];
  const store = openStore(layout);
  try {
    const { known, waited } = forgetPlan(store);
    const hold = holdOf(store, budgetOf(layout));
    return [
      known === 0 && waited === 0
        ? nothing
        : `${known === 0 ? 'No figure of the Claude plan was known.' : 'The factory forgot how much of the Claude plan is used.'} ${waited === 0 ? 'No run waited for a limit.' : `${waited} run${waited === 1 ? '' : 's'} no longer wait${waited === 1 ? 's' : ''} for a limit.`} The next run reads the figures anew.`,
      ...(hold?.for === 'runs' ? ['The cap on runs in 24 hours still holds every run, and this does not end that. See until when with: wozka status'] : []),
    ];
  } finally {
    store.close();
  }
}
