// A server on this machine in the place of one Jira site and of api.atlassian.com. It imitates only the calls of the
// factory, and answers any other with an error that names it. `jira-contract.ts` holds what it has in common with Jira,
// and `bun run test:jira` tries the same there.
//
// It was built from Atlassian's documentation and from what a public Jira site shows without a sign-in, NOT from a trial
// with a token: the table of facts in the design of the OpenSpec change jira-tickets. What it is unsure about is marked
// "not tried" below.
//
// What it does not show:
// - No page. Whether Jira notifies somebody, draws a preview, or runs a rule for a text cannot be seen here.
// - Whether Jira changes the document of a comment when it keeps it. Here it comes back as it was sent.
// - Scopes. A token is right or wrong here, and reaches everything.
// - Permission schemes, security levels, and rights that somebody has for one issue only. A person has the same rights in every project.
// - Limits of the number of calls. A test answers a call itself with `intercept`.
// - The full query language: only the forms the factory uses.
// - How long a search is behind. It is behind when a test says so with `lag`, until `catchUp()`.
//
// A test acts as any person with `act`. The clock is the stand-in's own: it moves one second per action, so that times only
// grow and never tie, and it is sent as `Date` with each answer.

export const JIRA_TOKEN = 'ATATT3xMadeUpForTests_0123456789=ABCDEF';
export const CLOUD_ID = '11111111-2222-4333-8444-555555555555';

/** The size, in characters of JSON, above which a comment is refused. Atlassian names 32,767 as the limit of a text field; whether it counts the JSON was not tried. */
const COMMENT_LIMIT = 32_767;
/** A search or a read of an issue that asks for comments or the history along with it gets only this many, without an error. Seen on a public site. */
const EMBEDDED = { comments: 20, history: 40 };

/** What a person may do, in every project. */
export interface JiraRights {
  edit: boolean;
  comment: boolean;
  /** "Administer Projects": without it Jira tells nothing about other people's rights and about roles. */
  administer: boolean;
  /** Take transitions. */
  move: boolean;
}

/** Made-up people. The holder of `JIRA_TOKEN` is `ana`, the developer. A test names them by `login`, which Jira does not have. */
export interface JiraPerson {
  login: string;
  /** The account id. */
  id: string;
  name: string;
  email: string;
  /** Jira then does not show the address to others. A user search still finds the person by it. */
  hidden: boolean;
  type: 'atlassian' | 'app' | 'customer';
  active: boolean;
  rights: JiraRights;
}

export interface StandInStatus {
  id: string;
  name: string;
  /** `new`, `indeterminate` or `done`, or one that Jira adds later. */
  category: string;
}

export interface StandInTransition {
  id: string;
  name: string;
  /** The name of the status it leads to. */
  to: string;
  /** The names of the statuses it starts from. Undefined: from every one. */
  from?: string[] | undefined;
  /** The fields on its screen that it asks for. */
  asks?: { id: string; name: string; hasDefault?: boolean }[] | undefined;
}

export interface StandInField {
  id: string;
  name: string;
  required: boolean;
  hasDefault: boolean;
}

export interface StandInRole {
  id: string;
  name: string;
  /** By login. */
  people: string[];
  groups: string[];
}

export interface StandInProject {
  id: string;
  key: string;
  name: string;
  /** Not shown to the holder of the token, and neither are its issues. */
  hidden: boolean;
  /** The first one is that of a new issue. */
  statuses: StandInStatus[];
  transitions: StandInTransition[];
  roles: StandInRole[];
  components: string[];
  types: { id: string; name: string; fields: StandInField[] }[];
}

interface StandInItem {
  field: string;
  fieldId?: string;
  from: string | null;
  fromString: string | null;
  to: string | null;
  toString: string | null;
}

export interface StandInChange {
  id: string;
  author: JiraPerson | null;
  created: number;
  items: StandInItem[];
}

export interface StandInJiraComment {
  id: string;
  /** The id of its issue. */
  issue: string;
  author: JiraPerson;
  updateAuthor: JiraPerson;
  body: unknown;
  created: number;
  updated: number;
  visibility?: { type: 'role' | 'group'; value: string } | undefined;
  /** False for an internal comment of a service desk. */
  jsdPublic: boolean;
}

export interface StandInIssue {
  id: string;
  key: string;
  /** The keys it had in other projects. It still answers to them. */
  oldKeys: string[];
  project: string;
  summary: string;
  /** Jira's document format, or null. */
  description: unknown;
  labels: string[];
  assignee: JiraPerson | null;
  creator: JiraPerson | null;
  type: string;
  components: string[];
  /** The name of its status. */
  status: string;
  created: number;
  updated: number;
  /** Oldest first. A test can change it, for a history that does not add up. */
  changes: StandInChange[];
  /** Links to pages elsewhere. */
  links: { globalId?: string | undefined; url: string; title: string }[];
  /** The other fields it was created with. */
  fields: Record<string, unknown>;
}

/** Who can see a comment, when not everybody. `internal` is one of a service desk for its agents. */
export type Restriction = 'internal' | { type: 'role' | 'group'; value: string };

