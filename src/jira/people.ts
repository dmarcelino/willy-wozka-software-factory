import type { ListedPerson, RequiredTickets } from '../config/machine.ts';
import { visibleName } from '../visible.ts';
import { type Jira, JiraError, sameName } from './api.ts';
import { missingFields } from './required.ts';
import type { JiraAccount } from './types.ts';

// Who the listed people are in Jira, and who can answer triage's questions there: docs/jira.md. Whatever Jira does not tell
// counts as no. Nothing here compares a display name: anybody can choose any.

/** A listed person that Jira does not know, or not surely. The factory does not start with a list it cannot follow. */
export class UnknownPerson extends Error {}

/** The listed people of a project with a Jira tracker. */
export interface ResolvedPeople {
  /** Their account ids, for `JiraWho.people`. */
  people: Set<string>;
  /** The GitHub logins of those for whom the list names nothing in Jira. They can start work on GitHub only. */
  without: string[];
}

/**
 * Finds the account of each listed person. Throws an `UnknownPerson` for one who is not found, with what to do about it,
 * and a `JiraError` when Jira gave no answer.
 */
export async function resolvePeople(jira: Jira, listed: readonly ListedPerson[]): Promise<ResolvedPeople> {
  const found: ResolvedPeople = { people: new Set(), without: [] };
  for (const { github, email, jira: id } of listed) {
    const account = await findPerson(jira, { github, email, jira: id });
    if (account === undefined) found.without.push(github);
    else found.people.add(account.id);
  }
  return found;
}

/** The account that the list names for one person. Undefined when it names none. Throws as `resolvePeople` does. */
export async function findPerson(jira: Jira, { github, email, jira: id }: { github: string; email?: string | undefined; jira?: string | undefined }): Promise<JiraAccount | undefined> {
  if (id !== undefined) return await byId(jira, github, id);
  return email === undefined ? undefined : await byAddress(jira, github, email);
}

const askForId = (github: string): string =>
  `Put the account id in the place of it, as \`{ github: ${visibleName(github)}, jira: <account id> }\`: the address of a person's profile page in Jira ends with it.`;

async function byId(jira: Jira, github: string, id: string): Promise<JiraAccount> {
  const account = await jira.user(id);
  if (account === undefined) throw new UnknownPerson(`${jira.site} knows no account with the id that is listed for ${visibleName(github)}. Correct it: the address of a person's profile page in Jira ends with the account id.`);
  if (account.type !== 'atlassian') throw new UnknownPerson(`The Jira account that is listed for ${visibleName(github)} on ${jira.site} is not that of a person: Jira calls it an app, a customer of a service desk, or something else. Such an account cannot start work, so take it off the list.`);
  return account;
}

/**
 * The search also finds people by their display name, and does not say that it did. So only an address that Jira shows on
 * the account counts, and only when one active person has it.
 */
async function byAddress(jira: Jira, github: string, email: string): Promise<JiraAccount> {
  const having = (await jira.users(email)).filter(account => account.active && account.type === 'atlassian' && account.email?.toLowerCase() === email.toLowerCase());
  const [only] = having;
  if (only !== undefined && having.length === 1) return only;
  const why = having.length > 1 ? `shows more than one person with the address ${visibleName(email)}` : `shows no person with the address ${visibleName(email)}. It hides the address of whoever wants that`;
  throw new UnknownPerson(`${jira.site} ${why}, so ${visibleName(github)} is not known there. ${askForId(github)}`);
}

/** Where somebody wrote an answer to triage, and who can give one there. */
export interface InformPlace {
  /** The issue's id. */
  issue: string;
  /** `inform` of the machine configuration: names of roles. Undefined: whoever can edit the issue. */
  inform: readonly string[] | undefined;
  /** The direct members of these roles, as `jiraStart` read them. */
  roleMembers: ReadonlySet<string>;
}

/**
 * Whether this person can answer triage's questions on this issue, beside those who can start work. An app and a customer
 * of a service desk never can, whatever their rights. No, when Jira does not tell. Throws when Jira gave no answer: the
 * comment is then to be read again, so that no answer is lost.
 */
