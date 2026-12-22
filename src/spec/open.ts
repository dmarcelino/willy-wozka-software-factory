import { repoNamed } from '../cli/approvals.ts';
import { UsageError } from '../cli/command.ts';
import type { Store } from '../state/store.ts';
import { threadsOf } from '../state/threads.ts';
import { openTickets, type Ref } from '../state/tickets.ts';
import { Told } from '../told.ts';
import { visibleName } from '../visible.ts';
import { isTerminalTicket, terminalKey } from './developer.ts';
import { isChangeName } from './records.ts';

// Which spec from the terminal somebody means: for `wozka spec`, and for a request to drop one.

const NAME = 'spec';
/** The longest name of a spec, so that its key `spec-<name>` stays a plain name of a ticket. */
const SPEC_NAME_LIMIT = 40;

/** A name that `spec-<name>` can be the key and the branch of, and the folder of a change. */
export function specNamed(name: string): string {
  if (!isChangeName(name) || name.length > SPEC_NAME_LIMIT) {
    throw new UsageError(`'${visibleName(name)}' is no name of a spec. A name has letters, digits, -, _ and ., starts with a letter or a digit, and has at most ${SPEC_NAME_LIMIT} characters, such as export-orders`, NAME);
  }
  return name;
}

/** The spec's name, from the key `spec-<name>`. */
export const specNameOf = ({ key }: Ref): string => key.slice('spec-'.length);

/** The open spec from the terminal that the developer means: by its name, or as `<repo>/<name>`. Case does not matter. */
export function openSpecNamed(store: Store, text: string): Ref {
  const cut = text.lastIndexOf('/');
  const repo = cut < 0 ? undefined : repoNamed(text.slice(0, cut), NAME);
  const name = specNamed(text.slice(cut + 1));
  const key = terminalKey(name).toLowerCase();
  const found = openTickets(store).filter(ticket => isTerminalTicket(ticket) && ticket.key.toLowerCase() === key && (repo === undefined || ticket.tracker.toLowerCase() === repo.toLowerCase()));
  const [ticket, ...more] = found;
  if (ticket === undefined) throw new Told(`The factory has no open spec ${name}${repo === undefined ? '' : ` in ${repo}`}. Start one with: wozka spec start <repo> ${name}`);
  if (more.length > 0) throw new Told(`There is more than one open spec ${name}. Name one of them:\n${found.map(one => `${one.tracker}/${specNameOf(one)}`).join('\n')}`);
  return ticket;
}

/** The code pull request is the record from its start: changes are asked for there. */
export function assertNoPullRequest(store: Store, ticket: Ref, then: string): void {
  const pull = threadsOf(store, ticket).find(({ kind }) => kind === 'pull-request');
  if (pull === undefined) return;
  throw new Told(`Spec ${specNameOf(ticket)} has its code pull request already: https://${pull.tracker}/pull/${pull.key}. ${then}`);
}
