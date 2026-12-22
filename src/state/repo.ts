import type { Database } from 'bun:sqlite';
import { isJiraTicket, jiraTicketIn } from './jira.ts';
import type { Store } from './store.ts';
import type { Ref } from './tickets.ts';

// Which repo holds the code of a ticket: docs/state.md. For a ticket on GitHub it is the one the ticket is in, for a
// Jira ticket the one its project has or triage chose. Whoever needs a repo asks here, and never takes the tracker for it.

/** Throws while the repo of a Jira ticket is not chosen: nothing is ever done in a repo that is only guessed. */
export function repoOf(store: Store, ticket: Ref): string {
  return store.transaction(db => repoIn(db, ticket));
}

export function repoIn(db: Database, ticket: Ref): string {
  const repo = repoIfChosenIn(db, ticket);
  if (repo === undefined) throw new Error(`No repo is chosen yet for ticket ${ticket.key} of ${ticket.tracker}, so nothing was done in one. Triage chooses it.`);
  return repo;
}

/** Undefined while the repo of a Jira ticket is not chosen. */
export function repoIfChosen(store: Store, ticket: Ref): string | undefined {
  return store.transaction(db => repoIfChosenIn(db, ticket));
}

export function repoIfChosenIn(db: Database, ticket: Ref): string | undefined {
  return isJiraTicket(ticket) ? jiraTicketIn(db, ticket)?.repo : ticket.tracker;
}
