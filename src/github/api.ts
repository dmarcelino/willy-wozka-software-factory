import { createHash } from 'node:crypto';
import { shorten } from '../archon.ts';
import type { Outgoing } from '../outgoing/text.ts';
import { visible } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { noToken, notValid, tokenCommand, type Tokens, withoutToken } from './token.ts';

// The only file that calls GitHub's API: `ask`, which `app.ts` uses too, for the calls of a GitHub App. What GitHub documents
// about the calls here: the tables in the design of the OpenSpec change host-steps.
const ADDRESS = 'https://api.github.com';
const LIMIT_MS = 60_000;

/** A call failed. Without a `status` there was no answer. Unless it was never `sent`, nobody knows then whether it was carried out. */
export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status?: number | undefined,
    readonly sent = true,
    /** When GitHub asked to wait, until when, in milliseconds since 1970. */
    readonly waitUntil?: number | undefined,
    /** What was tried, in the factory's own words. The message can hold GitHub's. */
    readonly operation?: string | undefined
  ) {
    super(message);
  }

  /** Whether GitHub certainly did not do it. */
  get refused(): boolean {
    return !this.sent || (this.status !== undefined && this.status >= 400 && this.status < 500 && this.status !== 408);
  }
}

export interface PullRequest {
  number: number;
  url: string;
  /** Whether GitHub has it as a draft. */
  draft?: boolean | undefined;
  /** GitHub's time of the answer that found or made it, to the second, when GitHub said it. */
  answeredAt?: string | undefined;
}

/** A reply posted in the thread of a review comment: its id, and that of the review GitHub made of it. */
export interface Reply {
  /** `review-comment-1234`. */
  id: string;
  /** `review-1234`, when GitHub's answer names the review. */
  review?: string | undefined;
}

/** Who posts the factory's comments: the developer, or the GitHub App of the repo's owner. Made only by `posterFor`. */
export interface Poster {
  /** The id of the app's account. Undefined for the developer: an announcement then holds no account. */
  account: number | undefined;
  /** Posts a comment on an issue or a pull request, and returns its id. */
  comment(number: number, text: Outgoing<'text'>): Promise<string>;
  /**
   * Posts a reply in the thread of a review comment of a pull request. Returns the reply's id and, when GitHub gives it,
   * the id of the review that GitHub makes of the reply, in the forms the factory knows its own by.
   */
  reply(number: number, to: number, text: Outgoing<'text'>): Promise<Reply>;
}

/** A person or a bot on GitHub. The id stays when the login changes. */
export interface Account {
  id: number;
  login: string;
  bot: boolean;
}

/** What GitHub says of a person's rights on the repo. Maintain counts as write, triage as read. */
export type Rights = 'admin' | 'write' | 'read' | 'none';

/** A list read with `list`. */
export type Listed =
  | { modified: false; pollAfterMs?: number | undefined }
  | {
      modified: true;
      items: unknown[];
      /** GitHub's tag of the first page, for the next conditional call. */
      etag?: string | undefined;
      /** There were more pages than were read. */
      more: boolean;
      /** GitHub's time of the answer, in milliseconds since 1970. */
      date?: number | undefined;
      pollAfterMs?: number | undefined;
    };

/** The single-select field `Status` of a Project, with its options in the order of the board. */
export interface StatusField {
  id: string;
  options: { id: string; name: string }[];
}

/** An item of a Project that holds an issue or a pull request, as GitHub gives it. */
export interface ProjectItem {
  id: string;
  project: { id: string; title: string; url: string };
  /** The issue or pull request the item holds, by the repo's `owner/name` and number. Undefined when it holds something else. */
  content?: { repo: string; number: number; kind: 'issue' | 'pull-request' } | undefined;
  /** Undefined when the Project has no single-select field named `Status`. */
  field?: StatusField | undefined;
  /** The id of the item's current option, or undefined when its Status is empty. */
  current?: string | undefined;
}

/** The Projects an issue is on, as far as the token can see them. */
export interface IssueProjects {
  items: ProjectItem[];
  /** Items that GitHub counted but did not show, as when the token may not see their Project. */
  unseen: number;
  /** There were more items than were read. */
  more: boolean;
  /** GitHub refused to list the issue's Projects at all, as it may for a token without the Projects right: its message. */
  refused?: string | undefined;
}

/** At most this many Projects of one issue are read. */
export const MAX_PROJECT_ITEMS = 20;

// The operations of GraphQL, by name, so that the stand-in for GitHub answers them. Archived items are left out. The items of an
// issue and of a pull request are read alike.
const projectsQuery = (operation: string, field: 'issue' | 'pullRequest') => `query ${operation}($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    ${field}(number: $number) {
      projectItems(first: ${MAX_PROJECT_ITEMS}, includeArchived: false) {
        totalCount
        nodes {
          id
          content { __typename ... on Issue { number repository { nameWithOwner } } ... on PullRequest { number repository { nameWithOwner } } }
          project { id title url field(name: "Status") { __typename ... on ProjectV2SingleSelectField { id options { id name } } } }
          fieldValueByName(name: "Status") { __typename ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
        }
      }
    }
  }
}`;
const ISSUE_PROJECTS = projectsQuery('IssueProjects', 'issue');
const PULL_REQUEST_PROJECTS = projectsQuery('PullRequestProjects', 'pullRequest');

/** An edit of the text of an issue or a pull request. */
export interface TextEdit {
  /** Null when GitHub names nobody, as for an account that is gone. */
  by: Account | null;
  at: string;
}

/** Who edited the text of an issue or a pull request, and when, as GitHub lists it: newest first. */
export interface TextEdits {
  /** Without the entry for the text it was created with. */
  edits: TextEdit[];
  /** There were more edits than were read. */
  more: boolean;
}

