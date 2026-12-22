// Tickets on the stand-in for GitHub, for the tests of the steps the factory takes on the host:
// test/host-steps-pull-request.test.ts and test/host-steps-review.test.ts.
import { afterEach, expect } from 'bun:test';
import { commitWork, type HostStepOptions, pushWork } from '../src/host-steps/host-steps.ts';
import { AUTHOR } from './git-repos.ts';
import { ticketAtGitHub, type TicketAtGitHub } from './ticket-at-github.ts';
import { TICKET } from './ticket-factory.ts';

/** The error message of a call that fails, or '' when it does not. */
export const messageOf = (call: Promise<unknown>) => call.then(() => '', (error: Error) => error.message);

/** The commit step with the agent's text in `text`. */
export const commit = ({ options }: TicketAtGitHub, text: string, more: Partial<HostStepOptions> = {}) => commitWork({ ...options, ...more }, TICKET, { author: AUTHOR, text });

/** Makes tickets whose stand-in for GitHub stops after each test. Call it once at the top of a test file: it adds the hook. */
export function hostStepAt() {
  const stops: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
  });
  async function ticket(options?: Parameters<typeof ticketAtGitHub>[0]) {
    const made = await ticketAtGitHub(options);
    stops.push(made.gitHub.stop);
    return made;
  }
  /** A ticket whose branch is on GitHub with one change. */
  async function pushed(options?: Parameters<typeof ticketAtGitHub>[0]) {
    const made = await ticket(options);
    made.write({ 'src/cart.ts': 'two\n' });
    await commit(made, made.text('commit.md', 'Add a cart'));
    expect(await pushWork(made.options, TICKET)).toMatchObject({ result: 'pushed' });
    return made;
  }
  return { ticket, pushed };
}
