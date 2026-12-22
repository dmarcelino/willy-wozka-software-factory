import { type JiraProject, type Project, readProject, type RequiredTickets } from '../config/machine.ts';
import type { HostStepOptions } from '../host-steps/host-steps.ts';
import { Outgoing } from '../outgoing/text.ts';
import { PR_CHECK_WORKFLOW } from '../pull/notices.ts';
import { isPullTicket } from '../pull/tickets.ts';
import { isDeveloperSpec, isTerminalTicket } from '../spec/developer.ts';
import { findSpec } from '../spec/records.ts';
import { claimIssue, claimOf, isJiraTicket, type JiraIssueRef, linkedIssueOf, linkIssue, releaseIssueClaim } from '../state/jira.ts';
import { repoOf } from '../state/repo.ts';
import type { Store } from '../state/store.ts';
import type { Ref } from '../state/tickets.ts';
import { visible } from '../visible.ts';
import { canonicalOf } from './adf.ts';
import { type Jira, JiraError } from './api.ts';
import { jiraFor } from './connect.ts';
import type { JiraCreateField } from './types.ts';

// The issue in Jira that a project requires for work which did not start from one: docs/jira.md, "Required tickets". It is
// created once, before the work starts, and linked in the factory's state. Which issue is linked comes from the state and
// from the developer's command only, never from a text.

/** What the created issue says of the work. */
export interface WorkToTicket {
  /** The title of the pull request, when there is one. */
  title?: string | undefined;
  /** The name of the OpenSpec change, for a developer's spec. */
  change?: string | undefined;
  /** The pull request the work started from. */
  pull?: { repo: string; number: number } | undefined;
}

export interface Ensured {
  /** `not-required` when the project asks for none, or the ticket is an issue already. */
  result: 'not-required' | 'linked' | 'created';
  issue?: JiraIssueRef | undefined;
}

type EnsureOptions = Pick<HostStepOptions, 'layout' | 'store' | 'signal' | 'jiraTokens' | 'jiraAddress'>;

/** Longer than Jira's search is behind, by far: an issue that it does not show after this was not created. */
export const CLAIM_WAIT_MS = 15 * 60_000;
/** What the search looks back over the claim, for clocks that differ. */
const OVERLAP_MINUTES = 10;
const MAX_SUMMARY = 200;

/**
 * Whether a run of `workflow` is for work that has no issue of its own and can change code: a developer's spec, or a pull
 * request handed to the factory. A verdict changes nothing. An issue on GitHub or in Jira is a ticket already.
 */
export function needsTicket(store: Store, ticket: Ref, workflow: string): boolean {
  if (isJiraTicket(ticket) || workflow === PR_CHECK_WORKFLOW) return false;
  return isTerminalTicket(ticket) || isDeveloperSpec(findSpec(store, ticket)) || isPullTicket({ store }, ticket);
}

/**
 * Links an issue to the ticket when its project requires one and it has none: finds the one that an earlier attempt
 * created without recording it, or creates it. Throws, with what to do, when there is none afterwards: then the work must
 * not start. The first line of `work` that is there gives the summary.
 */
export async function ensureIssue(options: EnsureOptions, ticket: Ref, work: WorkToTicket): Promise<Ensured> {
  const { store, layout } = options;
  const project = readProject(layout.config, repoOf(store, ticket));
  if (!requires(project)) return { result: 'not-required' };
  const linked = linkedIssueOf(store, ticket);
  if (linked !== undefined) return { result: 'linked', issue: linked };

  const { tracker, tickets } = project;
  const jira = jiraFor(options, tracker.site);
  const claim = claimOf(store, ticket);
  if (claim !== undefined) {
    const found = await findCreated(jira, tracker, ticket, Date.parse(claim.claimedAt));
    if (found !== undefined) {
      linkIssue(store, ticket, { site: tracker.site, ...found });
      return { result: 'created', issue: linkedIssueOf(store, ticket) };
    }
    const until = Date.parse(claim.claimedAt) + CLAIM_WAIT_MS;
    if (Date.now() < until) {
      throw new Error(`An attempt at ${claim.claimedAt} to create its issue in Jira ended without an answer, and ${tracker.site} does not show the issue. It is looked for again until ${new Date(until).toISOString()}, and created anew after that.`);
    }
  }
  // Before the claim, so that what the configuration lacks leaves nothing behind.
  await assertFields(jira, tracker, tickets, layout.config);
  if (!claimIssue(store, ticket, tracker.site, claim === undefined ? undefined : new Date(Date.now() - CLAIM_WAIT_MS).toISOString())) {
    throw new Error('Another process of the factory is creating its issue in Jira. It is looked for again at the next attempt.');
  }
  let made: { id: string; key: string };
  try {
    made = await jira.create({
      project: tracker.project, type: tickets.type, components: tickets.components, fields: tickets.fields,
      summary: summaryOf(ticket, work), description: descriptionOf(ticket, work),
    });
  } catch (error) {
    // Certainly not created: the next attempt starts anew. After anything else it can be there.
    if (error instanceof JiraError && error.refused) releaseIssueClaim(store, ticket);
    throw error;
  }
  linkIssue(store, ticket, { site: tracker.site, issueId: made.id, key: made.key });
  return { result: 'created', issue: linkedIssueOf(store, ticket) };
}