/** At most this many edits of one text are read. */
export const MAX_TEXT_EDITS = 100;

// The kinds of accounts that GitHub gives a numeric id. An editor of another kind stays unnamed.
const TEXT_EDITS = `query TextEdits($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issueOrPullRequest(number: $number) {
      __typename
      ... on Issue { createdAt userContentEdits(first: ${MAX_TEXT_EDITS}) { ...edits } }
      ... on PullRequest { createdAt userContentEdits(first: ${MAX_TEXT_EDITS}) { ...edits } }
    }
  }
}
fragment edits on UserContentEditConnection {
  totalCount
  nodes { editedAt editor { __typename login ... on User { databaseId } ... on Bot { databaseId } } }
}`;

const MOVE_ITEM = `mutation MoveItem($project: ID!, $item: ID!, $field: ID!, $option: String!) {
  updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) {
    projectV2Item { id }
  }
}`;

/** An error in the list of a GraphQL answer. */
interface GraphQLError {
  type?: string;
  message?: string;
  path?: (string | number)[];
}

/** The types of GraphQL errors that mean the token may not. */
const REFUSALS: readonly string[] = ['FORBIDDEN', 'INSUFFICIENT_SCOPES'];

/** GitHub refused a GraphQL operation in its answer, so it certainly did not do it. */
export class GraphQLRefused extends GitHubError {
  /** GitHub's name for the kind of error, such as `FORBIDDEN`. An error inside GitHub often has none. */
  type?: string | undefined;

  override get refused(): boolean {
    return true;
  }
}

/** What a folder of a repo holds, by the name of each entry. */
export interface FolderEntry {
  name: string;
  /** `file`, `dir` or `symlink`. GitHub shows a submodule as a file without a size. */
  type: string;
  size: number;
  /** The hash of its content. */
  sha: string;
}

/** A folder of the repo as it is on a branch. `none`: nothing has that name. `other`: it is no folder. */
export type Folder = { modified: false } | { modified: true; entries: FolderEntry[] | 'none' | 'other'; etag?: string | undefined };

export interface ListOptions {
  /** The tag of the last answer: an unchanged list is then answered with "not modified", which costs nothing. */
  etag?: string | undefined;
  /** At most this many pages. */
  pages?: number;
  /** Stops after the page for which it says so. */
  enough?: (page: unknown[]) => boolean;
}

const MAX_PAGES = 10;
export interface GitHubOptions {
  repo: string;
  tokens: Tokens;
  signal?: AbortSignal | undefined;
  /** Only tests take another server. */
  address?: string | undefined;
}

export interface Call {
  /** What the call is for, in words for an error. */
  what: string;
  /** The right that it needs. */
  right: string;
  body?: Record<string, unknown>;
  /** The refusals that are an answer. */
  accept?: readonly number[];
  /** Not below the repo, such as `/user`. */
  outside?: boolean;
  headers?: Record<string, string>;
}

export interface Answer {
  status: number;
  answer: unknown;
  headers: Headers;
}

/** GitHub, for one repo. Every call reads the token again. */
export class GitHub {
  private readonly path: string;
  private readonly owner: string;
  private id: Promise<string> | undefined;

  constructor(private readonly options: GitHubOptions) {
    this.path = pathOf(options.repo);
    this.owner = this.path.split('/')[2]!;
  }

  /**
   * Throws unless the token is one the factory may write with. Call it before the first write. It cannot see whether the
   * token reaches other repos or may change workflow files: GitHub has no call that says so. Returns who can see the repo:
   * anything that GitHub does not call public counts as not public.
   */
  async checkToken(): Promise<{ visibility: 'public' | 'private' }> {
    const { repo } = this.options;
    const found = await this.call('GET', '', { what: `Reading ${repo}`, right: 'Contents: read', accept: [404] });
    if (found.status === 404) throw new Error(`The GitHub token for ${repo} does not reach that repo, so nothing was sent. Choose the repo in the settings of the token, or put another in its place: ${tokenCommand(repo)}`);
    const settings = await this.call('GET', '/actions/permissions', { what: `Looking whether the token can read the administration settings of ${repo}`, right: '', accept: [403, 404] });
    // 403 is also the answer to somebody who asks too often, and `call` throws for that one.
    if (settings.status === 200) {
      throw new Error(`The GitHub token for ${repo} can read the administration settings of the repo, so it was not used. Remove "Administration" from the rights of the token on GitHub.`);
    }
    return { visibility: (found.answer as { visibility?: unknown } | undefined)?.visibility === 'public' ? 'public' : 'private' };
  }

  /** GitHub's time now, in the form of its own times: of its answer to a read of the repo. */
  async time(): Promise<string> {
    const { headers } = await this.call('GET', '', { what: `Reading GitHub's time with ${this.options.repo}`, right: 'Contents: read' });
    const { answeredAt } = answered(headers);
    if (answeredAt === undefined) throw unreadable('Reading GitHub\'s time');
    return answeredAt;
  }

  /** The open pull request from a branch of the repo, if there is one. */
  async openPullRequest(branch: string, base: string): Promise<PullRequest | undefined> {
    const query = new URLSearchParams({ state: 'open', head: `${this.owner}:${branch}`, base });
    const { answer, headers } = await this.call('GET', `/pulls?${query}`, { what: `Looking for a pull request of ${visible(branch)}`, right: 'Pull requests: read' });
    if (!Array.isArray(answer)) throw unreadable('Looking for a pull request');
    // GitHub leaves out a filter that it does not understand, and then shows all of them.
    const own = (answer as Record<string, any>[]).find(({ head, base: to }) => head?.ref === branch && to?.ref === base && head?.repo?.full_name?.toLowerCase() === this.fullName);
    return own && { ...pullRequestOf(own), ...answered(headers) };
  }

