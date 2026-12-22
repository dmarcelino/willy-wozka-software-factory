import type { Database } from 'bun:sqlite';
import { ISSUE_KEY, JIRA_ID, PROJECT_KEY, SITE } from '../jira/types.ts';
import { now, type Store } from './store.ts';
import { findTicketIn, type Ref, type Ticket, ticketId } from './tickets.ts';

// What only a ticket in Jira has, and the Jira issue that other work is linked to: docs/state.md. Ids, keys, names of
// repos and times, never text. A Jira ticket is `acme.atlassian.net` and `PLAT-7`. The key can change in Jira when the issue
// moves to another project; the ticket keeps the one it was recorded with, and the issue is found by its id.

const REPO = /^github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[\w.-]{1,100}$/;

/** Whether a ticket is an issue in Jira: the tracker of any other ticket is a repo, which holds a `/`. */
export const isJiraTicket = ({ tracker }: Pick<Ref, 'tracker'>): boolean => !tracker.includes('/');

/** The key of the Jira project a ticket was recorded in: `PLAT` for `PLAT-7`. */
export const projectKeyOf = ({ key }: Pick<Ref, 'key'>): string => key.slice(0, key.lastIndexOf('-'));

export interface JiraTicket {
  site: string;
  /** Jira's own id of the issue, which stays when its key changes. */
  issueId: string;
  /** The repo of its code, once it is chosen. */
  repo?: string;
}

/** An issue in Jira that a ticket is, or that its work is linked to. */
export interface JiraIssueRef {
  site: string;
  issueId: string;
  key: string;
}

/**
 * Records, in the transaction that records the ticket, which issue it is, and its repo when that is known already. An
 * issue that is the issue of another ticket is refused, and so nothing of the transaction is recorded.
 */
export function recordJiraTicketIn(db: Database, ticket: Ref, { issueId, repo }: { issueId: string; repo?: string | undefined }): void {
  if (!SITE.test(ticket.tracker.toLowerCase()) || !ISSUE_KEY.test(ticket.key) || !JIRA_ID.test(issueId)) throw new Error('This is not an issue of a Jira site, so it was not recorded');
  if (repo !== undefined) assertRepo(repo);
  const id = ticketId(db, ticket);
  db.run('INSERT INTO jira_ticket (ticket_id, site, issue_id, repo) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [id, ticket.tracker, issueId, repo ?? null]);
  const owner = db.query<{ ticket_id: number }, [string, string]>('SELECT ticket_id FROM jira_ticket WHERE site = ? AND issue_id = ?').get(ticket.tracker, issueId);
  if (owner?.ticket_id !== id) throw new Error(`The issue of ${ticket.key} of ${ticket.tracker} belongs to another ticket, or the ticket to another issue, so nothing was recorded`);
}

/** Undefined for a ticket that is no Jira issue, or is not recorded. */
export function jiraTicketOf(store: Store, ticket: Ref): JiraTicket | undefined {
  return store.transaction(db => jiraTicketIn(db, ticket));
}

export function jiraTicketIn(db: Database, { tracker, key }: Ref): JiraTicket | undefined {
  const row = db
    .query<{ site: string; issue_id: string; repo: string | null }, [string, string]>(
      'SELECT j.site, j.issue_id, j.repo FROM jira_ticket j JOIN ticket t ON t.id = j.ticket_id WHERE t.tracker = ? AND t.key = ?'
    )
    .get(tracker, key);
  return row === null ? undefined : { site: row.site, issueId: row.issue_id, ...(row.repo !== null && { repo: row.repo }) };
}

/** The ticket of an issue, under whatever key the issue has now, also one that has ended. */
export function ticketOfIssueIn(db: Database, site: string, issueId: string): Ref | undefined {
  return (
    db
      .query<Ref, [string, string]>('SELECT t.tracker, t.key FROM jira_ticket j JOIN ticket t ON t.id = j.ticket_id WHERE j.site = ? AND j.issue_id = ?')
      .get(site, issueId) ?? undefined
  );
}

/** The tickets of a Jira project that have not ended, oldest first, with the ids of their issues. */
export function openJiraTickets(store: Store, site: string, project: string): (Ticket & { issueId: string })[] {
  if (!PROJECT_KEY.test(project)) throw new Error('This is not the key of a Jira project');
  return store.transaction(db =>
    db
      .query<Ref & { issueId: string }, [string]>(
        "SELECT t.tracker, t.key, j.issue_id AS issueId FROM jira_ticket j JOIN ticket t ON t.id = j.ticket_id WHERE j.site = ? AND t.stage <> 'ended' ORDER BY t.id"
      )
      .all(site)
      .filter(row => projectKeyOf(row) === project)
      .map(row => ({ ...findTicketIn(db, row)!, issueId: row.issueId }))
  );
}

/** Records the repo of a Jira ticket's code. Refuses one that is not chosen for it, or another one than was chosen. */
export function chooseRepoIn(db: Database, ticket: Ref, repo: string): void {
  assertRepo(repo);
  const id = ticketId(db, ticket);
  db.run('UPDATE jira_ticket SET repo = ? WHERE ticket_id = ? AND repo IS NULL', [repo, id]);
  const chosen = db.query<{ repo: string }, [number, string]>('SELECT repo FROM jira_ticket WHERE ticket_id = ? AND repo = ?').get(id, repo);
  if (chosen === null) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is no Jira issue, or has another repo already, so its repo was not recorded`);
}

/** Forgets the repo of a Jira ticket that starts over, so that the next triage chooses again. */
export function forgetRepoIn(db: Database, ticket: Ref): void {
  db.run('UPDATE jira_ticket SET repo = NULL WHERE ticket_id = ?', [ticketId(db, ticket)]);
}

/**
 * Records that the factory is about to create the issue that a ticket's work is linked to. Returns false, and changes
 * nothing, when it is linked or claimed already. With `before`, a claim that was made before that time, and never
 * became a link, is made anew: whoever made it was killed.
 */
export function claimIssue(store: Store, ticket: Ref, site: string, before?: string): boolean {
  assertSite(site);
  return store.transaction(db => {
    const id = ticketId(db, ticket);
    const at = now();
    if (db.run('INSERT INTO linked_issue (ticket_id, site, claimed_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [id, site, at]).changes === 1) return true;
    if (before === undefined) return false;
    return db.run('UPDATE linked_issue SET site = ?, claimed_at = ? WHERE ticket_id = ? AND issue_id IS NULL AND claimed_at < ?', [site, at, id, before]).changes === 1;
  });
}

/** Takes a claim back: the issue was certainly not created. A link stays. */
export function releaseIssueClaim(store: Store, ticket: Ref): void {
  store.transaction(db => db.run('DELETE FROM linked_issue WHERE ticket_id = ? AND issue_id IS NULL', [ticketId(db, ticket)]));
}

/** The claim of a ticket whose issue is not known to be created. */
export function claimOf(store: Store, ticket: Ref): { site: string; claimedAt: string } | undefined {
  return store.transaction(db => {
    const row = linkedRow(db, ticket);
    return row === undefined || row.issue_id !== null ? undefined : { site: row.site, claimedAt: row.claimed_at };
  });
}

/** Links an issue to a ticket that is no Jira issue, once. Another issue than it has is refused. */
export function linkIssue(store: Store, ticket: Ref, issue: JiraIssueRef): void {
  store.transaction(db => linkIssueIn(db, ticket, issue));
}

export function linkIssueIn(db: Database, ticket: Ref, { site, issueId, key }: JiraIssueRef): void {
  assertSite(site);
  if (!JIRA_ID.test(issueId) || !ISSUE_KEY.test(key)) throw new Error('This is not an issue of a Jira site, so it was not linked');
  if (isJiraTicket(ticket)) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} is a Jira issue itself, so no other was linked`);
  const id = ticketId(db, ticket);
  db.run(
    `INSERT INTO linked_issue (ticket_id, site, issue_id, key, claimed_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (ticket_id) DO UPDATE SET site = excluded.site, issue_id = excluded.issue_id, key = excluded.key WHERE linked_issue.issue_id IS NULL`,
    [id, site, issueId, key, now()]
  );
  const linked = linkedRow(db, ticket)!;
  if (linked.issue_id !== issueId || linked.site.toLowerCase() !== site.toLowerCase()) throw new Error(`Ticket ${ticket.key} of ${ticket.tracker} has another Jira issue already, so nothing was changed`);
}

