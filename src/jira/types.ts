// What the factory reads of Jira's answers, checked by `api.ts`: docs/jira.md. Times are in the form `2026-01-05T08:00:00.000Z`,
// whatever Jira's own form, so that two can be compared as text. Ids are text.

/** An account of Atlassian. The id is the same on every site, and stays when the name changes. */
export interface JiraAccount {
  id: string;
  /** The display name, which its owner chooses freely: only for people to read, never compared. */
  name: string;
  /** `app` for apps and automation, `customer` for a customer of a service desk. `unknown` for a type Jira added later. */
  type: 'atlassian' | 'app' | 'customer' | 'unknown';
  /** False when Jira says so. */
  active: boolean;
  /** Only when Jira shows it. */
  email?: string | undefined;
}

/** The order of Jira's categories. One that the factory does not know counts as `done`, so that nothing moves. */
export const CATEGORIES = ['new', 'indeterminate', 'done'] as const;
export type StatusCategory = (typeof CATEGORIES)[number];

export interface JiraStatus {
  id: string;
  name: string;
  category: StatusCategory;
}

/** An issue as the poller needs it. `description` is Jira's document format as it came, for `adf.ts`, or null. */
export interface JiraIssue {
  id: string;
  /** Its key now, which changes when the issue moves to another project. */
  key: string;
  summary: string;
  description: unknown;
  labels: string[];
  assignee: JiraAccount | null;
  creator: JiraAccount | null;
  type: string;
  components: string[];
  status: JiraStatus;
  created: string;
  updated: string;
}

/** An issue in the result of a search: only the fields that were asked for are there. */
export type FoundIssue = Pick<JiraIssue, 'id' | 'key'> & Partial<JiraIssue>;

/** One field of a change. `from` and `to` are ids where the field has them, the other two are what a reader sees. */
export interface JiraChangeItem {
  field: string;
  fieldId?: string | undefined;
  from: string | null;
  to: string | null;
  fromText: string | null;
  toText: string | null;
}

/** One change of an issue, of one or more fields at once. */
export interface JiraChange {
  id: string;
  at: string;
  author: JiraAccount | null;
  items: JiraChangeItem[];
}

export interface JiraComment {
  id: string;
  author: JiraAccount | null;
  /** Who changed it last: its author when nobody did. */
  updatedBy: JiraAccount | null;
  createdAt: string;
  updatedAt: string;
  /** Jira's document format as it came. */
  body: unknown;
  /** Shown only to a role, a group or the agents of a service desk. Its body is dropped when it is read: null. */
  restricted: boolean;
}

/** A transition that the account of the token can take now. */
export interface JiraTransition {
  id: string;
  name: string;
  to: JiraStatus;
  /** The names of the fields it asks for that have no default. */
  asks: string[];
}

/** A field of the form that creates an issue of one type. */
export interface JiraCreateField {
  id: string;
  name: string;
  required: boolean;
  hasDefault: boolean;
}

/** The people who count for one Jira project, by account id: the twin of `Who` in `src/poller/rules.ts`. */
export interface JiraWho {
  /** The account of the token. */
  developer: string;
  /** The accounts of the people on the project's list. */
  people: ReadonlySet<string>;
}

/** Whether this person can start work: the developer or someone on the list, and never an app or a customer, also when listed. */
export function canStartInJira(who: JiraWho, account: Pick<JiraAccount, 'id' | 'type'> | null | undefined): boolean {
  return account !== null && account !== undefined && account.type === 'atlassian' && (account.id === who.developer || who.people.has(account.id));
}

/** What a Jira account id looks like: letters, digits, `:`, `-`, and never white space. */
export const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
/** Jira's id of an issue, a comment or a change. */
export const JIRA_ID = /^[1-9]\d{0,18}$/;
/** The key of a Jira project, and of an issue in it. */
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,49}$/;
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,49}-[1-9]\d{0,9}$/;
/** The only form of a site the factory takes: Jira Cloud. */
export const SITE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/;