  async createPullRequest(wanted: NewPullRequest): Promise<PullRequest> {
    return await openWith((path, call) => this.call('POST', path, call), wanted);
  }

  /** The review comments of a pull request, oldest first, as GitHub gives them. */
  async reviewComments(number: number, options: ListOptions = {}): Promise<Listed> {
    return await this.list(`/pulls/${positive(number)}/comments?per_page=100`, options);
  }

  /** Closes a pull request without merging it. One that is closed already stays closed. Returns its state after the call. */
  async closePullRequest(number: number): Promise<string> {
    const what = `Closing pull request #${positive(number)} of ${this.options.repo}`;
    const { answer } = await this.call('PATCH', `/pulls/${number}`, { what, right: 'Pull requests: write', body: { state: 'closed' } });
    const { state } = objectOf(answer, what);
    if (typeof state !== 'string') throw unreadable(what);
    return state;
  }

  /**
   * Closes an issue as completed. One that is closed already is left as it is, with the reason it was closed for. Returns
   * which of the two it was. Refuses a pull request, which GitHub takes for an issue too.
   */
  async closeIssue(number: number): Promise<'closed' | 'already'> {
    const what = `Closing issue #${positive(number)} of ${this.options.repo}`;
    const known = await this.issue(number);
    if (known.pull_request !== undefined) throw new Error(`#${number} of ${this.options.repo} is a pull request and no issue, so it was not closed`);
    if (known.state === 'closed') return 'already';
    const { answer } = await this.call('PATCH', `/issues/${number}`, { what, right: 'Issues: write', body: { state: 'closed', state_reason: 'completed' } });
    if (objectOf(answer, what).state !== 'closed') throw unreadable(what);
    return 'closed';
  }

  /**
   * Deletes a branch of the repo. `gone` when GitHub says it is not there; `stays` with GitHub's reason for any other
   * refusal, such as a protected branch. Throws when GitHub gives no answer, or asks to wait. The name has to come from
   * the factory's records: one with an empty part or `..` is refused before any call.
   */
  async deleteBranch(branch: string): Promise<{ result: 'deleted' | 'gone' } | { result: 'stays'; reason: string }> {
    const parts = branch.split('/');
    if (parts.some(part => part === '' || part === '.' || part.includes('..')) || /[\x00-\x20\x7f~^:?*[\\]/.test(branch)) {
      throw new Error(`"${visible(branch)}" is not the name of a branch, so it was not deleted`);
    }
    const what = `Deleting the branch ${visible(branch)} of ${this.options.repo}`;
    const { status, answer } = await this.call('DELETE', `/git/refs/heads/${parts.map(encodeURIComponent).join('/')}`, { what, right: 'Contents: write', accept: [403, 404, 409, 422] });
    if (status === 204 || (status >= 200 && status < 300)) return { result: 'deleted' };
    const said = messageOf(answer) ?? '';
    // GitHub answers a branch that is not there with 422 and this message, and 404 for a ref it cannot find at all.
    if (status === 404 || (status === 422 && /reference does not exist/i.test(said))) return { result: 'gone' };
    return { result: 'stays', reason: `GitHub answered ${status}${said === '' ? '' : `, "${visible(shorten(said, 500))}"`}.${hint(status, this.options.repo, 'Contents: write')}` };
  }

  /**
   * The items of the issue on Projects, with the field `Status` of each Project and the item's current option. Items that
   * GitHub counts but does not show, or shows with an error that it may not, are counted as unseen.
   */
  async issueProjects(number: number): Promise<IssueProjects | undefined> {
    return await this.projectsOf('issue', number);
  }

  /** The same for a pull request: the items whose content is the pull request. Undefined when there is no pull request of that number. */
  async pullRequestProjects(number: number): Promise<IssueProjects | undefined> {
    return await this.projectsOf('pullRequest', number);
  }

  private async projectsOf(field: 'issue' | 'pullRequest', number: number): Promise<IssueProjects | undefined> {
    const what = `Reading the Projects of #${number} of ${this.options.repo}`;
    const [owner, name] = this.fullName.split('/') as [string, string];
    const [operation, query] = field === 'issue' ? ['IssueProjects', ISSUE_PROJECTS] : ['PullRequestProjects', PULL_REQUEST_PROJECTS];
    const { data, errors } = await this.graphql(operation, query, { owner, name, number: positive(number) }, what);
    // An error for one item, such as a Project the token may not see, leaves that item out. A refusal of the whole list
    // is the answer for a token without the right. Which of the two GitHub gives is to be tried (task 2.1 of ticket-status).
    const at = (error: GraphQLError, ...path: string[]) => path.every((part, index) => error.path?.[index] === part);
    const ofItem = (error: GraphQLError) => at(error, 'repository', field, 'projectItems', 'nodes') && typeof error.path?.[4] === 'number';
    const ofList = (error: GraphQLError) => at(error, 'repository', field, 'projectItems') && error.path?.length === 3 && REFUSALS.includes(error.type ?? '');
    const repository = (data as any)?.repository;
    // No issue of that number: a pull request has the same numbers, and the other way round.
    if (repository !== null && repository?.[field] === null && errors.some(error => at(error, 'repository', field) && error.path?.length === 2 && error.type === 'NOT_FOUND')) return undefined;
    const other = errors.find(error => !ofItem(error) && !ofList(error));
    if (other !== undefined) throw graphQLError(what, other, 'Projects: read');
    const list = errors.find(ofList);
    if (list !== undefined && (repository?.[field]?.projectItems ?? null) === null) {
      return { items: [], unseen: 0, more: false, refused: visible(shorten(list.message ?? list.type ?? '', 500)) };
    }
    const connection = repository?.[field]?.projectItems;
    if (typeof connection !== 'object' || connection === null || !Array.isArray(connection.nodes) || typeof connection.totalCount !== 'number') throw unreadable(what);
    const items: ProjectItem[] = [];
    let unseen = 0;
    for (const node of connection.nodes as unknown[]) {
      const item = projectItemOf(node);
      if (item === undefined) unseen++;
      else items.push(item);
    }
    const shown = connection.nodes.length as number;
    return { items, unseen, more: connection.totalCount > shown };
  }

  /**
   * Who edited the text of an issue or a pull request. A change of its title is no such edit. Undefined when GitHub
   * refuses to show it, or its answer does not have it. Throws when GitHub gives no answer, asks to wait, or says that
   * something went wrong: the next try can bring an answer then.
   */
  async textEdits(number: number): Promise<TextEdits | undefined> {
    const what = `Reading who edited the text of #${positive(number)} of ${this.options.repo}`;
    const [owner, name] = this.fullName.split('/') as [string, string];
    let answer: { data: unknown; errors: GraphQLError[] };
    try {
      answer = await this.graphql('TextEdits', TEXT_EDITS, { owner, name, number }, what, 'Issues: read');
    } catch (error) {
      if (error instanceof GraphQLRefused ? isRefusal(error.type) : error instanceof GitHubError && error.waitUntil === undefined && REFUSED.includes(error.status ?? 0)) return undefined;
      throw error;
    }
    const edits = textEditsOf((answer.data as any)?.repository?.issueOrPullRequest);
    const wrong = edits === undefined ? answer.errors.find(({ type }) => !isRefusal(type)) : undefined;
    if (wrong !== undefined) throw graphQLError(what, wrong, 'Issues: read');
    return edits;
  }

  /** Sets the field `Status` of one item of a Project to one of its options. */
  async moveItem({ project, item, field, option }: { project: string; item: string; field: string; option: string }): Promise<void> {
    const what = `Setting the Status of an item of a Project of ${this.options.repo}`;
    const { data, errors } = await this.graphql('MoveItem', MOVE_ITEM, { project, item, field, option }, what);
    if (errors.length > 0) throw graphQLError(what, errors[0]!, 'Projects: write');
    if (typeof (data as any)?.updateProjectV2ItemFieldValue?.projectV2Item?.id !== 'string') throw unreadable(what);
  }

  /** One GraphQL operation. GitHub answers most refusals with 200 and a list of errors, which is returned. */
  private async graphql(operation: string, query: string, variables: Record<string, unknown>, what: string, right = 'Projects: read'): Promise<{ data: unknown; errors: GraphQLError[] }> {
    const { answer, headers } = await this.call('POST', '/graphql', { what, right, outside: true, body: { query, variables, operationName: operation } });
    const { data, errors = [] } = objectOf(answer, what) as { data?: unknown; errors?: unknown };
    if (!Array.isArray(errors)) throw unreadable(what);
    const listed = errors.map(error => (typeof error === 'object' && error !== null ? error : { message: String(error) }) as GraphQLError);
    const limited = listed.find(error => error.type === 'RATE_LIMITED');
    if (limited !== undefined) {
      const reset = Number(headers.get('x-ratelimit-reset') ?? NaN);
      const wait = headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset) ? reset * 1000 : Date.now() + 60_000;
      throw new GitHubError(`${what} failed: GitHub got too many requests. Try again after ${new Date(wait).toISOString()}.`, undefined, true, wait, what);
    }
    if (data === undefined || data === null) {
      if (listed.length > 0) throw graphQLError(what, listed[0]!, right);
      throw unreadable(what);
    }
    return { data, errors: listed };
  }

