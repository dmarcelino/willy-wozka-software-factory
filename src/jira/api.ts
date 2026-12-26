import { createHash } from 'node:crypto';
import { shorten } from '../archon.ts';
import type { Outgoing } from '../outgoing/text.ts';
import { visible } from '../visible.ts';
import { checkedSite, jiraAuthorization, jiraNotValid, type JiraTokens, noJiraToken, withoutJiraToken } from './token.ts';
import {
  ACCOUNT_ID, CATEGORIES, type FoundIssue, ISSUE_KEY, JIRA_ID, type JiraAccount, type JiraChange, type JiraChangeItem, type JiraComment, type JiraCreateField, type JiraIssue, type JiraStatus,
  type JiraTransition, PROJECT_KEY,
} from './types.ts';

// The only file that calls Jira's API. What Atlassian documents about these calls, and how sure each fact is: the table in
// the design of the OpenSpec change jira-tickets. The token goes to one address only, that of Atlassian's API. The site
// itself is asked one thing, without the token: its cloud id.
const ADDRESS = 'https://api.atlassian.com';
const LIMIT_MS = 60_000;
/** Jira takes at most this many issues for `reconcileIssues`. */
export const MAX_RECONCILE = 50;
/** More pages than this of one issue's history or comments are not read: the call fails, since a part of them would be a guess. */
const MAX_PAGES = 200;
/** The form of a cloud id. It becomes part of the address that the token goes to. */
const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A call failed. Without a `status` there was no answer. Unless it was never `sent`, nobody knows then whether it was carried out. */
export class JiraError extends Error {
  constructor(
    message: string,
    readonly status?: number | undefined,
    readonly sent = true,
    /** When Jira asked to wait, until when, in milliseconds since 1970. No call goes to the site before it. */
    readonly waitUntil?: number | undefined,
    /** What was tried, in the factory's own words. The message can hold Jira's. */
    readonly operation?: string | undefined
  ) {
    super(message);
  }

  /** Whether Jira certainly did not do it. */
  get refused(): boolean {
    return !this.sent || (this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408);
  }
}

/** The fields of an issue that the factory asks for, by Jira's names. */
export const ISSUE_FIELDS = ['summary', 'description', 'labels', 'assignee', 'creator', 'issuetype', 'components', 'status', 'created', 'updated'] as const;
export type IssueField = (typeof ISSUE_FIELDS)[number];

export interface JiraOptions {
  /** `acme.atlassian.net`. */
  site: string;
  /** The address of the account whose token it is. */
  email: string;
  tokens: JiraTokens;
  signal?: AbortSignal | undefined;
  /** Only tests take another server, for the site and for Atlassian's API. */
  address?: string | undefined;
  /** Only tests take another clock, for the times until which Jira asks to wait. */
  now?: (() => number) | undefined;
}

/** One page of a search. */
export interface JiraFound {
  issues: FoundIssue[];
  /** For the next page. Undefined on the last one. */
  next?: string | undefined;
  /** Jira's time of the answer, in milliseconds since 1970. */
  date?: number | undefined;
}

/** The members of a role: the accounts that are in it directly, and how many groups, or other things, are in it beside them. */
export interface JiraRoleMembers {
  people: string[];
  groups: number;
}

interface Call {
  /** What the call is for, in words for an error. */
  what: string;
  /** The scope it needs, and the right of the account, when a refusal can come from it. */
  needs?: string;
  body?: Record<string, unknown>;
  /** The refusals that are an answer. */
  accept?: readonly number[];
}

interface Answer {
  status: number;
  answer: unknown;
  headers: Headers;
}

/** Until when each site asked to wait. For all clients of this process: several parts of the factory can have their own. */
const waits = new Map<string, number>();

/** One Jira site, as the owner of the token. Every call reads the token again, and none is repeated by itself. */
export class Jira {
  readonly site: string;
  private cloud: Promise<string> | undefined;

  constructor(private readonly options: JiraOptions) {
    this.site = checkedSite(options.site);
    // In basic auth, everything after the first `:` is the token.
    if (!/^[^\s:@\p{C}]+@[^\s:@\p{C}]+$/u.test(options.email)) throw new Error(`The email address for ${this.site} is not one that can be sent, so nothing was sent. Correct it in the machine configuration`);
  }