/** What a test does in Jira, as a person given by login. An issue is given by its id or a key. */
export interface JiraActs {
  /** Labels and an assignee given here leave no entry in the history, as in Jira. A text becomes a document with a paragraph per line. */
  create(fields?: {
    by?: string; project?: string; summary?: string; description?: unknown; labels?: string[]; assignee?: string | null; type?: string; components?: string[]; status?: string; key?: string;
  }): StandInIssue;
  /** Adds one label, or several in one change. */
  label(issue: string, labels: string | string[], by: string): void;
  unlabel(issue: string, labels: string | string[], by: string): void;
  assign(issue: string, assignee: string | null, by: string): void;
  comment(issue: string, body: unknown, by: string, restriction?: Restriction): StandInJiraComment;
  /** Changes the text of a comment, as somebody else too when `by` is given. */
  editComment(comment: string, body: unknown, by?: string): void;
  /** Changes one or more fields in one change. */
  edit(issue: string, fields: { summary?: string; description?: unknown; type?: string; components?: string[] }, by: string): void;
  /** Moves to a status of the project, whatever its transitions allow. */
  move(issue: string, status: string, by: string): void;
  /** Moves the issue to another project, where it gets a new key. Returns that. */
  moveProject(issue: string, project: string, by: string): string;
  remove(issue: string): void;
}

/** A request as it came, with or without the right token. */
export interface JiraRequest {
  /** Like `GET /rest/api/3/issue/10001`, or `GET /_edge/tenant_info` for the site itself. */
  call: string;
  query: string;
  body: string;
  /** Whether the token went along, in any form. */
  token: boolean;
}

export interface StandInJira {
  /** In the place of the site and of https://api.atlassian.com. */
  address: string;
  site: string;
  /** Of the holder of the token. */
  email: string;
  cloudId: string;
  /** By key. `PLAT` and `SHOP` are there. A test changes them directly, or adds one with `project`. */
  projects: Map<string, StandInProject>;
  issues: StandInIssue[];
  comments: StandInJiraComment[];
  /** By login: `ana` holds the token, `rui` is a colleague for the project's list, `bob` a colleague who can edit issues, `eve` can only comment, `robot` is an app and `cleo` a service desk customer. */
  people: Map<string, JiraPerson>;
  /** Adds a person, or changes one. Rights that are not given stay as they are. */
  person(login: string, fields?: Partial<Omit<JiraPerson, 'login' | 'rights'>> & { rights?: Partial<JiraRights> }): JiraPerson;
  /** Adds a project like the two that are there. */
  project(key: string, fields?: Partial<Omit<StandInProject, 'id' | 'key'>>): StandInProject;
  act: JiraActs;
  /** An issue by its id or a key it has or had. */
  issue(idOrKey: string): StandInIssue;
  /** The time of the clock, in the form of the client's times. */
  now(): string;
  /** Sets the clock, in milliseconds since 1970. Times then only grow if it is later. */
  clockTo(at: number): void;
  /** Lets time pass. */
  pass(ms: number): void;
  /** While true, the search does not see what happens. An issue read by its id, or named to be reconciled, is current. False catches up. */
  lag: boolean;
  /** The search sees everything until now, also while `lag` stays true. */
  catchUp(): void;
  /** How many items Jira gives on a page at most, whatever is asked for. Small, so that a client that reads one page is caught. */
  pages: { search: number; history: number; comments: number };
  /** Whether the holder of the token may look for people. Without it a user search is empty, and no error. */
  browseUsers: boolean;
  /** Links on issues are switched off on the site. */
  linksOff: boolean;
  /**
   * What a query names that is not there, such as `id in (…)` with a deleted issue. True: the whole search is refused with 400, as
   * Jira is known to do for keys. False: it is left out. Which of the two Jira does for ids was not tried, so the factory has to cope with both.
   */
  refusesUnknown: boolean;
  /** The status with which Jira refuses to tell rights and roles to somebody who does not administer the project. Atlassian lists several for each; not tried. */
  untold: { rights: 401 | 403 | 404; roles: 401 | 403 | 404 };
  requests: JiraRequest[];
  /** The calls that change something, like `POST /rest/api/3/issue/10001/comment`. A search is sent with POST and changes nothing. */
  writes(): string[];
  /** Answers this request in another way, until it is undefined again. Undefined as its result leaves the request alone. */
  intercept: ((request: Request, body: string) => Response | undefined | Promise<Response | undefined>) | undefined;
  stop(): Promise<void>;
}

/** A document in Jira's format, with a paragraph for each line. */
export const documentOf = (text: string): unknown => ({
  type: 'doc', version: 1, content: text.split('\n').map(line => ({ type: 'paragraph', content: line === '' ? [] : [{ type: 'text', text: line }] })),
});

/** The plain text that a history shows of a document: that of its text parts, a line for each block. */
export function plainOf(document: unknown): string {
  const { text, content = [], type } = (document ?? {}) as { text?: string; content?: unknown[]; type?: string };
  if (typeof text === 'string') return text;
  return content.map(plainOf).join(type === 'paragraph' || type === 'heading' ? '' : '\n');
}

const asDocument = (body: unknown): unknown => (typeof body === 'string' ? documentOf(body) : (body ?? null));
const timeOf = (ms: number): string => new Date(ms).toISOString().replace('Z', '+0000');
const wordsOf = (labels: readonly string[]): string => labels.join(' ');

/** Jira's own refusals. */
class Refusal extends Error {
  constructor(readonly status: number, message: string | undefined, readonly errors: Record<string, string> = {}) {
    super(message ?? '');
  }
}
const noIssue = () => new Refusal(404, 'Issue does not exist or you do not have permission to see it.');