  /** Whether anyone can read the repo. Without the check of the token that `checkToken` makes. */
  async isPublic(): Promise<boolean> {
    const what = `Reading who can see ${this.options.repo}`;
    const { answer } = await this.call('GET', '', { what, right: 'Metadata: read' });
    return objectOf(answer, what).visibility === 'public';
  }

  /** The branch that pull requests go to and that tickets start from. */
  async defaultBranch(): Promise<string> {
    const what = `Reading the default branch of ${this.options.repo}`;
    const { answer } = await this.call('GET', '', { what, right: 'Metadata: read' });
    const { default_branch: name } = objectOf(answer, what);
    if (typeof name !== 'string' || name === '') throw unreadable(what);
    return name;
  }

  /** What a folder holds on a branch, or the root for an empty path. GitHub names at most 1,000 entries. */
  async folder(path: string, branch: string, etag?: string): Promise<Folder> {
    const what = `Reading ${path === '' ? 'the root' : path} of ${this.options.repo}`;
    const found = await this.call('GET', `/contents${path === '' ? '' : `/${path.split('/').map(encodeURIComponent).join('/')}`}?${new URLSearchParams({ ref: branch })}`, {
      what, right: 'Contents: read', accept: [304, 404], ...(etag !== undefined && { headers: { 'if-none-match': etag } }),
    });
    if (found.status === 304) return { modified: false };
    if (found.status === 404) {
      // A repo that can be read has a root, except when nothing was ever pushed to it.
      if (path === '' && !/empty/i.test(messageOf(found.answer) ?? '')) throw new GitHubError(`${what} failed: GitHub answered 404.${hint(404, this.options.repo, 'Contents: read')}`, 404, true, undefined, what);
      return { modified: true, entries: 'none' };
    }
    if (!Array.isArray(found.answer)) return { modified: true, entries: 'other' };
    const entries = found.answer.map(entry => {
      const { name, type, size, sha } = objectOf(entry, what);
      if (typeof name !== 'string' || typeof type !== 'string' || typeof size !== 'number' || typeof sha !== 'string') throw unreadable(what);
      return { name, type, size, sha };
    });
    return { modified: true, entries, etag: found.headers.get('etag') ?? undefined };
  }