export async function canInform(jira: Jira, account: Pick<JiraAccount, 'id' | 'type'> | null, { issue, inform, roleMembers }: InformPlace): Promise<boolean> {
  if (account?.type !== 'atlassian') return false;
  if (inform !== undefined) return inform.length > 0 && roleMembers.has(account.id);
  return (await told(jira, () => jira.canEdit(account.id, { issue }))) ?? false;
}

/** What Jira answers, or undefined when it does not tell the owner of the token. */
async function told<T>(jira: Jira, ask: () => Promise<T>): Promise<T | undefined> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof JiraError) || (error.status !== 401 && error.status !== 403 && error.status !== 404)) throw error;
    // A token that ended a moment ago gets the same answer. That one is not about the person, and this throws for it.
    if (error.status === 401) await jira.myself();
    return undefined;
  }
}

/** A project with a Jira tracker, for the checks at the start. */
export interface StartPlace {
  /** The key of the Jira project. */
  project: string;
  /** The account of the token. */
  developer: string;
  inform?: readonly string[] | undefined;
  tickets?: RequiredTickets | undefined;
}

export interface JiraStart {
  /** What the developer has to know, a line each. */
  lines: string[];
  /** For `InformPlace`. Empty without `inform`. */
  roleMembers: ReadonlySet<string>;
}

/** What the start says about a Jira project, and what it reads once: whether Jira tells who can inform, the roles, and the fields of a required ticket. */
export async function jiraStart(jira: Jira, { project, developer, inform, tickets }: StartPlace): Promise<JiraStart> {
  const place = `${jira.site} ${project}`;
  const [lines, roleMembers]: [string[], Set<string>] = [[], new Set()];
  const untold = (what: string) => `${place}: only people who can start work can answer triage's questions there. Jira tells ${what} only to somebody with the right "Administer Projects", and your account does not have it.`;
  if (inform === undefined) {
    if ((await told(jira, () => jira.canEdit(developer, { project }))) === undefined) lines.push(untold('who can edit its issues'));
  } else if (inform.length > 0) {
    const roles = await told(jira, () => jira.roles(project));
    if (roles === undefined) lines.push(untold('who is in its roles'));
    for (const name of roles === undefined ? [] : inform) {
      const role = roles?.find(other => sameName(other.name, name));
      if (role === undefined) {
        lines.push(`${place}: Jira knows no role "${visibleName(name)}" there, so nobody counts by it. Correct \`inform\` in the machine configuration.`);
        continue;
      }
      const members = await told(jira, () => jira.roleMembers(project, role.id));
      if (members === undefined) {
        lines.push(`${place}: Jira does not tell who is in the role "${visibleName(name)}", so nobody counts by it.`);
        continue;
      }
      for (const id of members.people) roleMembers.add(id);
      if (members.groups > 0) lines.push(`${place}: the role "${visibleName(name)}" holds ${members.groups === 1 ? 'a group' : `${members.groups} groups`}. Members of a group do not count, only people who are in the role directly.`);
    }
  }
  if (tickets?.required === true && tickets.type !== undefined) lines.push(...(await fieldLines(jira, place, project, tickets, tickets.type)));
  return { lines, roleMembers };
}

/** What keeps the factory from creating a required ticket, as far as Jira tells before. */
async function fieldLines(jira: Jira, place: string, project: string, tickets: RequiredTickets, type: string): Promise<string[]> {
  const answer = await told(jira, async () => ({ fields: await jira.createFields(project, type) }));
  if (answer === undefined) return [`${place}: Jira does not tell which fields a new issue needs. Your account may not create issues there, and \`tickets.required\` needs that.`];
  if (answer.fields === undefined) return [`${place}: Jira offers no issue type "${visibleName(type)}" there, so no ticket can be created, and work that needs one does not start. Correct \`tickets.type\` in the machine configuration.`];
  return missingFields(answer.fields, tickets)
    .map(({ id, name }) => `${place}: a new issue of the type "${visibleName(type)}" needs the field "${visibleName(name)}", so work that needs a ticket does not start. ${id === 'components' ? 'Name components under `tickets.components`' : `Give it a value under \`tickets.fields.${visibleName(id)}\``} in the machine configuration.`);
}