  /** The account of the token. */
  async myself(): Promise<JiraAccount> {
    const what = `Asking ${this.site} whose token it is`;
    const { answer } = await this.call('GET', '/myself', { what });
    return accountOf(answer, what);
  }

  /** The project with this key, or undefined when Jira does not show it to the account. */
  async project(key: string): Promise<{ id: string; key: string; name: string } | undefined> {
    const what = `Reading the project ${projectKey(key)} of ${this.site}`;
    const { status, answer } = await this.call('GET', `/project/${key}`, { what, accept: [404] });
    if (status === 404) return undefined;
    const { id, key: now, name } = objectOf(answer, what);
    if (!isId(id) || typeof now !== 'string' || !PROJECT_KEY.test(now) || typeof name !== 'string') throw unreadable(what);
    return { id, key: now, name };
  }

  /**
   * One page of a search. It can be behind by minutes, except for the issues in `reconcile`, by their id. Put values into
   * the query with `jqlText` only. The next page is asked for with the same query, fields and `reconcile`.
   */
  async search(jql: string, fields: readonly IssueField[], { reconcile = [], next }: { reconcile?: readonly string[]; next?: string | undefined } = {}): Promise<JiraFound> {
    const what = `Searching for issues of ${this.site}`;
    if (reconcile.length > MAX_RECONCILE) throw new Error(`At most ${MAX_RECONCILE} issues can be reconciled at a time`);
    const { answer, headers } = await this.call('POST', '/search/jql', {
      what, body: {
        jql, maxResults: 100,
        // Without a field Jira gives nothing but the id.
        fields: fields.length === 0 ? ['key'] : fields,
        ...(reconcile.length > 0 && { reconcileIssues: reconcile.map(asNumber) }),
        ...(next !== undefined && { nextPageToken: next }),
      },
    });
    const { issues, nextPageToken: after, isLast } = objectOf(answer, what);
    if (!Array.isArray(issues) || (after !== undefined && after !== null && typeof after !== 'string')) throw unreadable(what);
    // More pages without a way to them would look like the end.
    if (isLast === false && typeof after !== 'string') throw unreadable(what);
    if (typeof after === 'string' && after === next) throw unreadable(what);
    return { issues: issues.map(issue => foundOf(issue, fields, what)), ...(typeof after === 'string' && isLast !== true && { next: after }), ...dated(headers) };
  }

  /** An issue as it is now, by its id or by any key it has had. Undefined when Jira does not show it to the account. */
  async issue(idOrKey: string): Promise<JiraIssue | undefined> {
    return (await this.issueNow(idOrKey))?.issue;
  }

  /** The same with Jira's time of the answer, to the second and rounded down, when Jira said it. */
  async issueNow(idOrKey: string): Promise<{ issue: JiraIssue; date?: number } | undefined> {
    const what = `Reading ${issueName(idOrKey)} of ${this.site}`;
    const { status, answer, headers } = await this.call('GET', `/issue/${idOrKey}?${new URLSearchParams({ fields: ISSUE_FIELDS.join(',') })}`, { what, accept: [404] });
    return status === 404 ? undefined : { issue: foundOf(answer, ISSUE_FIELDS, what) as JiraIssue, ...dated(headers) };
  }

  /** Every change of an issue, oldest first. */
  async history(idOrKey: string): Promise<JiraChange[]> {
    const what = `Reading the history of ${issueName(idOrKey)} of ${this.site}`;
    return (await this.pages(`/issue/${idOrKey}/changelog`, 'values', what)).map(change => changeOf(change, what));
  }

  /** Every comment of an issue, oldest first. The body of a restricted one is dropped here. */
  async comments(idOrKey: string): Promise<JiraComment[]> {
    const what = `Reading the comments of ${issueName(idOrKey)} of ${this.site}`;
    return (await this.pages(`/issue/${idOrKey}/comment`, 'comments', what, { orderBy: 'created' })).map(comment => commentOf(comment, what));
  }

