import type { Moment } from '../config/machine.ts';
import type { StatusField } from '../github/api.ts';
import type { IssueMove } from '../jira/move.ts';

// Where a ticket's Status goes on one Project: docs/github.md#ticket-statuses. Plain data, no calls.

/** What to do with one item of a Project. */
export type Decision =
  /** Set the field to this option. */
  | { result: 'move'; to: { id: string; name: string }; from?: string | undefined }
  /** It has the target already. */
  | { result: 'already'; from: string }
  /** It is further than the target on the board, so it stays. */
  | { result: 'further'; from: string }
  /** The field has none of the names. */
  | { result: 'none-fits' }
  /** The Project has no single-select field named `Status`. */
  | { result: 'no-field' };

const same = (one: string, other: string): boolean => one.trim().toLowerCase() === other.trim().toLowerCase();

/**
 * The first of the names that the field has, and whether the item moves there: only when its Status is empty, or is an
 * option before the target in the order of the board. An option the field no longer has counts as empty.
 */
export function decide(field: StatusField | undefined, current: string | undefined, names: readonly string[]): Decision {
  if (field === undefined) return { result: 'no-field' };
  let target = -1;
  for (const name of names) {
    target = field.options.findIndex(option => same(option.name, name));
    if (target >= 0) break;
  }
  if (target < 0) return { result: 'none-fits' };
  const at = current === undefined ? -1 : field.options.findIndex(option => option.id === current);
  const to = field.options[target]!;
  if (at < 0) return { result: 'move', to: { id: to.id, name: to.name } };
  const from = field.options[at]!.name;
  if (at === target) return { result: 'already', from };
  if (at > target) return { result: 'further', from };
  return { result: 'move', to: { id: to.id, name: to.name }, from };
}

/** What the step did on one Project. Titles and names are as GitHub gave them, made safe to show. */
export interface ProjectResult {
  title: string;
  url: string;
  result: 'moved' | 'already' | 'further' | 'none-fits' | 'no-field' | 'other-issue';
  from?: string | undefined;
  to?: string | undefined;
}

export interface StatusResult {
  moment: Moment;
  /** Such as `github.com/acme/webshop#12`, or `acme.atlassian.net/PLAT-7`. */
  ticket: string;
  /** The names looked for, in order. */
  looked: string[];
  /** Why nothing was done at all. `no-issue`: a developer's spec from the terminal without an issue in Jira, which has nothing to move. */
  nothing?: 'off' | 'not-an-issue' | 'no-issue' | 'no-project' | undefined;
  projects: ProjectResult[];
  /** What was done with the ticket's issue in Jira, its own or the one linked to it. */
  issue?: IssueMove | undefined;
  /** Items of Projects that GitHub counted but did not show to the token. */
  unseen: number;
  /** The issue is on more Projects than were read. */
  more: boolean;
  /** GitHub refused to show the issue's Projects at all, as for a token without the Projects right: its message. */
  refused?: string | undefined;
}