/** The entry of a project that requires tickets, with what is needed for it. */
type Requiring = Project & { tracker: JiraProject; tickets: RequiredTickets & { type: string } };

export const requires = (project: Project | undefined): project is Requiring => project?.tracker !== undefined && project.tickets?.required === true && project.tickets.type !== undefined;

/** What the factory fills in itself, by Jira's ids. */
const FILLED = ['project', 'issuetype', 'summary', 'description'];

/** The fields that Jira asks for, and that have no default and no value in the configuration. */
export function missingFields(fields: readonly JiraCreateField[], tickets: Pick<RequiredTickets, 'components' | 'fields'>): JiraCreateField[] {
  const given = [...FILLED, ...(tickets.components.length > 0 ? ['components'] : []), ...Object.keys(tickets.fields)];
  return fields.filter(({ id, required, hasDefault }) => required && !hasDefault && !given.includes(id));
}

/** The keys of the configuration where the missing fields go, for a message. */
export const fieldKeys = (missing: readonly JiraCreateField[]): string =>
  missing.map(({ id, name }) => `"${visible(name)}" (${id === 'components' ? '`tickets.components`' : `\`tickets.fields.${visible(id)}\``})`).join(', ');

async function assertFields(jira: Jira, { site, project }: JiraProject, tickets: RequiredTickets & { type: string }, config: string): Promise<void> {
  const fields = await jira.createFields(project, tickets.type);
  if (fields === undefined) throw new Error(`${project} of ${site} has no issue type "${visible(tickets.type)}", so no issue was created. Correct \`tickets.type\` in ${config}.`);
  const missing = missingFields(fields, tickets);
  if (missing.length > 0) throw new Error(`Jira asks for ${missing.length === 1 ? 'a field' : 'fields'} without a value when an issue of the type "${visible(tickets.type)}" is created in ${project} of ${site}: ${fieldKeys(missing)}. No issue was created. Add ${missing.length === 1 ? 'it' : 'them'} in ${config}.`);
}

/** The last line of a created issue's description, by which the factory finds it again. */
const workItem = ({ tracker, key }: Ref): string => `Work item: ${tracker}/${key}`;

/** The summary: the title of the pull request, or the name of the change. An agent's or a person's text, so cleaned. */
export function summaryOf(ticket: Ref, { title, change }: WorkToTicket): Outgoing<'title'> {
  const text = Outgoing.title(title ?? '').text === '' ? (change ?? ticket.key) : title!;
  // Cut before it is cleaned, so that nothing is cut off that keeps the rest apart. By characters, not by halves of one.
  let length = MAX_SUMMARY;
  let summary = Outgoing.title(text);
  while ([...summary.text].length > MAX_SUMMARY) summary = Outgoing.title([...text].slice(0, (length -= 10)).join(''));
  return summary;
}

export function descriptionOf(ticket: Ref, { change, pull }: WorkToTicket): Outgoing<'jira'> & { readonly document: unknown } {
  const from =
    pull !== undefined ? `The work is on pull request https://${pull.repo}/pull/${pull.number}.` : `The work is the developer's own spec${change === undefined ? '' : ` "${change}"`} in ${ticket.tracker}.`;
  return Outgoing.jiraComment(`The Willy Wozka software factory created this issue, because this project requires a ticket for each change. ${from}\n\n${workItem(ticket)}`);
}

/** The text of the last block of a document, as `canonicalOf` compares two. */
const lastBlock = (document: unknown): string | undefined => canonicalOf(document).split('\n').at(-1);

/**
 * The issue that an earlier attempt created for the ticket: made by the account of the token since the claim, with the
 * line that names the ticket at its end. Nobody else can be its creator.
 */
async function findCreated(jira: Jira, { project }: JiraProject, ticket: Ref, claimedAt: number): Promise<{ issueId: string; key: string } | undefined> {
  const minutes = Math.ceil((Date.now() - claimedAt) / 60_000) + OVERLAP_MINUTES;
  const wanted = lastBlock(descriptionOf(ticket, {}).document);
  let next: string | undefined;
  do {
    const page = await jira.search(`project = "${project}" AND creator = currentUser() AND created >= "-${minutes}m"`, ['description'], { next });
    const found = page.issues.find(({ description }) => description !== undefined && description !== null && lastBlock(description) === wanted);
    if (found !== undefined) return { issueId: found.id, key: found.key };
    next = page.next;
  } while (next !== undefined);
  return undefined;
}