  /** A status by its id, for its category: the history of an issue names only ids. Undefined when Jira does not show it. */
  async status(id: string): Promise<JiraStatus | undefined> {
    const what = `Reading a status of ${this.site}`;
    const { status, answer } = await this.call('GET', `/status/${jiraId(id)}`, { what, accept: [404] });
    return status === 404 ? undefined : statusOf(answer, what);
  }

  /** What the account of the token can do with the status now. An empty list when it may do nothing. */
  async transitions(idOrKey: string): Promise<JiraTransition[]> {
    const what = `Reading the transitions of ${issueName(idOrKey)} of ${this.site}`;
    const { answer } = await this.call('GET', `/issue/${idOrKey}/transitions?expand=transitions.fields`, { what });
    const { transitions } = objectOf(answer, what);
    if (!Array.isArray(transitions)) throw unreadable(what);
    return transitions.filter(transition => (transition as Record<string, unknown> | null)?.isAvailable !== false).map(transition => transitionOf(transition, what));
  }

  /** Takes one transition. */
  async transition(idOrKey: string, transition: string): Promise<void> {
    await this.call('POST', `/issue/${idOrKey}/transitions`, {
      what: `Moving ${issueName(idOrKey)} of ${this.site}`, needs: 'the scope write:jira-work and the right to move the issue', body: { transition: { id: jiraId(transition) } },
    });
  }

  /** Posts a comment, and returns its id in the form the factory knows its own by. */
  async comment(idOrKey: string, text: Outgoing<'jira'>): Promise<string> {
    const what = `Posting a comment on ${issueName(idOrKey)} of ${this.site}`;
    const { answer } = await this.call('POST', `/issue/${idOrKey}/comment`, { what, needs: 'the scope write:jira-work and the right to comment on the issue', body: { body: JSON.parse(text.text) } });
    const { id } = objectOf(answer, what);
    if (!isId(id)) throw unreadable(what);
    return `comment-${id}`;
  }

  /** Adds a link to a page elsewhere. The same address again changes the link that is there. */
  async link(idOrKey: string, { url, title }: { url: string; title: string }): Promise<void> {
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw new Error('Only a page at an https address can be linked on a Jira issue');
    await this.call('POST', `/issue/${idOrKey}/remotelink`, {
      what: `Adding a link to ${issueName(idOrKey)} of ${this.site}`, needs: 'the scope write:jira-work and the right to link issues',
      // By this id Jira knows the link again. It takes at most 255 characters.
      body: { globalId: `willy-wozka-${createHash('sha256').update(url).digest('hex')}`, object: { url, title: title.slice(0, 255) } },
    });
  }

  /**
   * Whether Jira says that this account can edit the issue, or issues of the project. Throws with the status 401, 403 or 404
   * when Jira does not tell the owner of the token, who has to administer the project for it.
   */
  async canEdit(account: string, { issue, project }: { issue?: string; project?: string }): Promise<boolean> {
    if ((issue === undefined) === (project === undefined)) throw new Error('The rights are asked for one issue or for one project');
    const what = `Asking ${this.site} who can edit ${issue === undefined ? `the issues of ${projectKey(project!)}` : issueName(issue)}`;
    // Atlassian documents this call for a key only, and the key changes when the issue moves.
    const place = issue === undefined ? { projectKey: project! } : { issueKey: JIRA_ID.test(issue) ? await this.keyOf(issue, what) : issue };
    const { answer } = await this.call('GET', `/user/permission/search?${new URLSearchParams({ permissions: 'EDIT_ISSUES', accountId: accountId(account), ...place })}`, {
      what, needs: 'the scope read:jira-user and the right "Administer Projects"',
    });
    if (!Array.isArray(answer)) throw unreadable(what);
    // Jira leaves out a filter it does not understand, and then shows others.
    return answer.map(one => accountOf(one, what)).some(({ id }) => id === account);
  }

  private async keyOf(id: string, what: string): Promise<string> {
    const { answer } = await this.call('GET', `/issue/${id}?fields=key`, { what });
    return foundOf(answer, [], what).key;
  }