/** The tickets that an issue is linked to, also those that have ended, oldest first. The issue's own ticket is not one of them. */
export function linkedWorkIn(db: Database, site: string, issueId: string): Ticket[] {
  return db
    .query<Ref, [string, string]>('SELECT t.tracker, t.key FROM linked_issue l JOIN ticket t ON t.id = l.ticket_id WHERE l.site = ? AND l.issue_id = ? ORDER BY t.id')
    .all(site, issueId)
    .map(ref => findTicketIn(db, ref)!);
}

/** The open work that has an issue already: its own ticket, or one it is linked to. */
export function openWorkOfIssueIn(db: Database, site: string, issueId: string): Ticket | undefined {
  const own = ticketOfIssueIn(db, site, issueId);
  return [...(own === undefined ? [] : [findTicketIn(db, own)!]), ...linkedWorkIn(db, site, issueId)].find(({ stage }) => stage !== 'ended');
}

/** The issue in Jira that was linked to a ticket which is no Jira issue. */
export function linkedIssueOf(store: Store, ticket: Ref): JiraIssueRef | undefined {
  return store.transaction(db => {
    const row = linkedRow(db, ticket);
    return row === undefined || row.issue_id === null || row.key === null ? undefined : { site: row.site, issueId: row.issue_id, key: row.key };
  });
}

/** The issue in Jira of a ticket: the ticket itself, or the one linked to it. */
export function issueOf(store: Store, ticket: Ref): JiraIssueRef | undefined {
  if (!isJiraTicket(ticket)) return linkedIssueOf(store, ticket);
  const own = jiraTicketOf(store, ticket);
  return own === undefined ? undefined : { site: own.site, issueId: own.issueId, key: ticket.key };
}

interface LinkedRow {
  site: string;
  issue_id: string | null;
  key: string | null;
  claimed_at: string;
}

function linkedRow(db: Database, { tracker, key }: Ref): LinkedRow | undefined {
  return (
    db
      .query<LinkedRow, [string, string]>('SELECT l.site, l.issue_id, l.key, l.claimed_at FROM linked_issue l JOIN ticket t ON t.id = l.ticket_id WHERE t.tracker = ? AND t.key = ?')
      .get(tracker, key) ?? undefined
  );
}

function assertSite(site: string): void {
  if (!SITE.test(site.toLowerCase())) throw new Error('This is not a Jira site, so nothing was recorded');
}

function assertRepo(repo: string): void {
  if (!REPO.test(repo)) throw new Error('This is not a repo on GitHub, so it was not recorded');
}