export async function standInJira({ site = 'acme.atlassian.net', email = 'ana@acme.example' }: { site?: string; email?: string } = {}): Promise<StandInJira> {
  let clock = Date.parse('2026-01-05T08:00:00Z');
  const tick = () => (clock += 1000);
  let [issueId, commentId, changeId, projectId, statusId, roleId, personId] = [10_000, 20_000, 30_000, 100, 1, 10_300, 0];
  const [issues, comments, requests]: [StandInIssue[], StandInJiraComment[], JiraRequest[]] = [[], [], []];
  const numbers = new Map<string, number>();

  // --- People ---
  const people = new Map<string, JiraPerson>();
  const person: StandInJira['person'] = (login, { rights, ...fields } = {}) => {
    const known = people.get(login);
    const made: JiraPerson = known ?? {
      login, id: `712020:made-up-${++personId}-${login.replace(/[^A-Za-z0-9]/g, '-')}`, name: login, email: `${login}@acme.example`, hidden: false, type: 'atlassian', active: true,
      rights: { edit: true, comment: true, administer: false, move: true },
    };
    // The same object: issues and comments hold it.
    Object.assign(made, fields);
    Object.assign(made.rights, rights);
    people.set(login, made);
    return made;
  };
  const developer = person('ana', { name: 'Ana Lima', email, rights: { administer: true } });
  person('rui', { name: 'Rui Costa' });
  person('bob', { name: 'Bob Stone' });
  person('eve', { name: 'Eve Moor', rights: { edit: false, move: false } });
  person('robot', { name: 'Automation', type: 'app', email: '' });
  person('cleo', { name: 'Cleo Park', type: 'customer', email: 'cleo@customer.example', rights: { edit: false, move: false } });
  const who = (login: string): JiraPerson => {
    const found = people.get(login);
    if (found === undefined) throw new Error(`The stand-in for Jira has no person ${login}: add them with person()`);
    return found;
  };
  const shownPerson = (one: JiraPerson) => ({
    self: `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/user?accountId=${one.id}`, accountId: one.id, accountType: one.type, displayName: one.name, active: one.active,
    // A hidden address is empty, or not there at all.
    emailAddress: one.hidden && one !== developer ? '' : one.email,
  });

  // --- Projects ---
  const projects = new Map<string, StandInProject>();
  const project: StandInJira['project'] = (key, fields = {}) => {
    const status = (name: string, category: string): StandInStatus => ({ id: String(++statusId), name, category });
    const field = (id: string, name: string, required = false, hasDefault = false): StandInField => ({ id, name, required, hasDefault });
    const usual = () => [
      field('project', 'Project', true), field('issuetype', 'Issue Type', true), field('summary', 'Summary', true), field('reporter', 'Reporter', true, true),
      field('description', 'Description'), field('labels', 'Labels'), field('components', 'Components'), field('assignee', 'Assignee'),
    ];
    const made: StandInProject = {
      id: String(10_000 + ++projectId), key, name: key, hidden: false,
      statuses: [status('To Do', 'new'), status('In Progress', 'indeterminate'), status('In Review', 'indeterminate'), status('Done', 'done')],
      transitions: [{ id: '11', name: 'Reopen', to: 'To Do' }, { id: '21', name: 'Start work', to: 'In Progress' }, { id: '31', name: 'Ask for review', to: 'In Review' }, { id: '41', name: 'Finish', to: 'Done' }],
      roles: [{ id: String(++roleId), name: 'Administrators', people: ['ana'], groups: ['site-admins'] }, { id: String(++roleId), name: 'Analysts', people: ['bob'], groups: [] }],
      components: ['Cart', 'Search'],
      types: ['Task', 'Bug', 'Story'].map((name, index) => ({ id: String(10_001 + index), name, fields: usual() })),
      ...fields,
    };
    projects.set(key, made);
    return made;
  };
  project('PLAT', { name: 'Platform' });
  project('SHOP', { name: 'Shop' });
  const projectAt = (key: string): StandInProject => {
    const found = projects.get(key);
    if (found === undefined) throw new Error(`The stand-in for Jira has no project ${key}: add it with project()`);
    return found;
  };
  const statusIn = (key: string, name: string): StandInStatus => {
    const found = projectAt(key).statuses.find(status => status.name === name);
    if (found === undefined) throw new Error(`The project ${key} has no status ${name} in the stand-in for Jira`);
    return found;
  };
  const shownStatus = (status: StandInStatus) => ({ id: status.id, name: status.name, statusCategory: { id: 2, key: status.category, name: status.category } });

  // --- Issues, and what the search knows of them ---
  const find = (idOrKey: string) => issues.find(({ id, key }) => id === idOrKey || key === idOrKey) ?? issues.find(({ oldKeys }) => oldKeys.includes(idOrKey));
  const issueAt = (idOrKey: string): StandInIssue => {
    const found = find(idOrKey);
    if (found === undefined) throw new Error(`The stand-in for Jira has no issue ${idOrKey}`);
    return found;
  };
  const nextKey = (key: string): string => {
    const number = (numbers.get(key) ?? 0) + 1;
    numbers.set(key, number);
    return `${key}-${number}`;
  };
  let lag = false;
  /** Copies of the issues, as the search sees them while it lags. */
  let index = new Map<string, StandInIssue>();
  const copyOf = (issue: StandInIssue): StandInIssue => ({ ...issue, oldKeys: [...issue.oldKeys], labels: [...issue.labels], components: [...issue.components], changes: [...issue.changes] });
  const catchUp = () => void (index = new Map(issues.map(issue => [issue.id, copyOf(issue)])));

  const happen = (issue: StandInIssue, by: JiraPerson, items: StandInItem[]) => {
    const at = tick();
    issue.changes.push({ id: String(++changeId), author: by, created: at, items });
    issue.updated = at;
  };
  const text = (field: string, fieldId: string | undefined, fromString: string | null, toString: string | null, from: string | null = null, to: string | null = null): StandInItem => ({ field, ...(fieldId !== undefined && { fieldId }), from, fromString, to, toString });
  /** The whole set before and after, separated by spaces, as text. Seen on a public site. */
  const relabel = (issue: StandInIssue, labels: string[], by: JiraPerson) => {
    const before = issue.labels;
    if (wordsOf(before) === wordsOf(labels)) return;
    issue.labels = labels;
    happen(issue, by, [text('labels', 'labels', wordsOf(before), wordsOf(labels))]);
  };
  const setStatus = (issue: StandInIssue, name: string, by: JiraPerson) => {
    const [before, after] = [statusIn(issue.project, issue.status), statusIn(issue.project, name)];
    issue.status = name;
    happen(issue, by, [text('status', 'status', before.name, after.name, before.id, after.id)]);
  };
  const componentId = (key: string, name: string): string => String(40_001 + projectAt(key).components.indexOf(name));
  const typeOf = (key: string, name: string) => {
    const found = projectAt(key).types.find(type => type.name === name);
    if (found === undefined) throw new Error(`The project ${key} has no issue type ${name} in the stand-in for Jira`);
    return found;
  };
  const list = (labels: string | string[]) => {
    const all = [labels].flat();
    const wrong = all.find(label => /\s/.test(label) || label === '');
    if (wrong !== undefined) throw new Error(`Jira takes no label "${wrong}": a label has no spaces`);
    return all;
  };
  const post = (issue: StandInIssue, body: unknown, by: JiraPerson, restriction?: Restriction): StandInJiraComment => {
    const at = tick();
    const made: StandInJiraComment = {
      id: String(++commentId), issue: issue.id, author: by, updateAuthor: by, body: asDocument(body), created: at, updated: at, jsdPublic: restriction !== 'internal',
      ...(restriction !== undefined && restriction !== 'internal' && { visibility: restriction }),
    };
    comments.push(made);
    issue.updated = at;
    return made;
  };
  const make = (key: string | undefined, fields: Omit<StandInIssue, 'id' | 'key' | 'oldKeys' | 'created' | 'updated' | 'changes' | 'links'>): StandInIssue => {
    if (key !== undefined && find(key) !== undefined) throw new Error(`The stand-in for Jira has an issue ${key} already`);
    if (key !== undefined) numbers.set(fields.project, Math.max(numbers.get(fields.project) ?? 0, Number(key.split('-').at(-1))));
    const at = tick();
    const issue: StandInIssue = { id: String(++issueId), key: key ?? nextKey(fields.project), oldKeys: [], created: at, updated: at, changes: [], links: [], ...fields };
    issues.push(issue);
    return issue;
  };
  const act: JiraActs = {
    create({ by = 'ana', key, project: named = key?.replace(/-\d+$/, '') ?? 'PLAT', summary = 'An issue', description = 'Something to do.', labels = [], assignee = null, type = 'Task', components = [], status } = {}) {
      typeOf(named, type);
      return make(key, {
        project: named, summary, description: asDocument(description), labels: list(labels), assignee: assignee === null ? null : who(assignee), creator: who(by), type, components: [...components],
        status: status === undefined ? projectAt(named).statuses[0]!.name : statusIn(named, status).name, fields: {},
      });
    },
    label(at, labels, by) {
      const issue = issueAt(at);
      relabel(issue, [...new Set([...issue.labels, ...list(labels)])], who(by));
    },
    unlabel(at, labels, by) {
      const issue = issueAt(at);
      const gone = list(labels);
      relabel(issue, issue.labels.filter(label => !gone.includes(label)), who(by));
    },
    assign(at, assignee, by) {
      const issue = issueAt(at);
      const [before, after] = [issue.assignee, assignee === null ? null : who(assignee)];
      if (before === after) return;
      issue.assignee = after;
      happen(issue, who(by), [text('assignee', 'assignee', before?.name ?? null, after?.name ?? null, before?.id ?? null, after?.id ?? null)]);
    },
    comment: (at, body, by, restriction) => post(issueAt(at), body, who(by), restriction),
    editComment(id, body, by) {
      const comment = comments.find(one => one.id === id);
      if (comment === undefined) throw new Error(`The stand-in for Jira has no comment ${id}`);
      comment.body = asDocument(body);
      comment.updateAuthor = by === undefined ? comment.author : who(by);
      comment.updated = tick();
      // No entry in the history: an edit shows only in the comment and in the time of the issue.
      issueAt(comment.issue).updated = comment.updated;
    },
    edit(at, { summary, description, type, components }, by) {
      const issue = issueAt(at);
      const items: StandInItem[] = [];
      if (summary !== undefined && summary !== issue.summary) {
        items.push(text('summary', 'summary', issue.summary, summary));
        issue.summary = summary;
      }
      if (description !== undefined) {
        const after = asDocument(description);
        // Not in Jira's document format. Its real form has marks of Jira's old markup, which this one does not show.
        items.push(text('description', 'description', issue.description === null ? null : plainOf(issue.description), after === null ? null : plainOf(after)));
        issue.description = after;
      }
      if (type !== undefined && type !== issue.type) {
        items.push(text('issuetype', 'issuetype', issue.type, type, typeOf(issue.project, issue.type).id, typeOf(issue.project, type).id));
        issue.type = type;
      }
      if (components !== undefined) {
        // One item for each component that comes or goes, under a name with a capital.
        for (const gone of issue.components.filter(one => !components.includes(one))) items.push(text('Component', 'components', gone, null, componentId(issue.project, gone), null));
        for (const come of components.filter(one => !issue.components.includes(one))) items.push(text('Component', 'components', null, come, null, componentId(issue.project, come)));
        issue.components = [...components];
      }
      if (items.length > 0) happen(issue, who(by), items);
    },
    move: (at, status, by) => setStatus(issueAt(at), status, who(by)),
    moveProject(at, key, by) {
      const issue = issueAt(at);
      const [from, to] = [projectAt(issue.project), projectAt(key)];
      const before = issue.key;
      const items = [text('project', 'project', from.name, to.name, from.id, to.id)];
      if (!to.statuses.some(({ name }) => name === issue.status)) {
        items.push(text('status', 'status', issue.status, to.statuses[0]!.name, statusIn(from.key, issue.status).id, to.statuses[0]!.id));
        issue.status = to.statuses[0]!.name;
      }
      issue.oldKeys.push(before);
      issue.project = key;
      issue.key = nextKey(key);
      // Jira names no id for this field.
      items.push(text('Key', undefined, before, issue.key));
      happen(issue, who(by), items);
      return issue.key;
    },
    remove(at) {
      const issue = issueAt(at);
      issues.splice(issues.indexOf(issue), 1);
      comments.splice(0, comments.length, ...comments.filter(comment => comment.issue !== issue.id));
      tick();
    },
  };
  // --- Answers ---
  const shownComment = (comment: StandInJiraComment) => ({
    self: `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/issue/${comment.issue}/comment/${comment.id}`, id: comment.id, author: shownPerson(comment.author), body: comment.body,
    updateAuthor: shownPerson(comment.updateAuthor), created: timeOf(comment.created), updated: timeOf(comment.updated), jsdPublic: comment.jsdPublic, ...(comment.visibility !== undefined && { visibility: comment.visibility }),
  });
  const shownChange = (change: StandInChange) => ({
    id: change.id, ...(change.author !== null && { author: shownPerson(change.author) }), created: timeOf(change.created), items: change.items.map(item => ({ ...item, fieldtype: 'jira' })),
  });
  /** The fields that were asked for, by Jira's names. `*all`, `*navigable` and names starting with `-` are not known here. */
  const fieldsOf = (issue: StandInIssue, wanted: readonly string[]): Record<string, unknown> => {
    const { project: key } = issue;
    const values: Record<string, () => unknown> = {
      summary: () => issue.summary, description: () => issue.description, labels: () => issue.labels, assignee: () => issue.assignee && shownPerson(issue.assignee), creator: () => issue.creator && shownPerson(issue.creator),
      issuetype: () => ({ id: typeOf(key, issue.type).id, name: issue.type, subtask: false }), components: () => issue.components.map(name => ({ id: componentId(key, name), name })),
      status: () => shownStatus(statusIn(key, issue.status)), created: () => timeOf(issue.created), updated: () => timeOf(issue.updated),
      // Cut without an error, as Jira does. The factory must not read them from here.
      comment: () => {
        const all = comments.filter(comment => comment.issue === issue.id);
        return { comments: all.slice(0, EMBEDDED.comments).map(shownComment), maxResults: EMBEDDED.comments, total: all.length, startAt: 0 };
      },
    };
    return Object.fromEntries(wanted.filter(name => name !== 'key').map(name => {
      const value = values[name];
      if (value === undefined) throw new Error(`The stand-in for Jira does not know the field ${name}`);
      return [name, value()];
    }));
  };
  const shownIssue = (issue: StandInIssue, wanted: readonly string[], history = false) => ({
    id: issue.id, key: issue.key, self: `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/issue/${issue.id}`, fields: fieldsOf(issue, wanted),
    ...(history && { changelog: { startAt: 0, maxResults: EMBEDDED.history, total: issue.changes.length, histories: issue.changes.slice(-EMBEDDED.history).reverse().map(shownChange) } }),
  });
  const visibleIssue = (idOrKey: string): StandInIssue => {
    const issue = find(idOrKey);
    if (issue === undefined || projectAt(issue.project).hidden) throw noIssue();
    return issue;
  };
  const visibleProject = (key: string): StandInProject => {
    const found = projects.get(key) ?? [...projects.values()].find(({ id }) => id === key);
    if (found === undefined || found.hidden) throw new Refusal(404, `No project could be found with key '${key}'.`);
    return found;
  };
  const paged = (query: URLSearchParams, name: string, items: unknown[], most: number) => {
    const startAt = Number(query.get('startAt') ?? 0);
    const maxResults = Math.min(Number(query.get('maxResults') ?? most), most);
    return Response.json({ startAt, maxResults, total: items.length, ...(name === 'values' && { isLast: startAt + maxResults >= items.length }), [name]: items.slice(startAt, startAt + maxResults) });
  };

  /** The query forms of the factory: conditions joined with AND, and an order. */
  const matching = (jql: string): { fits: (issue: StandInIssue) => boolean; named: string[]; order: (one: StandInIssue, other: StandInIssue) => number } => {
    const [, where = '', by, direction] = /^(.*?)(?:\s+ORDER BY\s+(created|updated)(?:\s+(ASC|DESC))?)?\s*$/is.exec(jql) ?? [];
    const quoted = String.raw`"((?:[^"\\]|\\["\\])*)"`;
    const rest = { text: where.trim() };
    const take = (pattern: string): string[] | undefined => {
      const found = new RegExp(`^${pattern}`, 'i').exec(rest.text);
      if (found === null) return undefined;
      rest.text = rest.text.slice(found[0].length);
      return found.slice(1).map(value => value.replace(/\\(["\\])/g, '$1'));
    };
    const [conditions, ids]: [((issue: StandInIssue) => boolean)[], string[]] = [[], []];
    for (let more = true; more; more = take(String.raw`\s+AND\s+`) !== undefined) {
      let value: string[] | undefined;
      if ((value = take(String.raw`project\s*=\s*${quoted}`)) !== undefined) {
        const [key] = value;
        // Seen: the search is refused for a project that is not there, or not shown.
        if (projects.get(key!)?.hidden !== false) throw new Refusal(400, `The value '${key}' does not exist for the field 'project'.`);
        conditions.push(issue => issue.project === key);
      } else if ((value = take(String.raw`labels\s*=\s*${quoted}`)) !== undefined) {
        const [label] = value;
        conditions.push(issue => issue.labels.includes(label!));
      } else if ((value = take(String.raw`(updated|created)\s*>=\s*"-(\d+)m"`)) !== undefined) {
        const [field, minutes] = [value[0]!.toLowerCase() as 'updated' | 'created', Number(value[1])];
        conditions.push(issue => issue[field] >= clock - minutes * 60_000);
      } else if (take(String.raw`creator\s*=\s*currentUser\(\)`) !== undefined) {
        conditions.push(issue => issue.creator === developer);
      } else if ((value = take(String.raw`id\s+in\s*\(\s*(\d+(?:\s*,\s*\d+)*)\s*\)`)) !== undefined) {
        const named = value[0]!.split(',').map(id => id.trim());
        ids.push(...named);
        conditions.push(issue => named.includes(issue.id));
      } else throw new Error(`The stand-in for Jira does not know this query: ${jql}`);
    }
    if (rest.text !== '') throw new Error(`The stand-in for Jira does not know this query: ${jql}`);
    const field = (by?.toLowerCase() ?? 'created') as 'created' | 'updated';
    // Without an order Jira promises none: here the newest come first.
    const sign = by !== undefined && direction?.toUpperCase() !== 'DESC' ? 1 : -1;
    return { fits: issue => conditions.every(condition => condition(issue)), named: ids, order: (one, other) => sign * (one[field] - other[field]) };
  };
  const search = (body: Record<string, any>): Response => {
    const { jql, fields = ['id'], maxResults = 50, nextPageToken, reconcileIssues = [] } = body;
    if (typeof jql !== 'string' || jql.trim() === '') throw new Refusal(400, 'Unbounded JQL queries are not allowed here. Please add a search restriction to your query.');
    if (reconcileIssues.length > 50 || !reconcileIssues.every(Number.isInteger)) throw new Refusal(400, 'Invalid request payload. Refer to the REST API documentation and try again.');
    const { fits, named, order } = matching(jql);
    if (made.refusesUnknown) {
      const unknown = named.find(id => find(id) === undefined || projectAt(find(id)!.project).hidden);
      if (unknown !== undefined) throw new Refusal(400, `An issue with key '${unknown}' does not exist for field 'id'.`);
    }
    if (!lag) catchUp();
    const seen = new Map(index);
    for (const id of (reconcileIssues as number[]).map(String)) {
      const now = issues.find(issue => issue.id === id);
      if (now === undefined) seen.delete(id);
      else seen.set(id, copyOf(now));
    }
    const all = [...seen.values()].filter(issue => projects.get(issue.project)?.hidden === false && fits(issue)).sort(order);
    const from = nextPageToken === undefined ? 0 : Number(/^page-(\d+)$/.exec(String(nextPageToken))?.[1] ?? NaN);
    if (!Number.isInteger(from)) throw new Refusal(400, 'The provided next page token is invalid or expired.');
    const until = from + Math.min(maxResults, made.pages.search);
    // Without fields, nothing but the id.
    const only = fields.length === 1 && fields[0] === 'id';
    return Response.json({
      issues: all.slice(from, until).map(issue => (only ? { id: issue.id } : shownIssue(issue, fields, String(body.expand ?? '').includes('changelog')))), isLast: until >= all.length, ...(until < all.length && { nextPageToken: `page-${until}` }),
    });
  };

  const availableTo = (issue: StandInIssue, one: JiraPerson): StandInTransition[] =>
    one.rights.move ? projectAt(issue.project).transitions.filter(({ from }) => from === undefined || from.includes(issue.status)) : [];
  const administers = (status: number) => {
    if (!developer.rights.administer) throw new Refusal(status, status === 404 ? 'No project could be found, or you do not have permission to administer it.' : 'You do not have the permission to see this.');
  };
  const create = ({ fields = {} }: { fields?: Record<string, any> }): Response => {
    const { project: named, issuetype, summary, description = null, labels = [], components = [], assignee, ...others } = fields;
    const target = projects.get(named?.key) ?? [...projects.values()].find(({ id }) => id === named?.id);
    if (target === undefined || target.hidden) throw new Refusal(400, undefined, { project: 'valid project is required' });
    const type = target.types.find(({ id, name }) => id === issuetype?.id || name === issuetype?.name);
    if (type === undefined) throw new Refusal(400, undefined, { issuetype: 'Specify a valid issue type' });
    const errors: Record<string, string> = {};
    for (const { id, name, required, hasDefault } of type.fields) if (required && !hasDefault && (fields[id] ?? '') === '') errors[id] = `${name} is required.`;
    for (const id of Object.keys(fields)) if (!type.fields.some(field => field.id === id)) errors[id] = `Field '${id}' cannot be set. It is not on the appropriate screen, or unknown.`;
    if (typeof summary === 'string' && (summary.length > 255 || summary.includes('\n'))) errors.summary = 'The summary is invalid because it contains newline characters or is too long.';
    if (description !== null && !isDocument(description)) errors.description = 'Operation value must be an Atlassian Document (see the Atlassian Document Format)';
    const unknown = (components as { name: string }[]).find(({ name }) => !target.components.includes(name));
    if (unknown !== undefined) errors.components = `Component name '${unknown.name}' is not valid`;
    if (Object.keys(errors).length > 0) throw new Refusal(400, undefined, errors);
    const issue = make(undefined, {
      project: target.key, summary, description, labels, assignee: assignee === undefined || assignee === null ? null : ([...people.values()].find(({ id }) => id === (assignee.accountId ?? assignee.id)) ?? null), creator: developer, type: type.name,
      components: (components as { name: string }[]).map(({ name }) => name), status: target.statuses[0]!.name, fields: others,
    });
    return Response.json({ id: issue.id, key: issue.key, self: `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/issue/${issue.id}` }, { status: 201 });
  };
  const isDocument = (body: any): boolean => body?.type === 'doc' && body.version === 1 && Array.isArray(body.content);

  const api = (method: string, path: string, query: URLSearchParams, body: string): Response => {
    const given = () => JSON.parse(body) as Record<string, any>;
    const route = `${method} ${path}`;
    let at: RegExpExecArray | null;
    if (route === 'GET /myself') return Response.json(shownPerson(developer));
    if (route === 'POST /search/jql') return search(given());
    if (route === 'POST /issue') return create(given());
    if (route === 'GET /user') {
      const found = [...people.values()].find(({ id }) => id === query.get('accountId'));
      if (found === undefined) throw new Refusal(404, 'Specified user does not exist or you do not have required permissions');
      return Response.json(shownPerson(found));
    }
    if (route === 'GET /user/search') {
      const wanted = (query.get('query') ?? '').toLowerCase();
      // The start of the address, of the display name or of a word in it. A hidden address is matched as well.
      const fits = ({ name, email: address }: JiraPerson) => [address, name, ...name.split(/\s+/)].some(one => one !== '' && one.toLowerCase().startsWith(wanted));
      return Response.json(made.browseUsers && wanted !== '' ? [...people.values()].filter(fits).slice(0, Number(query.get('maxResults') ?? 50)).map(shownPerson) : []);
    }
    if (route === 'GET /user/permission/search') {
      administers(made.untold.rights);
      const [key, project] = [query.get('issueKey'), query.get('projectKey')];
      if (key !== null) visibleIssue(key);
      else if (project !== null) visibleProject(project);
      else throw new Refusal(400, 'Either a project key or an issue key is needed.');
      if (query.get('permissions') !== 'EDIT_ISSUES') throw new Error(`The stand-in for Jira does not know the rights ${query.get('permissions')}`);
      return Response.json([...people.values()].filter(({ id, active, rights }) => active && rights.edit && (query.get('accountId') === null || id === query.get('accountId'))).map(shownPerson));
    }
    if ((at = /^GET \/status\/(\d+)$/.exec(route)) !== null) {
      const found = [...projects.values()].filter(({ hidden }) => !hidden).flatMap(({ statuses }) => statuses).find(({ id }) => id === at![1]);
      if (found === undefined) throw new Refusal(404, 'The status was not found.');
      return Response.json(shownStatus(found));
    }
    if ((at = /^GET \/project\/([^/]+)$/.exec(route)) !== null) {
      const { id, key, name } = visibleProject(at[1]!);
      return Response.json({ id, key, name, self: `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/project/${id}`, projectTypeKey: 'software' });
    }
    if ((at = /^GET \/project\/([^/]+)\/role(?:\/(\d+))?$/.exec(route)) !== null) {
      const { id, roles } = visibleProject(at[1]!);
      administers(made.untold.roles);
      const self = (role: StandInRole) => `https://api.atlassian.com/ex/jira/${CLOUD_ID}/rest/api/3/project/${id}/role/${role.id}`;
      if (at[2] === undefined) return Response.json(Object.fromEntries(roles.map(role => [role.name, self(role)])));
      const role = roles.find(({ id }) => id === at![2]);
      if (role === undefined) throw new Refusal(404, `Can not find a role with the id ${at[2]}`);
      return Response.json({
        self: self(role), id: Number(role.id), name: role.name,
        actors: [
          ...role.people.map(who).map((one, index) => ({ id: 50_000 + index, displayName: one.name, type: 'atlassian-user-role-actor', actorUser: { accountId: one.id } })),
          ...role.groups.map((name, index) => ({ id: 60_000 + index, displayName: name, type: 'atlassian-group-role-actor', actorGroup: { name, displayName: name } })),
        ],
      });
    }
    if ((at = /^GET \/issue\/createmeta\/([^/]+)\/issuetypes(?:\/(\d+))?$/.exec(route)) !== null) {
      const { types } = visibleProject(at[1]!);
      if (at[2] === undefined) return paged(query, 'issueTypes', types.map(({ id, name }) => ({ id, name, subtask: false })), 50);
      const type = types.find(({ id }) => id === at![2]);
      if (type === undefined) throw new Refusal(404, 'The issue type was not found.');
      return paged(query, 'fields', type.fields.map(({ id, name, required, hasDefault }) => ({ fieldId: id, key: id, name, required, hasDefaultValue: hasDefault, operations: ['set'] })), 50);
    }
    if ((at = /^(GET|POST) \/issue\/([^/]+)(?:\/([a-z]+))?$/.exec(route)) !== null) {
      const [, , named, part] = at;
      const known = ['GET ', 'GET changelog', 'GET comment', 'POST comment', 'GET transitions', 'POST transitions', 'POST remotelink'].includes(`${method} ${part ?? ''}`);
      if (known) {
        const issue = visibleIssue(named!);
        const { rights } = developer;
        switch (`${method} ${part ?? ''}`) {
          case 'GET ':
            return Response.json(shownIssue(issue, (query.get('fields') ?? '').split(',').filter(field => field !== ''), (query.get('expand') ?? '').includes('changelog')));
          case 'GET changelog':
            return paged(query, 'values', issue.changes.map(shownChange), made.pages.history);
          case 'GET comment': {
            const own = comments.filter(comment => comment.issue === issue.id);
            return paged(query, 'comments', (query.get('orderBy') === '-created' ? own.reverse() : own).map(shownComment), made.pages.comments);
          }
          case 'POST comment': {
            const { body: document, visibility } = given();
            if (!rights.comment) throw new Refusal(403, 'You do not have the permission to comment on this issue.');
            if (!isDocument(document)) throw new Refusal(400, undefined, { comment: 'Comment body is not valid!' });
            if (JSON.stringify(document).length > COMMENT_LIMIT) throw new Refusal(400, undefined, { comment: 'CONTENT_LIMIT_EXCEEDED' });
            return Response.json(shownComment(post(issue, document, developer, visibility)), { status: 201 });
          }
          case 'GET transitions': {
            const fields = (query.get('expand') ?? '').includes('transitions.fields');
            return Response.json({
              expand: 'transitions', transitions: availableTo(issue, developer).map(({ id, name, to, from, asks = [] }) => ({
                id, name, to: shownStatus(statusIn(issue.project, to)), hasScreen: asks.length > 0, isGlobal: from === undefined, isInitial: false, isAvailable: true, isConditional: false,
                ...(fields && { fields: Object.fromEntries(asks.map(({ id, name, hasDefault = false }) => [id, { required: true, name, key: id, hasDefaultValue: hasDefault, operations: ['set'] }])) }),
              })),
            });
          }
          case 'POST transitions': {
            const { transition, fields = {} } = given();
            const wanted = availableTo(issue, developer).find(({ id }) => id === transition?.id);
            if (wanted === undefined) throw new Refusal(400, 'It seems that you have tried to perform an illegal workflow operation.');
            const missing = (wanted.asks ?? []).filter(({ id, hasDefault }) => hasDefault !== true && fields[id] === undefined);
            if (missing.length > 0) throw new Refusal(400, undefined, Object.fromEntries(missing.map(({ id, name }) => [id, `${name} is required.`])));
            setStatus(issue, wanted.to, developer);
            return new Response(null, { status: 204 });
          }
          case 'POST remotelink': {
            // The status and the words were not tried.
            if (made.linksOff) throw new Refusal(403, 'Issue linking is currently disabled.');
            const { globalId, object } = given();
            if (typeof object?.url !== 'string' || typeof object.title !== 'string') throw new Refusal(400, undefined, { object: "'object' is required." });
            const there = globalId === undefined ? undefined : issue.links.find(link => link.globalId === globalId);
            if (there === undefined) issue.links.push({ globalId, url: object.url, title: object.title });
            else Object.assign(there, { url: object.url, title: object.title });
            tick();
            return Response.json({ id: 10_000 + issue.links.length, self: 'https://api.atlassian.com/' }, { status: there === undefined ? 201 : 200 });
          }
        }
      }
    }
    throw new Error(`The stand-in for Jira has no answer for ${method} ${path}`);
  };

  const signedIn = `Basic ${btoa(`${email}:${JIRA_TOKEN}`)}`;
  const forms = [JIRA_TOKEN, encodeURIComponent(JIRA_TOKEN), btoa(`${email}:${JIRA_TOKEN}`)];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const { pathname, search: query, searchParams } = new URL(request.url);
      const body = await request.text();
      const [own, jira] = [`/site/${site}`, `/ex/jira/${CLOUD_ID}/rest/api/3`];
      const short = pathname.startsWith(`${own}/`) ? pathname.slice(own.length) : pathname.startsWith(`/ex/jira/${CLOUD_ID}/`) ? pathname.slice(`/ex/jira/${CLOUD_ID}`.length) : pathname;
      const sent = [request.url, body, ...[...request.headers].flat()].join('\n');
      requests.push({ call: `${request.method} ${short}`, query: query.slice(1), body, token: forms.some(form => sent.includes(form)) });
      const other = await made.intercept?.(request, body);
      if (other !== undefined) return other;
      let answer: Response;
      try {
        if (request.method === 'GET' && pathname === `${own}/_edge/tenant_info`) answer = Response.json({ cloudId: CLOUD_ID });
        else if (!pathname.startsWith(`${jira}/`)) throw new Error(`The stand-in for Jira has no answer for ${request.method} ${pathname}`);
        // Atlassian's gateway answers this one, not Jira.
        else if (request.headers.get('authorization') !== signedIn) answer = Response.json({ code: 401, message: 'Unauthorized' }, { status: 401 });
        else answer = api(request.method, pathname.slice(jira.length), searchParams, body);
      } catch (error) {
        answer = error instanceof Refusal
          ? Response.json({ errorMessages: error.message === '' ? [] : [error.message], errors: error.errors }, { status: error.status })
          : Response.json({ errorMessages: [(error as Error).message], errors: {} }, { status: 500 });
      }
      if (!answer.headers.has('date')) answer.headers.set('date', new Date(clock).toUTCString());
      return answer;
    },
  });
  const made: StandInJira = {
    address: `http://127.0.0.1:${server.port}`, site, email, cloudId: CLOUD_ID, projects, issues, comments, people, person, project, act, issue: issueAt,
    now: () => new Date(clock).toISOString(),
    clockTo: at => void (clock = at),
    pass: ms => void (clock += ms),
    get lag() {
      return lag;
    },
    set lag(value) {
      // What it sees until then.
      if (value && !lag) catchUp();
      lag = value;
    },
    catchUp,
    pages: { search: 50, history: 20, comments: 20 },
    browseUsers: true, linksOff: false, refusesUnknown: true, untold: { rights: 403, roles: 404 },
    requests,
    writes: () => requests.map(({ call }) => call).filter(call => !call.startsWith('GET ') && !call.endsWith('/search/jql')),
    intercept: undefined,
    stop: () => server.stop(true),
  };
  return made;
}