  /** The content of a file by its hash, or undefined when it is no text in UTF-8. */
  async fileText(sha: string): Promise<string | undefined> {
    const what = `Reading a file of ${this.options.repo}`;
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw unreadable(what);
    const { answer } = await this.call('GET', `/git/blobs/${sha}`, { what, right: 'Contents: read' });
    const { content, encoding } = objectOf(answer, what);
    if (typeof content !== 'string' || encoding !== 'base64') throw unreadable(what);
    const bytes = Buffer.from(content, 'base64');
    const text = bytes.toString('utf8');
    return Buffer.from(text).equals(bytes) ? text : undefined;
  }

  /** Whether a job in this environment waits for a person. `hidden`: GitHub does not show it, or there is none of that name. */
  async environmentWaits(name: string): Promise<'waits' | 'open' | 'hidden'> {
    const what = `Reading the environment ${visible(name)} of ${this.options.repo}`;
    const { status, answer } = await this.call('GET', `/environments/${encodeURIComponent(name)}`, { what, right: 'Actions: read', accept: [403, 404] });
    if (status === 403 || status === 404) return 'hidden';
    const { protection_rules: rules } = objectOf(answer, what);
    if (!Array.isArray(rules)) return 'open';
    return rules.some(rule => rule?.type === 'required_reviewers' && Array.isArray(rule.reviewers) && rule.reviewers.length > 0) ? 'waits' : 'open';
  }

  /** The owner of the token. */
  async tokenOwner(): Promise<Account> {
    const { answer } = await this.call('GET', '/user', { what: 'Asking GitHub whose token it is', right: '', outside: true });
    return accountOf(answer, 'Asking GitHub whose token it is');
  }

  /** The account with this login, or undefined when there is none. */
  async account(login: string): Promise<Account | undefined> {
    if (!LOGIN.test(login)) throw new Error(`"${visible(login)}" is not a GitHub login`);
    const what = `Looking up ${login} on GitHub`;
    const found = await this.call('GET', `/users/${login}`, { what, right: '', outside: true, accept: [404] });
    return found.status === 404 ? undefined : accountOf(found.answer, what);
  }

  /** What GitHub says of the rights of a person on the repo. */
  async rightsOf(login: string): Promise<Rights> {
    if (!LOGIN.test(login)) throw new Error(`"${visible(login)}" is not a GitHub login`);
    const what = `Asking GitHub for the rights of ${login} on ${this.options.repo}`;
    const { answer } = await this.call('GET', `/collaborators/${login}/permission`, { what, right: 'Metadata: read' });
    const { permission } = (answer ?? {}) as { permission?: unknown };
    if (permission !== 'admin' && permission !== 'write' && permission !== 'read' && permission !== 'none') throw unreadable(what);
    return permission;
  }

  /** An issue or a pull request as an issue, as GitHub gives it. */
  async issue(number: number): Promise<Record<string, unknown>> {
    const what = `Reading #${number} of ${this.options.repo}`;
    const { answer } = await this.call('GET', `/issues/${positive(number)}`, { what, right: 'Issues: read' });
    return objectOf(answer, what);
  }

  /** A pull request, as GitHub gives it. */
  async pullRequest(number: number): Promise<Record<string, unknown>> {
    const what = `Reading pull request #${number} of ${this.options.repo}`;
    const { answer } = await this.call('GET', `/pulls/${positive(number)}`, { what, right: 'Pull requests: read' });
    return objectOf(answer, what);
  }

  /**
   * A list of the repo that GitHub gives inside an object, such as the check runs of a commit under `check_runs`, page by
   * page, as `list` follows them. A 403 or a 404 is an answer, for a right the token may lack: GitHub's status and
   * message. For `src/github/ci.ts`, which makes sense of the items.
   */
  async listIn(path: string, key: string, { what, right, pages = MAX_PAGES }: { what: string; right: string; pages?: number }): Promise<{ refused: number; message: string } | { items: unknown[]; more: boolean }> {
    let answer = await this.call('GET', path, { what, right, accept: [403, 404] });
    if (answer.status === 403 || answer.status === 404) return { refused: answer.status, message: visible(shorten(messageOf(answer.answer) ?? '', 500)) };
    const items: unknown[] = [];
    for (let page = 1; ; page++) {
      const found = (answer.answer as Record<string, unknown> | undefined)?.[key];
      if (!Array.isArray(found)) throw unreadable(what);
      items.push(...found);
      const next = nextPage(answer.headers.get('link'));
      if (next === undefined) return { items, more: false };
      if (page >= pages) return { items, more: true };
      answer = await this.call('GET', await this.below(next, what), { what, right });
    }
  }

  /**
   * The log of a job of GitHub Actions. GitHub answers with a redirect to a host that stores it: that one gets no token,
   * is asked once, and its answer is read up to `maxBytes`. `cut` when there was more. A 403, 404 or 410 of GitHub is an
   * answer, for a right the token may lack or a log that is gone.
   */
  async jobLog(job: number, maxBytes: number): Promise<{ refused: number; message: string } | { text: string; cut: boolean }> {
    const what = `Reading the log of job ${positive(job)} of ${this.options.repo}`;
    const answer = await this.call('GET', `/actions/jobs/${job}/logs`, { what, right: 'Actions: read', accept: [302, 403, 404, 410] });
    if (answer.status !== 302) return { refused: answer.status, message: visible(shorten(messageOf(answer.answer) ?? '', 500)) };
    let at: URL;
    try {
      at = new URL(answer.headers.get('location') ?? '');
    } catch {
      throw unreadable(what);
    }
    if (at.protocol !== 'https:' && at.protocol !== 'http:') throw unreadable(what);
    const { signal } = this.options;
    const limit = AbortSignal.timeout(LIMIT_MS);
    try {
      // Without the token, and without following another redirect: GitHub names a place that needs neither.
      const response = await fetch(at, { headers: { 'user-agent': 'willy-wozka-software-factory' }, redirect: 'manual', signal: signal === undefined ? limit : AbortSignal.any([signal, limit]) });
      if (!response.ok || response.body === null) {
        await response.body?.cancel();
        throw new GitHubError(`${what} failed: the host that stores it answered ${response.status}.`, response.status);
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      let cut = false;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (size + value.length > maxBytes) {
          chunks.push(value.subarray(0, maxBytes - size));
          cut = true;
          await reader.cancel();
          break;
        }
        chunks.push(value);
        size += value.length;
      }
      return { text: new TextDecoder().decode(Buffer.concat(chunks)), cut };
    } catch (error) {
      if (error instanceof GitHubError) throw error;
      throw new GitHubError(`${what} failed: no answer from the host that stores it (${(error as Error).message})`);
    }
  }