  /** The roles of a project. Throws with the status 401, 403 or 404 when Jira does not tell. */
  async roles(project: string): Promise<{ id: string; name: string }[]> {
    const what = `Reading the roles of ${projectKey(project)} of ${this.site}`;
    const { answer } = await this.call('GET', `/project/${project}/role`, { what, needs: 'the right "Administer Projects"' });
    // Each name with the address of the role, which ends with its id. The address itself is never called.
    return Object.entries(objectOf(answer, what)).map(([name, address]) => {
      const id = typeof address === 'string' ? /\/role\/([1-9]\d{0,18})$/.exec(address)?.[1] : undefined;
      if (id === undefined) throw unreadable(what);
      return { id, name };
    });
  }

  /** Who is in a role of a project. Throws with the status 401, 403 or 404 when Jira does not tell. */
  async roleMembers(project: string, role: string): Promise<JiraRoleMembers> {
    const what = `Reading the members of a role of ${projectKey(project)} of ${this.site}`;
    const { answer } = await this.call('GET', `/project/${project}/role/${jiraId(role)}`, { what, needs: 'the right "Administer Projects"' });
    const { actors = [] } = objectOf(answer, what);
    if (!Array.isArray(actors)) throw unreadable(what);
    const found: JiraRoleMembers = { people: [], groups: 0 };
    for (const actor of actors as unknown[]) {
      const { type, actorUser } = objectOf(actor, what);
      if (type !== 'atlassian-user-role-actor') {
        // A group, or a kind that Jira added later: whoever is in it does not count, and the start says so.
        found.groups++;
        continue;
      }
      const id = (actorUser as { accountId?: unknown } | null | undefined)?.accountId;
      if (!isAccountId(id)) throw unreadable(what);
      found.people.push(id);
    }
    return found;
  }

  /**
   * The accounts whose display name or address starts with this text, as Jira finds them. An address it hides is left out, so an
   * answer proves nothing about the address unless it holds it. Empty as well when the owner of the token may not look for people.
   */
  async users(query: string): Promise<JiraAccount[]> {
    const what = `Looking for a person on ${this.site}`;
    const { answer } = await this.call('GET', `/user/search?${new URLSearchParams({ query, maxResults: '100' })}`, { what, needs: 'the scope read:jira-user' });
    if (!Array.isArray(answer)) throw unreadable(what);
    return answer.map(one => accountOf(one, what));
  }

  /** The account with this id, or undefined when Jira does not know it. */
  async user(account: string): Promise<JiraAccount | undefined> {
    const what = `Looking up an account on ${this.site}`;
    const { status, answer } = await this.call('GET', `/user?${new URLSearchParams({ accountId: accountId(account) })}`, { what, needs: 'the scope read:jira-user', accept: [404] });
    if (status === 404) return undefined;
    const found = accountOf(answer, what);
    if (found.id !== account) throw unreadable(what);
    return found;
  }

  /** The fields of the form that creates an issue of this type, by the type's name. Undefined when the project has no such type. */
  async createFields(project: string, type: string): Promise<JiraCreateField[] | undefined> {
    const what = `Reading the fields for a new issue of ${projectKey(project)} of ${this.site}`;
    const types = await this.pages(`/issue/createmeta/${project}/issuetypes`, 'issueTypes', what);
    const wanted = types.map(one => objectOf(one, what)).find(({ name }) => typeof name === 'string' && sameName(name, type));
    if (wanted === undefined) return undefined;
    if (!isId(wanted.id)) throw unreadable(what);
    return (await this.pages(`/issue/createmeta/${project}/issuetypes/${wanted.id}`, 'fields', what)).map(field => {
      const { fieldId, key, name, required, hasDefaultValue } = objectOf(field, what);
      const id = fieldId ?? key;
      if (typeof id !== 'string' || typeof name !== 'string' || typeof required !== 'boolean') throw unreadable(what);
      return { id, name, required, hasDefault: hasDefaultValue === true };
    });
  }