  /**
   * Reads a list of the repo, such as `/issues/events?per_page=100`, page by page. Only the first page is asked for
   * conditionally. Follows a next page only on GitHub's own address and below the repo, named by its owner and name or,
   * as GitHub does for some lists, by the repo's own id.
   */
  async list(path: string, { etag, pages = MAX_PAGES, enough }: ListOptions = {}): Promise<Listed> {
    const what = `Reading ${path.split('?')[0]} of ${this.options.repo}`;
    const right = path.startsWith('/pulls') ? 'Pull requests: read' : 'Issues: read';
    const first = await this.call('GET', path, { what, right, accept: [304], ...(etag !== undefined && { headers: { 'if-none-match': etag } }) });
    const pollAfterMs = pollAfter(first.headers);
    if (first.status === 304) return { modified: false, pollAfterMs };
    const items: unknown[] = [];
    let answer = first;
    for (let page = 1; ; page++) {
      if (!Array.isArray(answer.answer)) throw unreadable(what);
      items.push(...answer.answer);
      const next = nextPage(answer.headers.get('link'));
      if (next === undefined || enough?.(answer.answer)) return { modified: true, items, etag: first.headers.get('etag') ?? undefined, more: false, date: dateOf(first.headers), pollAfterMs };
      if (page >= pages) return { modified: true, items, etag: first.headers.get('etag') ?? undefined, more: true, date: dateOf(first.headers), pollAfterMs };
      answer = await this.call('GET', await this.below(next, what), { what, right });
    }
  }

  /**
   * The part of a next page's address below the repo. Refuses any other place: the token goes along, and a page of
   * another repo would be read as one of this repo. `/repositories/<id>/` counts only with this repo's id.
   */
  private async below(next: string, what: string): Promise<string> {
    const { address = ADDRESS } = this.options;
    const base = new URL(`${address}${this.path}`);
    const byId = new URL(`${address}/repositories/`);
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw unreadable(what);
    }
    const elsewhere = new GitHubError(`${what}: GitHub named a next page elsewhere, so it was not read`);
    if (url.origin !== base.origin) throw elsewhere;
    if (url.pathname.startsWith(`${base.pathname}/`)) return `${url.pathname.slice(base.pathname.length)}${url.search}`;
    const named = url.pathname.startsWith(byId.pathname) ? /^([1-9]\d{0,18})(\/.*)$/.exec(url.pathname.slice(byId.pathname.length)) : null;
    if (named === null || named[1] !== (await this.repoId(what))) throw elsewhere;
    return `${named[2]}${url.search}`;
  }

  /** This repo's id, as GitHub names it in some addresses. Asked once. */
  private async repoId(what: string): Promise<string> {
    this.id ??= this.call('GET', '', { what, right: 'Metadata: read' }).then(({ answer }) => {
      const id = (answer as Record<string, unknown> | undefined)?.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw unreadable(what);
      return String(id);
    });
    try {
      return await this.id;
    } catch (error) {
      this.id = undefined;
      throw error;
    }
  }

  private get fullName(): string {
    return this.path.slice('/repos/'.length).toLowerCase();
  }

  private async call(method: Method, path: string, call: Call): Promise<Answer> {
    return await askAsDeveloper(this.options, method, `${call.outside ? '' : this.path}${path}`, call);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** A call with the developer's token for the repo, read again for each. */
async function askAsDeveloper({ repo, tokens, signal, address }: GitHubOptions, method: Method, path: string, call: Call): Promise<Answer> {
  let token: string | undefined;
  try {
    token = await tokens(repo);
    if (token === undefined) throw noToken(repo, tokens.note?.());
  } catch (error) {
    throw new GitHubError((error as Error).message, undefined, false);
  }
  return await ask({ ...call, method, path, token, signal, address, hint: status => hint(status, repo, call.right) });
}

export interface Asked extends Omit<Call, 'right' | 'outside'> {
  method: Method;
  /** From the root of the API, such as `/user`. */
  path: string;
  /** What the call is signed in with: no error shows it. */
  token: string;
  signal?: AbortSignal | undefined;
  /** Only tests take another server. */
  address?: string | undefined;
  /** What to do about a refusal, with a space before it, or nothing. */
  hint: (status: number) => string;
}

/**
 * One call of GitHub's API. Follows no redirect. Never repeats a call by itself: one that writes could be carried out
 * twice.
 */
export async function ask({ method, path, what, token, body, accept = [], headers: more = {}, signal, address = ADDRESS, hint }: Asked): Promise<Answer> {
  let response: Response;
  let text: string;
  const limit = AbortSignal.timeout(LIMIT_MS);
  try {
    response = await fetch(`${address}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28', 'user-agent': 'willy-wozka-software-factory',
        ...(body && { 'content-type': 'application/json' }),
        ...more,
      },
      ...(body && { body: JSON.stringify(body) }),
      // Another server must not get the token.
      redirect: 'manual',
      signal: signal === undefined ? limit : AbortSignal.any([signal, limit]),
    });
    text = await response.text();
  } catch (error) {
    throw new GitHubError(withoutToken(`${what} failed: no answer from GitHub (${(error as Error).message})`, token), undefined, true, undefined, what);
  }
  const { status, headers } = response;
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    answer = undefined;
  }
  const wait = waitUntil(status, headers, messageOf(answer));
  if (wait !== undefined) throw new GitHubError(`${what} failed: GitHub got too many requests (${status}). Try again after ${new Date(wait).toISOString()}.`, status, true, wait, what);
  if (status >= 200 && status < 300) {
    // 204 has no content, as for a deleted branch.
    if (answer === undefined && status !== 204) throw unreadable(what);
    return { status, answer, headers };
  }
  if (accept.includes(status)) return { status, answer, headers };
  // Without the token before it is made shorter: a part of one would not be found.
  const said = visible(shorten(withoutToken(messageOf(answer) ?? text, token), 500));
  throw new GitHubError(`${what} failed: GitHub answered ${status}${said === '' ? '' : `, "${said}"`}.${hint(status)}`, status, true, undefined, what);
}

/** Sends one call that posts something in a repo, by its path below it. */
export type Send = (path: string, call: Call) => Promise<Answer>;

/** Comments and replies through `send`, for the account that signs in there. */
export function posterWith(send: Send, account: number | undefined): Poster {
  return {
    account,
    async comment(number, text) {
      const { answer } = await send(`/issues/${number}/comments`, { what: `Posting a comment on #${number}`, right: 'Issues: write', body: { body: text.text } });
      const { id } = (answer ?? {}) as { id?: unknown };
      if (typeof id !== 'number') throw unreadable('Posting a comment');
      // GitHub numbers the comments of reviews on their own.
      return `comment-${id}`;
    },
    async reply(number, to, text) {
      const what = `Replying to review comment ${positive(to)} on pull request #${positive(number)}`;
      const { answer } = await send(`/pulls/${number}/comments/${to}/replies`, { what, right: 'Pull requests: write', body: { body: text.text } });
      const { id, pull_request_review_id: review } = (answer ?? {}) as { id?: unknown; pull_request_review_id?: unknown };
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw unreadable(what);
      return { id: `review-comment-${id}`, ...(typeof review === 'number' && Number.isSafeInteger(review) && review > 0 && { review: `review-${review}` }) };
    },
  };
}

/** The developer as the one who posts. Only `posterFor` of the host steps makes it, for a repo whose owner has no app. */
export const developerPoster = (options: GitHubOptions): Poster => posterWith((path, call) => askAsDeveloper(options, 'POST', `${pathOf(options.repo)}${path}`, call), undefined);

export interface NewPullRequest {
  branch: string;
  base: string;
  title: Outgoing<'title'>;
  text: Outgoing<'text'>;
  draft: boolean;
}

/** Opens a pull request through `send`. */
export async function openWith(send: Send, { branch, base, title, text, draft }: NewPullRequest): Promise<PullRequest> {
  const { answer, headers } = await send('/pulls', {
    what: `Opening a pull request from ${visible(branch)} to ${visible(base)}`, right: 'Pull requests: write',
    body: { title: title.text, head: branch, base, body: text.text, draft, maintainer_can_modify: false },
  });
  return { ...pullRequestOf(answer), ...answered(headers) };
}

/** Where the API has a repo. */
export function pathOf(repo: string): string {
  const [, owner, name] = checkedRepo(repo).split('/') as [string, string, string];
  return `/repos/${owner}/${name}`;
}

/** What to do about a refusal. */
function hint(status: number, repo: string, right: string): string {
  if (status === 401) return ` ${notValid(repo)}`;
  if (status === 403 || status === 404) return ` The token may lack the right "${right}".`;
  return movedHint(status);
}

/** For a redirect. */
export const movedHint = (status: number): string => (status >= 300 && status < 400 ? ' The repo may have been renamed or moved. The factory does not follow that with a token.' : '');

/** When GitHub asks to wait, the moment until which, in milliseconds. A 403 can mean that too. */
function waitUntil(status: number, headers: Headers, said = ''): number | undefined {
  if (status !== 403 && status !== 429) return undefined;
  const [after, reset] = [Number(headers.get('retry-after') ?? NaN), Number(headers.get('x-ratelimit-reset') ?? NaN)];
  if (Number.isFinite(after)) return Date.now() + after * 1000;
  if (headers.get('x-ratelimit-remaining') === '0' && Number.isFinite(reset)) return reset * 1000;
  // Its second limit can come with nothing but a message. GitHub then asks to wait for at least a minute.
  return status === 429 || /rate limit|abuse detection/i.test(said) ? Date.now() + 60_000 : undefined;
}

/** How long GitHub asks to wait before the same list is read again. */
function pollAfter(headers: Headers): number | undefined {
  const seconds = Number(headers.get('x-poll-interval') ?? NaN);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * 1000 : undefined;
}

function dateOf(headers: Headers): number | undefined {
  const date = Date.parse(headers.get('date') ?? '');
  return Number.isFinite(date) ? date : undefined;
}

/** GitHub's time of an answer in the form of its own times, which have no fractions of a second. */
function answered(headers: Headers): { answeredAt?: string } {
  const date = dateOf(headers);
  return date === undefined ? {} : { answeredAt: secondOf(date) };
}

/** A time in the form GitHub gives them, so that two can be compared as text. */
export const secondOf = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The address of the next page in a `Link` header. */
function nextPage(link: string | null): string | undefined {
  for (const part of (link ?? '').split(',')) {
    const found = /^\s*<([^>]*)>\s*;\s*rel="next"\s*$/.exec(part);
    if (found !== null) return found[1];
  }
  return undefined;
}

/** What GitHub allows in a login. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/;

function accountOf(answer: unknown, what: string): Account {
  const { id, login, type } = (answer ?? {}) as { id?: unknown; login?: unknown; type?: unknown };
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || typeof login !== 'string') throw unreadable(what);
  return { id, login, bot: type === 'Bot' };
}

export function objectOf(answer: unknown, what: string): Record<string, unknown> {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) throw unreadable(what);
  return answer as Record<string, unknown>;
}

function positive(number: number): number {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${number} is not the number of an issue or a pull request`);
  return number;
}

/** GitHub says what is wrong in a message, and often more in a list. */
function messageOf(answer: unknown): string | undefined {
  const { message, errors } = (answer ?? {}) as { message?: unknown; errors?: unknown };
  if (typeof message !== 'string') return undefined;
  const more = Array.isArray(errors) ? errors.map(error => (typeof error === 'string' ? error : ((error as Record<string, unknown> | null)?.message ?? JSON.stringify(error)))) : [];
  return [message, ...more].join(': ');
}

function pullRequestOf(answer: unknown): PullRequest {
  const { number, html_url: url, draft } = (answer ?? {}) as { number?: unknown; html_url?: unknown; draft?: unknown };
  if (typeof number !== 'number' || typeof url !== 'string') throw unreadable('A call about a pull request');
  return { number, url, ...(typeof draft === 'boolean' && { draft }) };
}

/** An item as GitHub gives it, or undefined when it is not shown. */
function projectItemOf(node: unknown): ProjectItem | undefined {
  if (typeof node !== 'object' || node === null) return undefined;
  const { id, content, project, fieldValueByName: value } = node as Record<string, any>;
  if (typeof id !== 'string' || typeof project !== 'object' || project === null) return undefined;
  const { id: projectId, title, url, field } = project as Record<string, unknown>;
  if (typeof projectId !== 'string' || typeof title !== 'string' || typeof url !== 'string') return undefined;
  const kind = content?.__typename === 'Issue' ? 'issue' : content?.__typename === 'PullRequest' ? 'pull-request' : undefined;
  const repo = kind === undefined ? undefined : content.repository?.nameWithOwner;
  const number = kind === undefined ? undefined : content.number;
  return {
    id, project: { id: projectId, title, url },
    content: kind !== undefined && typeof repo === 'string' && typeof number === 'number' ? { repo, number, kind } : undefined,
    field: statusFieldOf(field),
    current: value?.__typename === 'ProjectV2ItemFieldSingleSelectValue' && typeof value.optionId === 'string' ? value.optionId : undefined,
  };
}

function statusFieldOf(field: unknown): StatusField | undefined {
  const { __typename: kind, id, options } = (field ?? {}) as Record<string, unknown>;
  if (kind !== 'ProjectV2SingleSelectField' || typeof id !== 'string' || !Array.isArray(options)) return undefined;
  const read = options.filter((option): option is { id: string; name: string } => typeof option?.id === 'string' && typeof option?.name === 'string');
  return { id, options: read.map(({ id: option, name }) => ({ id: option, name })) };
}

/** The errors of GraphQL, and the answers by status, that say no: the token may not see it, or GitHub shows it as not there. */
const isRefusal = (type: string | undefined): boolean => type === 'NOT_FOUND' || REFUSALS.includes(type ?? '');
const REFUSED = [401, 403, 404];

const EDIT_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/;

/** The edits of a text in a GraphQL answer, or undefined when a part of them is not there. */
function textEditsOf(item: unknown): TextEdits | undefined {
  const { createdAt, userContentEdits: connection } = (item ?? {}) as Record<string, any>;
  if (typeof createdAt !== 'string' || typeof connection?.totalCount !== 'number' || !Array.isArray(connection.nodes)) return undefined;
  const edits: TextEdit[] = [];
  for (const node of connection.nodes as unknown[]) {
    const { editedAt: at, editor } = (node ?? {}) as Record<string, any>;
    if (typeof at !== 'string' || !EDIT_TIME.test(at)) return undefined;
    const { databaseId: id, login, __typename: kind } = (editor ?? {}) as Record<string, unknown>;
    edits.push({ at, by: typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof login === 'string' ? { id, login, bot: kind === 'Bot' } : null });
  }
  const more = connection.totalCount > edits.length;
  // With the first edit GitHub lists the text as it was created too: the oldest entry, with the time of the creation.
  if (!more && edits.at(-1)?.at === createdAt) edits.pop();
  return { edits, more };
}

/** An error of a GraphQL answer as a refusal, with GitHub's message. */
function graphQLError(what: string, error: GraphQLError, right: string): GitHubError {
  const said = visible(shorten(error.message ?? error.type ?? '', 500));
  const kind = error.type === undefined ? '' : ` (${visible(error.type)})`;
  const hinted = isRefusal(error.type) ? ` The token may lack the right "${right}".` : '';
  const refused = new GraphQLRefused(`${what} failed: GitHub refused it${kind}${said === '' ? '' : `, "${said}"`}.${hinted}`, undefined, true, undefined, what);
  refused.type = error.type;
  return refused;
}

export const unreadable = (what: string): GitHubError => new GitHubError(`${what}: GitHub gave an answer that cannot be read`, undefined, true, undefined, what);

/** By this the factory knows a comment of its own again. The text comes back with other line breaks, and without white space at the end. */
export const commentFingerprint = (text: string): string => createHash('sha256').update(text.replace(/\r\n?/g, '\n').trimEnd()).digest('hex');