  /** Creates an issue, as the owner of the token. A field that it lacks is in the error, by Jira's id of the field. */
  async create({ project, type, summary, description, components, fields }: {
    project: string; type: string; summary: Outgoing<'title'>; description: Outgoing<'jira'>; components: readonly string[]; fields: Readonly<Record<string, unknown>>;
  }): Promise<{ id: string; key: string }> {
    const what = `Creating an issue in ${projectKey(project)} of ${this.site}`;
    const { answer } = await this.call('POST', '/issue', {
      what, needs: 'the scope write:jira-work and the right to create issues',
      body: {
        fields: {
          ...fields,
          // Last, so that no configured field can take their place.
          project: { key: project }, issuetype: { name: type }, summary: summary.text, description: JSON.parse(description.text), ...(components.length > 0 && { components: components.map(name => ({ name })) }),
        },
      },
    });
    const { id, key } = objectOf(answer, what);
    if (!isId(id) || typeof key !== 'string' || !ISSUE_KEY.test(key)) throw unreadable(what);
    return { id, key };
  }

  /** All items of a list with pages. Jira may give fewer on a page than were asked for. */
  private async pages(path: string, name: string, what: string, more: Record<string, string> = {}): Promise<unknown[]> {
    const items: unknown[] = [];
    let before = 0;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { answer } = await this.call('GET', `${path}?${new URLSearchParams({ ...more, startAt: String(items.length), maxResults: '100' })}`, { what });
      const { [name]: listed, total, startAt } = objectOf(answer, what);
      if (!Array.isArray(listed) || typeof total !== 'number' || (startAt !== undefined && startAt !== items.length)) throw unreadable(what);
      // Something was removed in the meantime, so the pages do not fit together, and an item can be on neither.
      if (total < before) throw new JiraError(`${what} failed: it changed while it was read. It can be read again`);
      before = total;
      items.push(...(listed as unknown[]));
      if (items.length >= total) return items;
      if (listed.length === 0) throw unreadable(what);
    }
    throw new JiraError(`${what} failed: there are more than ${MAX_PAGES} pages, so it was not used`);
  }

  /** The id of the site at Atlassian's API. The site says it to everyone, so the token does not go there. Asked once. */
  private async cloudId(): Promise<string> {
    this.cloud ??= this.askCloudId();
    try {
      return await this.cloud;
    } catch (error) {
      this.cloud = undefined;
      throw error;
    }
  }

  private async askCloudId(): Promise<string> {
    const { address } = this.options;
    const what = `Asking ${this.site} for its id`;
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${address === undefined ? `https://${this.site}` : `${address}/site/${this.site}`}/_edge/tenant_info`, { headers: { accept: 'application/json', 'user-agent': 'willy-wozka-software-factory' }, redirect: 'manual', signal: this.limit() });
      text = await response.text();
    } catch (error) {
      // The call that needed the id was not sent.
      throw new JiraError(`${what} failed: no answer (${(error as Error).message})`, undefined, false);
    }
    this.heedWait(response, what, false);
    const id = (parsed(text) as { cloudId?: unknown } | null | undefined)?.cloudId;
    if (response.status !== 200) throw new JiraError(`${what} failed: it answered ${response.status}. There may be no Jira site of that name.`, undefined, false);
    if (typeof id !== 'string' || !CLOUD_ID.test(id)) throw new JiraError(`${what}: it gave an answer that cannot be read, so the token was not sent`, undefined, false);
    return id;
  }

  private limit(): AbortSignal {
    const { signal } = this.options;
    const limit = AbortSignal.timeout(LIMIT_MS);
    return signal === undefined ? limit : AbortSignal.any([signal, limit]);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private get waitsFor(): string {
    return `${this.options.address ?? ''} ${this.site}`;
  }

  /** Throws when the answer asks to wait, and remembers it for the site. */
  private heedWait({ status, headers }: Response, what: string, sent = true): void {
    const wait = waitUntil(status, headers, this.now());
    if (wait === undefined) return;
    waits.set(this.waitsFor, Math.max(wait, waits.get(this.waitsFor) ?? 0));
    throw new JiraError(`${what} failed: Jira got too many requests (${status}). Try again after ${new Date(wait).toISOString()}.`, status, sent, wait, what);
  }

  /** Never repeats a call by itself: one that writes could be carried out twice. */
  private async call(method: 'GET' | 'POST', path: string, { what, needs, body, accept = [] }: Call): Promise<Answer> {
    const { email, tokens, address = ADDRESS } = this.options;
    const until = waits.get(this.waitsFor);
    if (until !== undefined && this.now() < until) {
      throw new JiraError(`${what}: nothing was sent, because ${this.site} asked to wait. Try again after ${new Date(until).toISOString()}.`, undefined, false, until);
    }
    waits.delete(this.waitsFor);
    let token: string | undefined;
    try {
      token = await tokens(this.site);
      if (token === undefined) throw noJiraToken(this.site, tokens.note?.());
    } catch (error) {
      throw new JiraError((error as Error).message, undefined, false);
    }
    const cloud = await this.cloudId();
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${address}/ex/jira/${cloud}/rest/api/3${path}`, {
        method,
        headers: { accept: 'application/json', authorization: jiraAuthorization(email, token), 'user-agent': 'willy-wozka-software-factory', ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
        // Another server must not get the token.
        redirect: 'manual',
        signal: this.limit(),
      });
      text = await response.text();
    } catch (error) {
      throw new JiraError(withoutJiraToken(`${what} failed: no answer from Jira (${(error as Error).message})`, email, token), undefined, true, undefined, what);
    }
    const { status, headers } = response;
    this.heedWait(response, what);
    const answer = parsed(text);
    if (status >= 200 && status < 300) {
      // 204 has no content, as after a transition.
      if (answer === undefined && status !== 204) throw unreadable(what, status);
      return { status, answer, headers };
    }
    if (accept.includes(status)) return { status, answer, headers };
    // The token goes first: a text that was cut could end inside it. A page in the place of an answer is left out.
    const said = visible(shorten(withoutJiraToken(messageOf(answer) ?? '', email, token), 500));
    throw new JiraError(`${what} failed: Jira answered ${status}${said === '' ? '' : `, "${said}"`}.${this.hint(status, needs)}`, status, true, undefined, what);
  }

  /** What to do about a refusal. */
  private hint(status: number, needs = 'the scope read:jira-work'): string {
    if (status === 401) return ` ${jiraNotValid(this.site)}`;
    if (status === 403 || status === 404) return ` The token or its account may lack ${needs}.`;
    if (status >= 300 && status < 400) return ' The factory does not follow a redirect with a token.';
    return '';
  }
}

/** A value for a query, in quotes. In a query an unquoted word can be an operator, and a quote ends the value. */
export function jqlText(value: string): string {
  if (/[\p{Cc}\u2028\u2029]/u.test(value)) throw new Error('A value with a line break or a control character cannot be searched for in Jira');
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

/** Names in Jira are compared without regard to case or the spaces around them. */
export const sameName = (one: string, other: string): boolean => one.trim().toLowerCase() === other.trim().toLowerCase();

/** When Jira asks to wait, the moment until which, in milliseconds. */
function waitUntil(status: number, headers: Headers, now: number): number | undefined {
  const after = headers.get('retry-after');
  // Jira also asks for it when it is busy, and says so with a time.
  if (status !== 429 && (status !== 503 || after === null)) return undefined;
  if (after !== null && /^\d{1,9}$/.test(after.trim())) return now + Number(after) * 1000;
  const named = [after, headers.get('x-ratelimit-reset')].map(time => Date.parse(time ?? '')).find(time => Number.isFinite(time) && time > now);
  return named ?? now + 60_000;
}

function dated(headers: Headers): { date?: number } {
  const date = Date.parse(headers.get('date') ?? '');
  return Number.isFinite(date) ? { date } : {};
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Jira says what is wrong in a list, by field, or both. Atlassian's gateway in front of it has a message. */
function messageOf(answer: unknown): string | undefined {
  const { errorMessages, errors, message } = (answer ?? {}) as { errorMessages?: unknown; errors?: unknown; message?: unknown };
  const said = [
    ...(Array.isArray(errorMessages) ? errorMessages.filter(one => typeof one === 'string') : []),
    ...(typeof errors === 'object' && errors !== null && !Array.isArray(errors) ? Object.entries(errors).map(([field, one]) => `${field}: ${typeof one === 'string' ? one : JSON.stringify(one)}`) : []),
    ...(typeof message === 'string' ? [message] : []),
  ];
  return said.length === 0 ? undefined : said.join(' ');
}

// --- What goes into an address ---

const isId = (id: unknown): id is string => typeof id === 'string' && JIRA_ID.test(id);
const isAccountId = (id: unknown): id is string => typeof id === 'string' && ACCOUNT_ID.test(id);

function jiraId(id: string): string {
  if (!isId(id)) throw new Error(`"${visible(String(id).slice(0, 100))}" is not an id of Jira, so nothing was sent`);
  return id;
}

/** The search takes ids as numbers, unlike the rest of Jira. */
function asNumber(id: string): number {
  const number = Number(jiraId(id));
  if (!Number.isSafeInteger(number)) throw new Error(`The id ${id} is too large to be sent to Jira as a number, so nothing was sent`);
  return number;
}

function accountId(id: string): string {
  if (!isAccountId(id)) throw new Error(`"${visible(String(id).slice(0, 100))}" is not a Jira account id, so nothing was sent`);
  return id;
}

function projectKey(key: string): string {
  if (!PROJECT_KEY.test(key)) throw new Error(`"${visible(String(key).slice(0, 100))}" is not the key of a Jira project, so nothing was sent`);
  return key;
}

/** How a text calls the issue. Checks it too: every address with an issue is made after this. */
function issueName(idOrKey: string): string {
  if (ISSUE_KEY.test(idOrKey)) return idOrKey;
  if (JIRA_ID.test(idOrKey)) return `the issue with the id ${idOrKey}`;
  throw new Error(`"${visible(String(idOrKey).slice(0, 100))}" is not the id or the key of a Jira issue, so nothing was sent`);
}

// --- What Jira answers. A form that is not the documented one is an error, never a guess ---

const unreadable = (what: string, status?: number): JiraError => new JiraError(`${what}: Jira gave an answer that cannot be read`, status, true, undefined, what);

function objectOf(answer: unknown, what: string): Record<string, unknown> {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw unreadable(what);
  return answer as Record<string, unknown>;
}

/** Jira's `2026-01-05T08:00:00.000+0000` in the form in which times can be compared as text. */
function timeOf(time: unknown, what: string): string {
  const [, at, sign] = (typeof time === 'string' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?)(Z|[+-]\d\d:?\d\d)$/.exec(time)) || [];
  const ms = at === undefined ? NaN : Date.parse(`${at}${sign!.replace(/^([+-]\d\d)(\d\d)$/, '$1:$2')}`);
  if (!Number.isFinite(ms)) throw unreadable(what);
  return new Date(ms).toISOString();
}

function accountOf(answer: unknown, what: string): JiraAccount {
  const { accountId: id, displayName, accountType, active, emailAddress } = objectOf(answer, what);
  if (!isAccountId(id)) throw unreadable(what);
  return {
    id, name: typeof displayName === 'string' ? displayName : '',
    type: accountType === 'atlassian' || accountType === 'app' || accountType === 'customer' ? accountType : 'unknown',
    active: active !== false,
    ...(typeof emailAddress === 'string' && emailAddress !== '' && { email: emailAddress }),
  };
}

/** Null when there is nobody, as after an account was deleted, or for what Jira did itself. */
const maybeAccount = (answer: unknown, what: string): JiraAccount | null =>
  answer === undefined || answer === null || (answer as { accountId?: unknown }).accountId === undefined ? null : accountOf(answer, what);

function statusOf(answer: unknown, what: string): JiraStatus {
  const { id, name, statusCategory } = objectOf(answer, what);
  const key = (statusCategory as { key?: unknown } | null | undefined)?.key;
  if (!isId(id) || typeof name !== 'string' || typeof key !== 'string') throw unreadable(what);
  return { id, name, category: CATEGORIES.find(one => one === key) ?? 'done' };
}

const named = (answer: unknown, what: string): string => {
  const { name } = objectOf(answer, what);
  if (typeof name !== 'string') throw unreadable(what);
  return name;
};

/** Each field by Jira's name for it. A field that a project does not have is not in Jira's answer. */
const READ: { [Field in IssueField]: (value: unknown, what: string) => Partial<JiraIssue> } = {
  summary: (value, what) => ({ summary: textOf(value, what) }),
  description: value => ({ description: value ?? null }),
  labels(value, what) {
    if (value !== undefined && value !== null && !(Array.isArray(value) && value.every(label => typeof label === 'string'))) throw unreadable(what);
    return { labels: (value as string[] | undefined | null) ?? [] };
  },
  assignee: (value, what) => ({ assignee: maybeAccount(value, what) }),
  creator: (value, what) => ({ creator: maybeAccount(value, what) }),
  issuetype: (value, what) => ({ type: named(value, what) }),
  components(value, what) {
    if (value !== undefined && value !== null && !Array.isArray(value)) throw unreadable(what);
    return { components: ((value as unknown[] | undefined | null) ?? []).map(component => named(component, what)) };
  },
  status: (value, what) => ({ status: statusOf(value, what) }),
  created: (value, what) => ({ created: timeOf(value, what) }),
  updated: (value, what) => ({ updated: timeOf(value, what) }),
};

function textOf(value: unknown, what: string): string {
  if (typeof value !== 'string') throw unreadable(what);
  return value;
}

function foundOf(answer: unknown, wanted: readonly IssueField[], what: string): FoundIssue {
  const { id, key, fields } = objectOf(answer, what);
  if (!isId(id) || typeof key !== 'string' || !ISSUE_KEY.test(key)) throw unreadable(what);
  const found: FoundIssue = { id, key };
  if (wanted.length === 0) return found;
  const values = objectOf(fields, what);
  for (const field of wanted) Object.assign(found, READ[field](values[field], what));
  return found;
}

const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function changeOf(answer: unknown, what: string): JiraChange {
  const { id, created, author, items } = objectOf(answer, what);
  if (!isId(id) || !Array.isArray(items)) throw unreadable(what);
  return {
    id, at: timeOf(created, what), author: maybeAccount(author, what),
    items: items.map((item): JiraChangeItem => {
      const fields = objectOf(item, what);
      const { field, fieldId, from, fromString, to } = fields;
      if (typeof field !== 'string') throw unreadable(what);
      return {
        field, ...(typeof fieldId === 'string' && { fieldId }), from: textOrNull(from), to: textOrNull(to), fromText: textOrNull(fromString),
        // Every object has a function of this name, also when Jira's answer has no such field.
        toText: Object.hasOwn(fields, 'toString') ? textOrNull(fields.toString) : null,
      };
    }),
  };
}

function commentOf(answer: unknown, what: string): JiraComment {
  const { id, author, updateAuthor, created, updated, body, visibility, jsdPublic } = objectOf(answer, what);
  if (!isId(id)) throw unreadable(what);
  const restricted = (visibility !== undefined && visibility !== null) || (jsdPublic !== undefined && jsdPublic !== true);
  const by = maybeAccount(author, what);
  return { id, author: by, updatedBy: updateAuthor === undefined ? by : maybeAccount(updateAuthor, what), createdAt: timeOf(created, what), updatedAt: timeOf(updated, what), body: restricted ? null : (body ?? null), restricted };
}

function transitionOf(answer: unknown, what: string): JiraTransition {
  const { id, name, to, hasScreen, fields } = objectOf(answer, what);
  if (!isId(id) || typeof name !== 'string') throw unreadable(what);
  // Only a transition with a screen can ask for something. Without the fields of a screen nobody knows what it asks for.
  if (fields === undefined && hasScreen !== false) throw unreadable(what);
  const asks = Object.entries(fields === undefined ? {} : objectOf(fields, what)).flatMap(([key, field]) => {
    const { required, hasDefaultValue, name: called } = objectOf(field, what);
    return required === true && hasDefaultValue !== true ? [typeof called === 'string' ? called : key] : [];
  });
  return { id, name, to: statusOf(to, what), asks };
}
