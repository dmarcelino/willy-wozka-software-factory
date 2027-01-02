// A server on this machine in the place of github.com and api.github.com, for one repo. It imitates only the calls of the
// factory, and answers any other with an error that names it. `github-contract.ts` holds what it has in common with
// GitHub, and `bun run test:github` tries the same there.
//
// What it does not do: it shows no page. Whether GitHub loads an image, notifies somebody, runs a command or closes an issue
// for a text cannot be seen here. It knows no right but to read administration settings, unless a test answers a call itself with `intercept`.
//
// For the poller it keeps people, issues, their events, comments and reviews. A test acts as any person with `act`. Its
// clock is its own: it moves one second per action, so that times only grow and never tie. The order of the list of a
// repo's events, newest first, is what the factory expects of GitHub; `github-contract.ts` tries it there.
//
// It also keeps GitHub Apps, for `src/github/app.ts`: who signed a JWT and for how long, where an app is installed, and what a
// token of it may do. What it answers there is what GitHub documents; `describeGitHubApp` tries it with GitHub when there is
// an app for tests. The times of a JWT and of a token are this machine's, not those of the stand-in's clock.
import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, verify } from 'node:crypto';
import { join } from 'node:path';
import { Git, initRepo } from '../src/git.ts';
import type { AppKeys } from '../src/github/app-key.ts';
import { tempDir } from './helpers.ts';

export const TOKEN = 'github_pat_made_up_for_tests';

/** Made-up people. The holder of `TOKEN` is `ana`, the developer. */
export interface Person {
  id: number;
  login: string;
  type: 'User' | 'Bot';
  /** What GitHub says of their rights on the repo. */
  permission: 'admin' | 'write' | 'read' | 'none';
}

export interface Posted {
  number: number;
  id: number;
  body: string;
  /** Who wrote it. Comments posted through the API are by the holder of the token. */
  user: Person;
  created_at: string;
  updated_at: string;
}
export interface Pull {
  number: number;
  /** GitHub's id of the pull request as an issue. */
  id: number;
  title: string;
  body: string;
  head: string;
  base: string;
  /** The repo of a fork its branch is in, as `owner/name`. Its head is then only at `refs/pull/<n>/head` of this repo. */
  fork?: string | undefined;
  draft: boolean;
  state: 'open' | 'closed';
  merged: boolean;
  labels: string[];
  assignees: Person[];
  user: Person;
  created_at: string;
  updated_at: string;
}
export interface Issue {
  number: number;
  id: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  /** Why it was closed, or that it was opened again. Closed on GitHub's page without a choice: `completed`. */
  state_reason?: 'completed' | 'not_planned' | 'reopened' | undefined;
  labels: string[];
  assignees: Person[];
  user: Person;
  created_at: string;
  updated_at: string;
}
export interface IssueEvent {
  id: number;
  event: 'labeled' | 'unlabeled' | 'assigned' | 'unassigned' | 'closed' | 'reopened' | 'merged' | 'ready_for_review' | 'convert_to_draft' | 'renamed';
  actor: Person | null;
  number: number;
  label?: string;
  assignee?: Person;
  /** For `renamed`: the title before and after. */
  rename?: { from: string; to: string };
  created_at: string;
}
/** An edit of the text of an issue or a pull request. GitHub names no editor whose account is gone. */
export interface TextEdit {
  number: number;
  by: Person | null;
  at: string;
}
export interface Review {
  id: number;
  number: number;
  user: Person;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';
  commit_id: string;
  submitted_at?: string;
  /** Its text, empty for a review that is only its comments. */
  body: string;
}

/** A comment of a review, on a line of a file. A reply in its thread names the first comment of the thread. */
export interface ReviewComment {
  id: number;
  /** The pull request. */
  number: number;
  review: number;
  in_reply_to_id?: number;
  path: string;
  line: number;
  body: string;
  user: Person;
  created_at: string;
  updated_at: string;
}

/** What a test does on GitHub, as a person given by login. */
export interface Acts {
  issue(fields: { title?: string; body?: string; by?: string; number?: number }): Issue;
  label(number: number, label: string, by: string): void;
  unlabel(number: number, label: string, by: string): void;
  /** `actorOnly` leaves out `assigner`, as GitHub may. */
  assign(number: number, login: string, by: string | null, actorOnly?: boolean): void;
  comment(number: number, body: string, by: string): Posted;
  edit(commentId: number, body: string): void;
  /**
   * Changes the text, the title or both, as `by`: `bob` by default, who cannot start work, or null for somebody GitHub does
   * not name. `at` is GitHub's time of it, for a change in the past or in the second of something else.
   */
  editIssue(number: number, fields: { title?: string; body?: string }, by?: string | null, at?: string): void;
  /** A review with its text and its comments on lines. */
  review(number: number, by: string, state?: Review['state'], more?: { body?: string; comments?: { path: string; line: number; body: string }[] }): Promise<Review>;
  /** A reply in the thread of a review comment, as a person writes it on GitHub's page: in a review of its own. */
  replyTo(number: number, commentId: number, body: string, by: string): Promise<ReviewComment>;
  /** Marks a draft pull request ready for review. */
  ready(number: number, by: string): void;
  /** Converts a pull request to a draft. */
  draft(number: number, by: string): void;
  merge(number: number, by: string): void;
  close(number: number, by: string): void;
  reopen(number: number, by: string): void;
  /**
   * A pull request from a branch that is there, as the factory would open it, without the checks of `POST /pulls`. With
   * `fork`, from that repo's branch `head`, whose `commit` (already in this repo) GitHub keeps at `refs/pull/<n>/head`.
   */
  pull(fields: { head: string; base?: string; by?: string; title?: string; draft?: boolean; fork?: string; commit?: string; number?: number }): Pull;
  /** The fork's author pushes: the head of pull request `number` from a fork moves to `commit`, which is in this repo. */
  pushToFork(number: number, commit: string): void;
}

/** A Project of GitHub's current kind. Its field `Status`, when it has one, has its options in the order of the board. */
export interface Board {
  id: string;
  title: string;
  url: string;
  field?: { id: string; options: { id: string; name: string }[] } | undefined;
  items: BoardItem[];
  /** Shown as GitHub shows a Project the token may not see: its item is null, with an error of type FORBIDDEN. */
  hidden?: boolean;
}

/** An item of a Project that holds an issue, or a pull request of that number. `repo` is `owner/name`, the stand-in's own repo by default. */
export interface BoardItem {
  id: string;
  issue: number;
  repo?: string;
  /** The id of its current option. */
  option?: string | undefined;
  archived?: boolean;
  /** Listed for `issue`, but shown as holding this issue or pull request: an answer of GitHub's that the factory must not trust. */
  shownAs?: number;
}

/** A check run of a commit. Of GitHub Actions by default: its id is then that of its job, whose log `log` is. */
export interface StandInCheck {
  id: number;
  sha: string;
  name: string;
  status: string;
  conclusion: string | null;
  /** The slug of the app that made it: `github-actions` by default. */
  app: string;
  summary?: string | undefined;
  completed_at?: string | undefined;
  /** The workflow run whose job it is. Its check suite is then that of the run. */
  run?: number | undefined;
}

/** A commit status, as another service sets it. */
export interface StandInStatus {
  id: number;
  sha: string;
  context: string;
  state: 'pending' | 'success' | 'failure' | 'error';
  description?: string | undefined;
}

/** A workflow run of GitHub Actions for a commit. */
export interface StandInRun {
  id: number;
  sha: string;
  name: string;
  status: string;
  conclusion: string | null;
  /** The same for each run of a workflow: by its name by default. Undefined ones are left out of GitHub's answer. */
  workflow_id: number | undefined;
  event: string;
  /** The workflow's file. */
  path: string;
  check_suite_id: number | undefined;
  /** For a run that completed, when it ended. */
  updated_at: string | undefined;
}

/** The CI of commits: check runs, commit statuses, workflow runs and the logs of jobs, which another host keeps. */
export interface StandInCi {
  checks: StandInCheck[];
  statuses: StandInStatus[];
  runs: StandInRun[];
  /** The logs of jobs by their id, on the host that stores them. That host gets no token and records whether it got one. */
  logs: Map<number, string | Uint8Array>;
  /** Adds a check run, with the log of its job when `log` is given. Completed with `success` unless the fields say otherwise. */
  check(sha: string, fields: { name: string; status?: string; conclusion?: string | null; app?: string; summary?: string; log?: string | Uint8Array; run?: number }): StandInCheck;
  status(sha: string, fields: { context: string; state: StandInStatus['state']; description?: string }): StandInStatus;
  run(sha: string, fields?: Partial<Omit<StandInRun, 'id' | 'sha'>>): StandInRun;
  /** Refuses the reads that need this right, with 403 or 404, as GitHub does for a token without it. */
  refuse: { checks?: 403 | 404 | undefined; statuses?: 403 | 404 | undefined; actions?: 403 | 404 | undefined };
}

/** What an app may do, as GitHub names it: `{ issues: 'write' }`. */
export type AppRights = Record<string, 'read' | 'write' | 'admin'>;

/** A GitHub App, installed on repos of one owner. A test changes it directly. */
export interface StandInApp {
  id: number;
  slug: string;
  name: string;
  /** The login of the account that owns it. */
  owner: string;
  /** Its account, `<slug>[bot]`, which is one of `people`. */
  account: Person;
  /** The private key as GitHub gives it: a PEM file with PKCS#1. */
  pem: string;
  /** The keys with which GitHub checks what it signed. */
  keys: KeyObject[];
  permissions: AppRights;
  /** The repos it is installed on, as `owner/name`. */
  repos: string[];
  /** When an owner suspended it. */
  suspendedAt: string | undefined;
  /** The tokens it got, with what each may do and where. */
  tokens: { token: string; repos: string[]; permissions: AppRights; expiresAt: number }[];
}

/** A comment that a token of an app posted in another repo than the stand-in's, which it keeps no issues of. */
export interface PostedElsewhere {
  repo: string;
  number: number;
  body: string;
  user: Person;
}

let appKey: { pem: string; key: KeyObject } | undefined;
/** A key for the apps of tests. Making one takes a while, so the tests of a file share it. */
export function madeUpKey(fresh = false): { pem: string; key: KeyObject } {
  if (appKey !== undefined && !fresh) return appKey;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const made = { pem: privateKey.export({ type: 'pkcs1', format: 'pem' }) as string, key: publicKey };
  if (!fresh) appKey = made;
  return made;
}

/** The keys of the stand-in's apps, in the place of the keychain. Of the app as it is when the key is read. */
export const appKeysOf = (gitHub: Pick<StandInGitHub, 'apps'>): AppKeys => async id => {
  const app = gitHub.apps.find(app => app.id === id);
  return app === undefined ? undefined : createPrivateKey(app.pem).export({ type: 'pkcs1', format: 'der' }).toString('base64');
};

export interface StandInGitHub {
  /** The folder with the repo that git gets. Bare, with `main` as the default branch. */
  dir: string;
  git: Git;
  url: string;
  lfsUrl: string;
  /** In the place of https://api.github.com. */
  address: string;
  pulls: Pull[];
  issues: Issue[];
  comments: Posted[];
  events: IssueEvent[];
  /** The edits of texts, oldest first, without the entry GitHub adds for the text as it was created. */
  edits: TextEdit[];
  reviews: Review[];
  reviewComments: ReviewComment[];
  /** Deletes the branch of a pull request when it is merged, as a repo with "Automatically delete head branches" does. */
  deleteMerged: boolean;
  /** Whether everybody can read the repo, also without a token. */
  isPublic: boolean;
  /** Branches that GitHub refuses to delete, as for a rule that protects them. */
  protectedBranches: Set<string>;
  /** By login. `ana` holds `TOKEN`, `bob` is a colleague with write access, `eve` someone with read access, `ci-bot[bot]` a bot. */
  people: Map<string, Person>;
  /** Adds a person, or changes one. */
  person(login: string, fields?: Partial<Omit<Person, 'login'>>): Person;
  act: Acts;
  /** The time of the stand-in's clock, which an action moves on by a second. */
  now(): string;
  /** Sets the clock, for a test of a window around this machine's time. Times then still only grow if it is later. */
  clockTo(at: number): void;
  /** Sent as `x-poll-interval` with the lists, when set. */
  pollInterval: number | undefined;
  /** Lists the repo's events oldest first, as GitHub does not promise it will not. */
  oldestFirst: boolean;
  /** The LFS files that were uploaded, by their SHA-256. */
  files: Map<string, Uint8Array<ArrayBuffer>>;
  /** Projects. A test adds them with `board`, or changes them directly. */
  boards: Board[];
  /** Adds a Project with a field `Status` that has these options, in this order, or without the field when there are none. */
  board(title: string, options?: string[]): Board;
  /** Adds an issue or a pull request to a Project, with the option of this name, and returns the item. */
  addToBoard(board: Board, issue: number, option?: string, repo?: string): BoardItem;
  /** Answers the list of an issue's Projects with one refusal for the whole list, as GitHub may for a token without the right. */
  refuseProjects: boolean;
  /** Refuses the question who edited a text, as GitHub may for a token without the right. */
  refuseEdits: boolean;
  /** The repo's id, as GitHub names it in the addresses of next pages: `/repositories/<id>/…`. */
  readonly repoId: number;
  /** Where the next pages of a list are named instead, such as `http://…/api/repos/acme/other`, until it is undefined again. */
  pageAt: string | undefined;
  /** The environments of the repo, by name in lower case, with the logins of the people that have to approve a job there. */
  environments: Map<string, string[]>;
  /** Every request, like `POST /api/repos/acme/webshop/pulls`. */
  requests: string[];
  /** What was asked by GraphQL, such as `query TextEdits` or `mutation MoveItem`. Each is a `POST` in `requests`, also one that only reads. */
  asked: string[];
  /** The status of each answer of the API, like `304 GET /api/repos/acme/webshop/issues/events`. */
  answered: string[];
  /** Answers this request in another way, until it is undefined again. Undefined as its result leaves the request alone. */
  intercept: ((request: Request, body: string) => Response | undefined | Promise<Response | undefined>) | undefined;
  /** CI of commits: the calls of `src/github/ci.ts`. */
  ci: StandInCi;
  apps: StandInApp[];
  /** Adds an app of the repo's owner, installed on the repo with the rights the factory needs unless the fields say otherwise. */
  app(fields?: Partial<Pick<StandInApp, 'id' | 'slug' | 'owner' | 'pem' | 'permissions' | 'repos'>>): StandInApp;
  /** The end of the tokens that apps get, for a token much longer than most. */
  appTokenTail: string;
  /** What tokens of apps posted in other repos. */
  elsewhere: PostedElsewhere[];
  stop(): Promise<void>;
}

/** Each stand-in a repo of its own id. */
let repoIds = 4_200;

/** `apps` is the list of another stand-in, for a test in which an app is installed on the repos of several. */
export async function standInGitHub({ repo = 'github.com/acme/webshop', isPublic = false, isAdmin = false, apps = [] as StandInApp[] } = {}): Promise<StandInGitHub> {
  const name = repo.slice('github.com/'.length);
  const root = tempDir();
  const dir = join(root, 'repo.git');
  await initRepo(dir, { bare: true });
  const git = new Git(dir);
  await git.text(['config', 'http.receivepack', 'true']);
  const commitOf = async (ref: string) => (await git.run(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { accept: [0, 1] })).stdout.trim();

  const [pulls, comments, files, requests, asked, answered]: [Pull[], Posted[], StandInGitHub['files'], string[], string[], string[]] = [[], [], new Map(), [], [], []];
  const [issues, events, reviews, reviewComments]: [Issue[], IssueEvent[], Review[], ReviewComment[]] = [[], [], [], []];
  const edits: TextEdit[] = [];
  let deleteMerged = false;
  const protectedBranches = new Set<string>();
  const environments = new Map<string, string[]>();
  const boards: Board[] = [];
  let boardId = 0;
  const board = (title: string, options: string[] = []): Board => {
    const id = ++boardId;
    const made: Board = {
      id: `PVT_${id}`, title, url: `https://github.example/orgs/acme/projects/${id}`, items: [],
      field: options.length === 0 ? undefined : { id: `PVTSSF_${id}`, options: options.map((option, index) => ({ id: `opt_${id}_${index}`, name: option })) },
    };
    boards.push(made);
    return made;
  };
  let itemId = 0;
  const addToBoard = (on: Board, issue: number, option?: string, repo?: string): BoardItem => {
    const chosen = option === undefined ? undefined : on.field?.options.find(other => other.name === option)?.id;
    if (option !== undefined && chosen === undefined) throw new Error(`${on.title} has no option ${option}`);
    const item: BoardItem = { id: `PVTI_${++itemId}`, issue, option: chosen, ...(repo !== undefined && { repo }) };
    on.items.push(item);
    return item;
  };
  let [number, id, issueId, eventId, reviewId, personId, reviewCommentId] = [100, 5000, 70_000, 9000, 3000, 500, 8000];
  let clock = Date.parse('2026-01-05T08:00:00Z');
  const tick = () => new Date((clock += 1000)).toISOString().replace('.000Z', 'Z');
  const people = new Map<string, Person>();
  const person = (login: string, fields: Partial<Omit<Person, 'login'>> = {}): Person => {
    const known = people.get(login.toLowerCase());
    const made = { id: known?.id ?? ++personId, login, type: 'User' as const, permission: 'write' as const, ...known, ...fields };
    people.set(login.toLowerCase(), made);
    return made;
  };
  const developer = person('ana', { permission: 'admin' });
  person('bob');
  person('eve', { permission: 'read' });
  person('ci-bot[bot]', { type: 'Bot', permission: 'none' });
  person('dependabot[bot]', { type: 'Bot', permission: 'none' });
  const who = (login: string) => people.get(login.toLowerCase()) ?? person(login);
  const userOf = ({ id, login, type }: Person) => ({ id, login, type });
  const thread = (n: number): Issue | Pull => {
    const found = issues.find(issue => issue.number === n) ?? pulls.find(pull => pull.number === n);
    if (found === undefined) throw new Error(`The stand-in for GitHub has no issue or pull request ${n}`);
    return found;
  };
  const happen = (n: number, event: IssueEvent['event'], actor: Person | null, more: Partial<IssueEvent> = {}) => {
    const at = tick();
    events.push({ id: ++eventId, event, actor, number: n, created_at: at, ...more });
    thread(n).updated_at = at;
  };
  // A merged one keeps the commit that was merged, also when its branch goes on or is gone.
  const headOf = async (pull: Pull) => (pull.merged ? await commitOf(`refs/pull/${pull.number}/head`) : '') || (await commitOf(pull.fork === undefined ? `refs/heads/${pull.head}` : `refs/pull/${pull.number}/head`));
  const setRef = (ref: string, commit: string) => {
    const done = Bun.spawnSync(['/usr/bin/git', '--git-dir', dir, 'update-ref', ref, commit], { env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    if (done.exitCode !== 0) throw new Error(`The stand-in for GitHub could not set ${ref}: ${done.stderr.toString()}`);
  };
  const shownIssue = (item: Issue | Pull) => ({
    id: item.id, number: item.number, title: item.title, body: item.body, state: item.state, user: userOf(item.user),
    labels: item.labels.map(name => ({ name })), assignees: item.assignees.map(userOf), created_at: item.created_at, updated_at: item.updated_at,
    ...(!('head' in item) && { state_reason: item.state_reason ?? null }),
    ...('head' in item && { pull_request: { merged_at: item.merged ? item.updated_at : null } }),
  });
  // As on GitHub, an event in the list of one issue does not name its issue; one in the repo's list does.
  const shownEvent = (event: IssueEvent, ofRepo = true) => ({
    id: event.id, event: event.event, actor: event.actor && userOf(event.actor), created_at: event.created_at, ...(ofRepo && { issue: shownIssue(thread(event.number)) }),
    ...(event.label !== undefined && { label: { name: event.label, color: 'ededed' } }),
    ...(event.rename !== undefined && { rename: event.rename }),
    ...(event.assignee !== undefined && { assignee: userOf(event.assignee), ...(event.actor !== null && !(event as { actorOnly?: boolean }).actorOnly && { assigner: userOf(event.actor) }) }),
  });
  const shownComment = (comment: Posted) => ({
    id: comment.id, body: comment.body, user: userOf(comment.user), created_at: comment.created_at, updated_at: comment.updated_at,
    issue_url: `https://api.github.com/repos/${name}/issues/${comment.number}`, author_association: comment.user.permission === 'none' ? 'NONE' : 'MEMBER',
  });
  let pollInterval: number | undefined;
  let oldestFirst = false;
  const repoId = ++repoIds;
  let pageAt: string | undefined;
  /** A list with pages, a tag, and "not modified" when the tag is the same. */
  const listed = (request: Request, path: string, query: URLSearchParams, items: unknown[]): Response => {
    const size = Math.min(Number(query.get('per_page') ?? 30) || 30, 100);
    const page = Number(query.get('page') ?? 1) || 1;
    const body = JSON.stringify(items.slice((page - 1) * size, page * size));
    const etag = `W/"${new Bun.CryptoHasher('sha1').update(`${path}?${query}`).update(body).digest('hex')}"`;
    const headers: Record<string, string> = { etag, date: new Date(clock).toUTCString() };
    if (pollInterval !== undefined) headers['x-poll-interval'] = String(pollInterval);
    if (page * size < items.length) {
      const next = new URLSearchParams(query);
      next.set('page', String(page + 1));
      // As GitHub does: the next page is named by the repo's id, not by its owner and name.
      const at = pageAt ?? `${new URL(request.url).origin}/api/repositories/${repoId}`;
      headers.link = `<${at}${path.slice(`/repos/${name}`.length)}?${next}>; rel="next"`;
    }
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    return new Response(body, { headers: { ...headers, 'content-type': 'application/json' } });
  };
  const act: Acts = {
    issue({ title = 'An issue', body = 'Something to do.', by = 'ana', number: wanted }) {
      const at = tick();
      const issue: Issue = { number: wanted ?? ++number, id: ++issueId, title, body, state: 'open', labels: [], assignees: [], user: who(by), created_at: at, updated_at: at };
      issues.push(issue);
      return issue;
    },
    label(n, label, by) {
      const item = thread(n);
      if (!item.labels.includes(label)) item.labels.push(label);
      happen(n, 'labeled', who(by), { label });
    },
    unlabel(n, label, by) {
      const item = thread(n);
      item.labels = item.labels.filter(other => other !== label);
      happen(n, 'unlabeled', who(by), { label });
    },
    assign(n, login, by, actorOnly) {
      const item = thread(n);
      const assignee = who(login);
      if (!item.assignees.some(other => other.id === assignee.id)) item.assignees.push(assignee);
      happen(n, 'assigned', by === null ? null : who(by), { assignee, ...(actorOnly && { actorOnly }) } as Partial<IssueEvent>);
    },
    comment(n, body, by) {
      const at = tick();
      const posted = { number: n, id: ++id, body, user: who(by), created_at: at, updated_at: at };
      comments.push(posted);
      if (issues.some(issue => issue.number === n) || pulls.some(pull => pull.number === n)) thread(n).updated_at = at;
      return posted;
    },
    edit(commentId, body) {
      const comment = comments.find(comment => comment.id === commentId)!;
      comment.body = body;
      comment.updated_at = tick();
    },
    editIssue(n, fields, by = 'bob', at = tick()) {
      const item = thread(n);
      const { title, body } = fields;
      const editor = by === null ? null : who(by);
      if (body !== undefined && body !== item.body) edits.push({ number: n, by: editor, at });
      if (title !== undefined && title !== item.title) events.push({ id: ++eventId, event: 'renamed', actor: editor, number: n, rename: { from: item.title, to: title }, created_at: at });
      Object.assign(item, fields, { updated_at: at > item.updated_at ? at : item.updated_at });
    },
    async review(n, by, state = 'COMMENTED', { body = '', comments: lines = [] } = {}) {
      const pull = pulls.find(pull => pull.number === n)!;
      const made: Review = { id: ++reviewId, number: n, user: who(by), state, commit_id: await headOf(pull), body, ...(state !== 'PENDING' && { submitted_at: tick() }) };
      reviews.push(made);
      for (const line of lines) {
        const at = tick();
        reviewComments.push({ id: ++reviewCommentId, number: n, review: made.id, ...line, user: who(by), created_at: at, updated_at: at });
      }
      return made;
    },
    async replyTo(n, commentId, body, by) {
      return await replyIn(n, commentId, body, who(by));
    },
    ready(n, by) {
      pulls.find(pull => pull.number === n)!.draft = false;
      happen(n, 'ready_for_review', who(by));
    },
    draft(n, by) {
      pulls.find(pull => pull.number === n)!.draft = true;
      happen(n, 'convert_to_draft', who(by));
    },
    merge(n, by) {
      const pull = pulls.find(pull => pull.number === n)!;
      Object.assign(pull, { state: 'closed', merged: true });
      const head = Bun.spawnSync(['/usr/bin/git', '--git-dir', dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${pull.head}`], { env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).stdout.toString().trim();
      if (pull.fork === undefined && head !== '') setRef(`refs/pull/${n}/head`, head);
      happen(n, 'merged', who(by));
      happen(n, 'closed', who(by));
      if (deleteMerged) Bun.spawnSync(['/usr/bin/git', '--git-dir', dir, 'update-ref', '-d', `refs/heads/${pull.head}`], { env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
    },
    close(n, by) {
      const item = thread(n);
      item.state = 'closed';
      if (!('head' in item)) item.state_reason = 'completed';
      happen(n, 'closed', who(by));
    },
    reopen(n, by) {
      const item = thread(n);
      item.state = 'open';
      if (!('head' in item)) item.state_reason = 'reopened';
      happen(n, 'reopened', who(by));
    },
    pull({ head, base = 'main', by = 'ana', title = 'A pull request', draft = false, fork, commit, number: wanted }) {
      if (fork !== undefined && commit === undefined) throw new Error('A pull request from a fork needs the commit of its head');
      const at = tick();
      const pull: Pull = {
        number: wanted ?? ++number, id: ++issueId, title, body: '', head, base, ...(fork !== undefined && { fork }), draft, state: 'open', merged: false, labels: [], assignees: [], user: who(by), created_at: at, updated_at: at,
      };
      if (fork !== undefined) setRef(`refs/pull/${pull.number}/head`, commit!);
      pulls.push(pull);
      return pull;
    },
    pushToFork(n, commit) {
      const pull = pulls.find(other => other.number === n && other.fork !== undefined);
      if (pull === undefined) throw new Error(`The stand-in for GitHub has no pull request ${n} from a fork`);
      setRef(`refs/pull/${n}/head`, commit);
      pull.updated_at = tick();
    },
  };
  const refusal = (status: number, message: string, more = {}) => Response.json({ message, ...more }, { status });
  /**
   * A reply in the thread of a review comment. As GitHub is expected to do it (design decision 6 of the change
   * review-loop-and-close, to be looked at with the real GitHub): a new review by the one who replies, holding the reply,
   * which names the first comment of the thread.
   */
  const replyIn = async (n: number, to: number, body: string, by: Person): Promise<ReviewComment> => {
    const pull = pulls.find(pull => pull.number === n)!;
    const target = reviewComments.find(comment => comment.id === to && comment.number === n)!;
    const review: Review = { id: ++reviewId, number: n, user: by, state: 'COMMENTED', commit_id: await headOf(pull), body: '', submitted_at: tick() };
    reviews.push(review);
    const at = tick();
    const reply: ReviewComment = {
      id: ++reviewCommentId, number: n, review: review.id, in_reply_to_id: target.in_reply_to_id ?? target.id, path: target.path, line: target.line, body, user: by, created_at: at, updated_at: at,
    };
    reviewComments.push(reply);
    return reply;
  };
  const shownReviewComment = (comment: ReviewComment) => ({
    id: comment.id, pull_request_review_id: comment.review, ...(comment.in_reply_to_id !== undefined && { in_reply_to_id: comment.in_reply_to_id }), path: comment.path, line: comment.line,
    body: comment.body, user: userOf(comment.user), created_at: comment.created_at, updated_at: comment.updated_at,
    pull_request_url: `https://api.github.com/repos/${name}/pulls/${comment.number}`, author_association: comment.user.permission === 'none' ? 'NONE' : 'MEMBER',
  });
  const elsewhere: PostedElsewhere[] = [];
  const app: StandInGitHub['app'] = ({ id: wanted = 123_456 + apps.length, slug = `${name.split('/')[0]}-wozka${apps.length === 0 ? '' : `-${apps.length + 1}`}`, owner = name.split('/')[0]!, pem = madeUpKey().pem, permissions, repos = [name] } = {}) => {
    const installed: StandInApp = {
      id: wanted, slug, name: slug, owner, account: person(`${slug}[bot]`, { type: 'Bot', permission: 'none' }), pem, keys: [createPublicKey(pem)],
      permissions: permissions ?? { issues: 'write', pull_requests: 'write', metadata: 'read' }, repos, suspendedAt: undefined, tokens: [],
    };
    apps.push(installed);
    return installed;
  };
  const bearerOf = (request: Request) => /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  /** The app that signed the JWT, or what GitHub says of one it does not take. */
  const signedBy = (jwt: string): StandInApp | Response => {
    const [head = '', claims = '', signature = ''] = jwt.split('.');
    const read = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>;
    let given: Record<string, unknown>;
    try {
      if (read(head).alg !== 'RS256') return refusal(401, 'A JSON web token could not be decoded');
      given = read(claims);
    } catch {
      return refusal(401, 'A JSON web token could not be decoded');
    }
    const now = Date.now() / 1000;
    if (typeof given.iat !== 'number' || given.iat > now) return refusal(401, "'Issued at' claim ('iat') must be an Integer representing the time that the assertion was issued");
    if (typeof given.exp !== 'number' || given.exp <= now) return refusal(401, "'Expiration time' claim ('exp') must be a numeric value representing the future time at which the assertion expires");
    if (given.exp > now + 600) return refusal(401, "'Expiration time' claim ('exp') is too far in the future");
    const found = apps.find(one => String(one.id) === String(given.iss));
    if (found === undefined) return refusal(404, 'Integration not found');
    if (!found.keys.some(key => verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), key, Buffer.from(signature, 'base64url')))) return refusal(401, 'A JSON web token could not be decoded');
    return found;
  };
  const shownInstallation = (one: StandInApp) => ({
    id: 40_000 + one.id, app_id: one.id, app_slug: one.slug, account: { login: one.owner }, permissions: one.permissions, repository_selection: 'selected',
    suspended_at: one.suspendedAt ?? null, suspended_by: one.suspendedAt === undefined ? null : userOf(developer),
  });
  /** The calls that an app makes with a JWT, or undefined for another call. */
  function asApp(request: Request, path: string, body: Record<string, any>): Response | undefined {
    const call = `${request.method} ${path}`;
    const asked = /^GET \/repos\/([^/]+\/[^/]+)\/installation$/.exec(call);
    const token = /^POST \/app\/installations\/(\d+)\/access_tokens$/.exec(call);
    if (call !== 'GET /app' && asked === null && token === null) return undefined;
    const by = signedBy(bearerOf(request) ?? '');
    if (by instanceof Response) return by;
    if (call === 'GET /app') return Response.json({ id: by.id, slug: by.slug, name: by.name, owner: { login: by.owner }, permissions: by.permissions });
    if (asked !== null) return by.repos.some(repo => repo.toLowerCase() === asked[1]!.toLowerCase()) ? Response.json(shownInstallation(by)) : refusal(404, 'Not Found');
    if (Number(token![1]) !== shownInstallation(by).id) return refusal(404, 'Not Found');
    if (by.suspendedAt !== undefined) return refusal(403, 'This installation has been suspended');
    const named = (body.repositories as string[] | undefined)?.map(one => `${by.owner}/${one}`);
    if (named?.some(one => !by.repos.some(repo => repo.toLowerCase() === one.toLowerCase()))) return refusal(422, 'There is at least one repository that does not exist or is not accessible to the parent installation.');
    const wanted = body.permissions as AppRights | undefined;
    const rank = { read: 1, write: 2, admin: 3 };
    if (wanted !== undefined && Object.entries(wanted).some(([right, level]) => rank[by.permissions[right] ?? 'read'] < rank[level] || by.permissions[right] === undefined)) return refusal(422, 'The permissions requested are not granted to this installation.');
    const issued = {
      token: `ghs_made_up_${by.id}_${by.tokens.length + 1}${made.appTokenTail}`, repos: named ?? [...by.repos], permissions: wanted === undefined ? { ...by.permissions } : { ...wanted, metadata: 'read' as const }, expiresAt: Date.now() + 3_600_000,
    };
    by.tokens.push(issued);
    return Response.json({
      token: issued.token, expires_at: new Date(issued.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z'), permissions: issued.permissions, repository_selection: named === undefined ? 'all' : 'selected',
      ...(named !== undefined && { repositories: named.map(full => ({ name: full.split('/')[1], full_name: full })) }),
    }, { status: 201 });
  }
  /** Who sends a call: the developer, or an app with a token. Undefined for nobody that GitHub knows. */
  const senderOf = (request: Request): { person: Person; token?: StandInApp['tokens'][number] } | undefined => {
    if (signedIn(request)) return { person: developer };
    const bearer = bearerOf(request);
    for (const one of apps) {
      const token = one.tokens.find(other => other.token === bearer && other.expiresAt > Date.now());
      if (token !== undefined && one.suspendedAt === undefined) return { person: one.account, token };
    }
    return undefined;
  };
  /** The rights of which one is enough for a call that writes, by what GitHub documents. */
  const rightsFor = (call: string): string[] =>
    /^POST \/issues\/\d+\/comments$/.test(call) || /^POST \/issues\/\d+\/labels$/.test(call) ? ['issues', 'pull_requests']
      : /^(?:POST|PATCH) \/pulls/.test(call) ? ['pull_requests'] : /^PATCH \/issues/.test(call) ? ['issues'] : ['contents'];
  const signedIn = (request: Request) => [`Bearer ${TOKEN}`, `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString('base64')}`].includes(request.headers.get('authorization') ?? '');
  // As on GitHub, a pull request has an id of its own, another than its issue's, and the labels, assignees and author of its issue.
  const shown = (pull: Pull, sha = '') => ({
    id: 800_000 + pull.id, number: pull.number, html_url: `https://github.com/${name}/pull/${pull.number}`, state: pull.state, draft: pull.draft, title: pull.title, body: pull.body,
    merged: pull.merged, head: { ref: pull.head, sha, repo: { full_name: pull.fork ?? name } }, base: { ref: pull.base },
    user: userOf(pull.user), labels: pull.labels.map(name => ({ name })), assignees: pull.assignees.map(userOf), created_at: pull.created_at, updated_at: pull.updated_at,
  });

  /** The calls that only read, or undefined for another. */
  async function read(request: Request, path: string, call: string, query: URLSearchParams): Promise<Response | undefined> {
    if (request.method !== 'GET') return undefined;
    const sub = call.slice('GET '.length);
    if (sub === '/issues/events') return listed(request, path, query, [...events].sort((a, b) => (oldestFirst ? a.id - b.id : b.id - a.id)).map(event => shownEvent(event)));
    if (sub === '/issues/comments') {
      // GitHub gives those "last updated after the given time".
      const since = query.get('since');
      const after = since === null ? [] : comments.filter(comment => comment.updated_at > since);
      const order = query.get('sort') === 'updated' ? (a: Posted, b: Posted) => a.updated_at.localeCompare(b.updated_at) || a.id - b.id : (a: Posted, b: Posted) => a.id - b.id;
      return listed(request, path, query, (since === null ? [...comments] : after).sort(order).map(shownComment));
    }
    const issue = /^\/issues\/(\d+)(\/events|\/comments)?$/.exec(sub);
    if (issue !== null) {
      const n = Number(issue[1]);
      if (!issues.some(item => item.number === n) && !pulls.some(item => item.number === n)) return refusal(404, 'Not Found');
      if (issue[2] === '/events') return listed(request, path, query, events.filter(event => event.number === n).map(event => shownEvent(event, false)));
      if (issue[2] === '/comments') return listed(request, path, query, comments.filter(comment => comment.number === n).map(shownComment));
      return Response.json(shownIssue(thread(n)));
    }
    const pull = /^\/pulls\/(\d+)(\/reviews|\/comments)?$/.exec(sub);
    if (pull !== null) {
      const found = pulls.find(item => item.number === Number(pull[1]));
      if (found === undefined) return refusal(404, 'Not Found');
      if (pull[2] === undefined) return Response.json(shown(found, await headOf(found)));
      if (pull[2] === '/comments') return listed(request, path, query, reviewComments.filter(comment => comment.number === found.number).map(shownReviewComment));
      const shownReview = ({ id, user, state, commit_id, submitted_at, body }: Review) => ({ id, user: userOf(user), state, commit_id, body, ...(submitted_at !== undefined && { submitted_at }) });
      return listed(request, path, query, reviews.filter(review => review.number === found.number).map(shownReview));
    }
    // The files of the repo as git has them: for the check of what CI gives to code that nobody read.
    const contents = /^\/contents(?:\/(.+))?$/.exec(sub);
    if (contents !== null) {
      const inside = (contents[1] ?? '').split('/').map(decodeURIComponent).join('/');
      const ref = query.get('ref') ?? 'HEAD';
      if ((await commitOf(ref)) === '') return refusal(404, (await git.text(['for-each-ref'])) === '' ? 'This repository is empty.' : `No commit found for the ref ${ref}`);
      const kind = (await git.run(['cat-file', '-t', `${ref}:${inside}`], { accept: [0, 128] })).stdout.trim();
      if (kind === '') return refusal(404, 'Not Found');
      if (kind !== 'tree') return Response.json({ type: 'file', name: inside.split('/').at(-1), path: inside });
      const entries = (await git.text(['ls-tree', '-l', '-z', `${ref}:${inside}`])).split('\0').filter(line => line !== '').map(line => {
        const [, mode, , sha, size, name] = /^(\d+) (\S+) (\S+) +(\S+)\t(.*)$/s.exec(line)!;
        return { name, path: inside === '' ? name : `${inside}/${name}`, sha, size: Number(size) || 0, type: mode === '040000' ? 'dir' : mode === '120000' ? 'symlink' : 'file' };
      });
      // GitHub names up to 1,000 entries, on one page.
      const etag = `W/"${new Bun.CryptoHasher('sha1').update(`${path}?${ref}`).update(JSON.stringify(entries)).digest('hex')}"`;
      if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { etag } });
      return Response.json(entries.slice(0, 1000), { headers: { etag } });
    }
    const blob = /^\/git\/blobs\/([0-9a-f]+)$/.exec(sub);
    if (blob !== null) {
      const chunks: Buffer[] = [];
      try {
        await git.feed(['cat-file', 'blob', blob[1]!], '', chunk => void chunks.push(Buffer.from(chunk)));
      } catch {
        return refusal(404, 'Not Found');
      }
      const content = Buffer.concat(chunks);
      return Response.json({ sha: blob[1], size: content.length, encoding: 'base64', content: content.toString('base64').replace(/.{60}/g, '$&\n') });
    }
    const environment = /^\/environments\/([^/]+)$/.exec(sub);
    if (environment !== null) {
      const name = decodeURIComponent(environment[1]!);
      const reviewers = environments.get(name.toLowerCase());
      if (ci.refuse.actions !== undefined) return refusal(ci.refuse.actions, 'Resource not accessible by personal access token');
      if (reviewers === undefined) return refusal(404, 'Not Found');
      const rules = reviewers.length === 0 ? [] : [{ id: 1, type: 'required_reviewers', reviewers: reviewers.map(login => ({ type: 'User', reviewer: userOf(who(login)) })) }];
      return Response.json({ id: 1, name, protection_rules: [{ id: 2, type: 'branch_policy' }, ...rules] });
    }
    const rights = /^\/collaborators\/([^/]+)\/permission$/.exec(sub);
    if (rights !== null) {
      const found = people.get(decodeURIComponent(rights[1]!).toLowerCase());
      if (found === undefined) return refusal(404, 'Not Found');
      return Response.json({ permission: found.permission, role_name: found.permission, user: userOf(found) });
    }
    return undefined;
  }

  // CI of commits, for `src/github/ci.ts`. Its ids are those of check runs, which a job of GitHub Actions shares.
  let ciId = 60_000;
  const workflowIds = new Map<string, number>();
  const ci: StandInCi = {
    checks: [], statuses: [], runs: [], logs: new Map(), refuse: {},
    check(sha, { name, status = 'completed', conclusion, app = 'github-actions', summary, log, run }) {
      const done = status === 'completed';
      const made: StandInCheck = { id: ++ciId, sha, name, status, conclusion: conclusion === undefined ? (done ? 'success' : null) : conclusion, app, summary, ...(done && { completed_at: tick() }), run };
      ci.checks.push(made);
      if (log !== undefined) ci.logs.set(made.id, log);
      return made;
    },
    status(sha, { context, state, description }) {
      const made: StandInStatus = { id: ++ciId, sha, context, state, description };
      ci.statuses.push(made);
      tick();
      return made;
    },
    run(sha, { name = 'CI', status = 'completed', conclusion, ...fields } = {}) {
      if (!workflowIds.has(name)) workflowIds.set(name, 70_000 + workflowIds.size);
      const made: StandInRun = {
        id: ++ciId, sha, name, status, conclusion: conclusion === undefined ? (status === 'completed' ? 'success' : null) : conclusion,
        workflow_id: workflowIds.get(name), event: 'pull_request', path: `.github/workflows/${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.yml`,
        check_suite_id: 80_000 + ciId, updated_at: new Date(clock).toISOString().replace('.000Z', 'Z'), ...fields,
      };
      ci.runs.push(made);
      return made;
    },
  };
  /** A list that GitHub gives inside an object, with pages as `listed` has them. */
  const listedIn = (request: Request, path: string, query: URLSearchParams, key: string, items: unknown[], more: Record<string, unknown> = {}): Response => {
    const size = Math.min(Number(query.get('per_page') ?? 30) || 30, 100);
    const page = Number(query.get('page') ?? 1) || 1;
    const headers: Record<string, string> = {};
    if (page * size < items.length) {
      const next = new URLSearchParams(query);
      next.set('page', String(page + 1));
      headers.link = `<${pageAt ?? `${new URL(request.url).origin}/api/repositories/${repoId}`}${path.slice(`/repos/${name}`.length)}?${next}>; rel="next"`;
    }
    return Response.json({ total_count: items.length, ...more, [key]: items.slice((page - 1) * size, page * size) }, { headers });
  };
  const notAllowed = (status: 403 | 404) => (status === 403 ? refusal(403, 'Resource not accessible by personal access token') : refusal(404, 'Not Found'));
  const suiteOf = (check: StandInCheck) => ci.runs.find(({ id: run }) => run === check.run)?.check_suite_id;
  /** The latest of each check by its name, app and suite, unless all are asked for. */
  const latestChecks = (checks: StandInCheck[], query: URLSearchParams) =>
    query.get('filter') === 'all' ? checks : checks.filter(check => !checks.some(other => other.name === check.name && other.app === check.app && suiteOf(other) === suiteOf(check) && other.id > check.id));
  const shownCheck = (check: StandInCheck) => ({
    id: check.id, name: check.name, head_sha: check.sha, status: check.status, conclusion: check.conclusion, app: { slug: check.app },
    check_suite: suiteOf(check) === undefined ? null : { id: suiteOf(check) },
    output: { title: null, summary: check.summary ?? null }, completed_at: check.completed_at ?? null,
    details_url: check.app === 'github-actions' && check.run !== undefined ? `https://github.com/${name}/actions/runs/${check.run}/job/${check.id}` : null,
  });
  async function ciRead(request: Request, path: string, call: string, query: URLSearchParams): Promise<Response | undefined> {
    const checks = /^GET \/commits\/([0-9a-f]{40})\/check-runs$/.exec(call);
    if (checks !== null) {
      if (ci.refuse.checks !== undefined) return notAllowed(ci.refuse.checks);
      return listedIn(request, path, query, 'check_runs', latestChecks(ci.checks.filter(check => check.sha === checks[1]), query).map(shownCheck));
    }
    const status = /^GET \/commits\/([0-9a-f]{40})\/status$/.exec(call);
    if (status !== null) {
      if (ci.refuse.statuses !== undefined) return notAllowed(ci.refuse.statuses);
      const own = ci.statuses.filter(one => one.sha === status[1]).reverse();
      const latest = own.filter((one, index) => own.findIndex(other => other.context === one.context) === index);
      const state = latest.some(one => one.state === 'failure' || one.state === 'error') ? 'failure' : latest.some(one => one.state === 'pending') || latest.length === 0 ? 'pending' : 'success';
      return listedIn(request, path, query, 'statuses', latest.map(({ id, context, state: was, description }) => ({ id, context, state: was, description: description ?? null })), { state, sha: status[1] });
    }
    if (call === 'GET /actions/runs') {
      if (ci.refuse.actions !== undefined) return notAllowed(ci.refuse.actions);
      const runs = ci.runs.filter(run => run.sha === query.get('head_sha'));
      return listedIn(request, path, query, 'workflow_runs', runs.map(({ sha, ...run }) => ({ ...run, head_sha: sha })));
    }
    const jobs = /^GET \/actions\/runs\/(\d+)\/jobs$/.exec(call);
    if (jobs !== null) {
      if (ci.refuse.actions !== undefined) return notAllowed(ci.refuse.actions);
      const own = ci.checks.filter(check => check.run === Number(jobs[1]) && check.app === 'github-actions');
      return listedIn(request, path, query, 'jobs', latestChecks(own, query).map(({ id, name: job, status: was, conclusion, completed_at, run }) => ({ id, run_id: run, name: job, status: was, conclusion, completed_at: completed_at ?? null })));
    }
    const log = /^GET \/actions\/jobs\/(\d+)\/logs$/.exec(call);
    if (log !== null) {
      if (ci.refuse.actions !== undefined) return notAllowed(ci.refuse.actions);
      if (!ci.logs.has(Number(log[1]))) return refusal(404, 'Not Found');
      // As GitHub does: a redirect to the host that stores it, for a short time.
      return new Response(null, { status: 302, headers: { location: `${store.url.origin}/logs/${log[1]}` } });
    }
    return undefined;
  }

  async function api(request: Request, path: string, query: URLSearchParams, text: string): Promise<Response> {
    const body = text === '' ? {} : (JSON.parse(text) as Record<string, any>);
    const forApp = asApp(request, path, body);
    if (forApp !== undefined) return forApp;
    const sender = senderOf(request);
    if (sender === undefined) return refusal(401, 'Bad credentials');
    if (sender.token !== undefined) {
      const { token, person: account } = sender;
      const [, other, rest] = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path) ?? [];
      if (path === '/user' || path === '/graphql') return refusal(403, 'Resource not accessible by integration');
      if (other !== undefined) {
        if (!token.repos.some(repo => repo.toLowerCase() === other.toLowerCase())) return refusal(404, 'Not Found');
        if (request.method !== 'GET' && !rightsFor(`${request.method} ${rest}`).some(right => token.permissions[right] === 'write')) return refusal(403, 'Resource not accessible by integration');
        const there = /^\/issues\/(\d+)\/comments$/.exec(rest ?? '');
        if (other.toLowerCase() !== name.toLowerCase() && request.method === 'POST' && there !== null) {
          elsewhere.push({ repo: other, number: Number(there[1]), body: String(body.body), user: account });
          return Response.json({ id: ++id }, { status: 201 });
        }
      }
    }
    const by = sender.person;
    if (request.method === 'GET' && path === '/user') return Response.json(userOf(developer));
    if (request.method === 'POST' && path === '/graphql') return graphql(body);
    const user = /^\/users\/([^/]+)$/.exec(path);
    if (request.method === 'GET' && user !== null) {
      const found = people.get(decodeURIComponent(user[1]!).toLowerCase());
      return found === undefined ? refusal(404, 'Not Found') : Response.json(userOf(found));
    }
    const own = `/repos/${name}`;
    const byId = /^\/repositories\/(\d+)(\/.*)?$/.exec(path);
    if (byId !== null) {
      if (Number(byId[1]) !== repoId) return refusal(404, 'Not Found');
      path = `${own}${byId[2] ?? ''}`;
    }
    if (!path.startsWith(own)) return refusal(404, 'Not Found');
    const call = `${request.method} ${path.slice(own.length)}`;
    const comment = /^POST \/issues\/(\d+)\/comments$/.exec(call);
    const ciAnswer = await ciRead(request, path, call, query);
    if (ciAnswer !== undefined) return ciAnswer;
    const reading = await read(request, path, call, query);
    if (reading !== undefined) return reading;
    if (call === 'GET ') return Response.json({ id: repoId, full_name: name, default_branch: (await git.text(['symbolic-ref', '--short', 'HEAD'])).trim(), private: !isPublic, visibility: isPublic ? 'public' : 'private' });
    if (call === 'GET /actions/permissions') return isAdmin ? Response.json({ enabled: true }) : refusal(403, 'Resource not accessible by personal access token');
    if (call === 'GET /pulls') {
      const [owner, head] = (query.get('head') ?? '').split(/:(.*)/);
      return Response.json(pulls.filter(pull => pull.state === query.get('state') && owner === name.split('/')[0] && pull.fork === undefined && pull.head === head && pull.base === query.get('base')).map(pull => shown(pull)));
    }
    if (call === 'POST /pulls') {
      const invalid = (error: object) => refusal(422, 'Validation Failed', { errors: [{ resource: 'PullRequest', ...error }] });
      for (const field of ['head', 'base']) if ((await commitOf(`refs/heads/${body[field]}`)) === '') return invalid({ field, code: 'invalid' });
      if (pulls.some(pull => pull.state === 'open' && pull.head === body.head && pull.base === body.base)) return invalid({ code: 'custom', message: `A pull request already exists for ${name.split('/')[0]}:${body.head}.` });
      if ((await commitOf(`refs/heads/${body.head}`)) === (await commitOf(`refs/heads/${body.base}`))) return invalid({ code: 'custom', message: `No commits between ${body.base} and ${body.head}` });
      const at = tick();
      const pull: Pull = {
        number: ++number, id: ++issueId, title: body.title, body: body.body, head: body.head, base: body.base, draft: body.draft, state: 'open', merged: false,
        labels: [], assignees: [], user: by, created_at: at, updated_at: at,
      };
      pulls.push(pull);
      return Response.json(shown(pull), { status: 201 });
    }
    if (comment !== null) {
      const posted = act.comment(Number(comment[1]), String(body.body), by.login);
      return Response.json(shownComment(posted), { status: 201 });
    }
    const replying = /^POST \/pulls\/(\d+)\/comments\/(\d+)\/replies$/.exec(call);
    if (replying !== null) {
      const [n, to] = [Number(replying[1]), Number(replying[2])];
      if (!pulls.some(pull => pull.number === n) || !reviewComments.some(other => other.id === to && other.number === n)) return refusal(404, 'Not Found');
      return Response.json(shownReviewComment(await replyIn(n, to, String(body.body), by)), { status: 201 });
    }
    // Only an app labels through the API here, in the tests of what a label of its account does. The factory never does.
    const labelling = /^POST \/issues\/(\d+)\/labels$/.exec(call);
    if (labelling !== null && sender.token !== undefined) {
      for (const label of body.labels as string[]) act.label(Number(labelling[1]), label, by.login);
      return Response.json(thread(Number(labelling[1])).labels.map(label => ({ name: label })));
    }
    const patching = /^PATCH \/pulls\/(\d+)$/.exec(call);
    if (patching !== null) {
      const pull = pulls.find(other => other.number === Number(patching[1]));
      if (pull === undefined) return refusal(404, 'Not Found');
      // Closing one that is closed already changes nothing, and is answered as any other change.
      if (body.state === 'closed' && pull.state === 'open') act.close(pull.number, by.login);
      return Response.json(shown(pull, await headOf(pull)));
    }
    const closing = /^PATCH \/issues\/(\d+)$/.exec(call);
    if (closing !== null) {
      const issue = issues.find(other => other.number === Number(closing[1]));
      if (issue === undefined || body.state !== 'closed') throw new Error(`The stand-in for GitHub only closes issues it has, and not ${call}`);
      // Closing one that is closed already is answered as any other change, and can change why it was closed.
      if (issue.state === 'open') act.close(issue.number, by.login);
      issue.state_reason = body.state_reason ?? issue.state_reason;
      return Response.json(shownIssue(issue));
    }
    const deleting = /^DELETE \/git\/refs\/heads\/(.+)$/.exec(call);
    if (deleting !== null) {
      const branch = deleting[1]!.split('/').map(decodeURIComponent).join('/');
      if (protectedBranches.has(branch)) return refusal(422, 'Cannot delete this protected branch');
      if ((await commitOf(`refs/heads/${branch}`)) === '') return refusal(422, 'Reference does not exist');
      await git.text(['update-ref', '-d', `refs/heads/${branch}`]);
      await closeWithoutHead();
      return new Response(null, { status: 204 });
    }
    throw new Error(`The stand-in for GitHub has no answer for ${call}`);
  }

  /** As GitHub closes an open pull request whose branch was deleted. */
  async function closeWithoutHead(): Promise<void> {
    for (const pull of pulls) if (pull.state === 'open' && pull.fork === undefined && (await commitOf(`refs/heads/${pull.head}`)) === '') act.close(pull.number, 'ana');
  }

  // GraphQL: only the factory's operations, by name, and what of them the factory reads.
  function graphql({ operationName: operation, variables: given = {}, query }: Record<string, any>): Response {
    asked.push(/^\s*\w+ \w+/.exec(String(query))?.[0].trim() ?? 'unknown');
    const error = (type: string, message: string, path: (string | number)[]) => ({ type, message, path, locations: [] });
    if (operation === 'IssueProjects' || operation === 'PullRequestProjects') {
      // The items of an issue, or of a pull request: GitHub knows a number as one or the other.
      const field = operation === 'IssueProjects' ? 'issue' : 'pullRequest';
      const isPull = (n: number) => pulls.some(pull => pull.number === n);
      if (`${given.owner}/${given.name}`.toLowerCase() !== name.toLowerCase()) {
        return Response.json({ data: { repository: null }, errors: [error('NOT_FOUND', `Could not resolve to a Repository with the name '${given.owner}/${given.name}'.`, ['repository'])] });
      }
      if (isPull(given.number) !== (field === 'pullRequest')) {
        const what = field === 'issue' ? 'an Issue' : 'a PullRequest';
        return Response.json({ data: { repository: { [field]: null } }, errors: [error('NOT_FOUND', `Could not resolve to ${what} with the number of ${given.number}.`, ['repository', field])] });
      }
      if (made.refuseProjects) {
        return Response.json({ data: { repository: { [field]: { projectItems: null } } }, errors: [error('FORBIDDEN', 'Resource not accessible by personal access token', ['repository', field, 'projectItems'])] });
      }
      const found = boards.flatMap(board => board.items.filter(item => item.issue === given.number && (item.repo ?? name).toLowerCase() === name.toLowerCase() && !item.archived).map(item => ({ board, item })));
      const errors: unknown[] = [];
      const nodes = found.slice(0, 20).map(({ board, item }, index) => {
        if (board.hidden) {
          errors.push(error('FORBIDDEN', 'Resource not accessible by personal access token', ['repository', field, 'projectItems', 'nodes', index]));
          return null;
        }
        const shownNumber = item.shownAs ?? item.issue;
        return {
          id: item.id,
          content: { __typename: isPull(shownNumber) ? 'PullRequest' : 'Issue', number: shownNumber, repository: { nameWithOwner: item.repo ?? name } },
          project: { id: board.id, title: board.title, url: board.url, field: board.field === undefined ? null : { __typename: 'ProjectV2SingleSelectField', id: board.field.id, options: board.field.options } },
          fieldValueByName: item.option === undefined ? null : { __typename: 'ProjectV2ItemFieldSingleSelectValue', optionId: item.option },
        };
      });
      return Response.json({ data: { repository: { [field]: { projectItems: { totalCount: found.length, nodes } } } }, ...(errors.length > 0 && { errors }) });
    }
    if (operation === 'TextEdits') {
      const item = `${given.owner}/${given.name}`.toLowerCase() === name.toLowerCase() ? [...issues, ...pulls].find(one => one.number === given.number) : undefined;
      if (item === undefined) {
        return Response.json({ data: { repository: { issueOrPullRequest: null } }, errors: [error('NOT_FOUND', `Could not resolve to an issue or pull request with the number of ${given.number}.`, ['repository', 'issueOrPullRequest'])] });
      }
      const shown = { __typename: 'head' in item ? 'PullRequest' : 'Issue', createdAt: item.created_at };
      if (made.refuseEdits) {
        return Response.json({ data: { repository: { issueOrPullRequest: { ...shown, userContentEdits: null } } }, errors: [error('FORBIDDEN', 'Resource not accessible by personal access token', ['repository', 'issueOrPullRequest', 'userContentEdits'])] });
      }
      const own = edits.filter(edit => edit.number === item.number);
      // Newest first. With the first edit GitHub adds an entry for the text as it was created.
      const all = own.length === 0 ? [] : [...own.reverse(), { number: item.number, by: item.user, at: item.created_at }];
      const nodes = all.slice(0, 100).map(({ by, at }) => ({ editedAt: at, editor: by && { __typename: by.type, login: by.type === 'Bot' ? by.login.replace(/\[bot\]$/, '') : by.login, databaseId: by.id } }));
      return Response.json({ data: { repository: { issueOrPullRequest: { ...shown, userContentEdits: { totalCount: all.length, nodes } } } } });
    }
    if (operation === 'MoveItem') {
      const board = boards.find(other => other.id === given.project && !other.hidden);
      const item = board?.items.find(other => other.id === given.item);
      const field = board?.field?.id === given.field ? board?.field : undefined;
      const option = field?.options.find(other => other.id === given.option);
      if (board === undefined || item === undefined || option === undefined) {
        return Response.json({ data: { updateProjectV2ItemFieldValue: null }, errors: [error('NOT_FOUND', 'Could not resolve to a node with the global id.', ['updateProjectV2ItemFieldValue'])] });
      }
      item.option = option.id;
      tick();
      return Response.json({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: item.id } } } });
    }
    throw new Error(`The stand-in for GitHub has no answer for the GraphQL operation ${String(operation)}`);
  }

  async function lfs(request: Request, path: string, text: string): Promise<Response> {
    if (path === '/objects/batch') {
      const { operation, objects } = JSON.parse(text) as { operation: string; objects: { oid: string; size: number }[] };
      if (!signedIn(request) && !(isPublic && operation === 'download')) return refusal(401, 'Credentials needed');
      const answer = objects.map(({ oid, size }) =>
        operation === 'download' && !files.has(oid) ? { oid, size, error: { code: 404, message: 'Object does not exist' } }
          // GitHub already has it.
          : operation === 'upload' && files.has(oid) ? { oid, size }
            : { oid, size, authenticated: true, actions: { [operation]: { href: `${store.url.origin}/${oid}` } } });
      return Response.json({ transfer: 'basic', objects: answer }, { headers: { 'content-type': 'application/vnd.git-lfs+json' } });
    }
    throw new Error(`The stand-in for GitHub has no answer for ${request.method} of LFS at ${path}`);
  }

  /** Git's own program for this, as a server starts it. */
  async function overHttp(request: Request, path: string, query: string, body: Uint8Array): Promise<Response> {
    const write = path === '/git-receive-pack' || query.includes('git-receive-pack');
    if (!signedIn(request) && (write || !isPublic)) return new Response('', { status: 401, headers: { 'www-authenticate': 'Basic realm="GitHub"' } });
    const child = Bun.spawn(['/usr/bin/git', 'http-backend'], {
      env: {
        PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: `/repo.git${path}`, QUERY_STRING: query, REMOTE_USER: 'ana',
        REQUEST_METHOD: request.method, CONTENT_TYPE: request.headers.get('content-type') ?? '', CONTENT_LENGTH: String(body.length),
        HTTP_CONTENT_ENCODING: request.headers.get('content-encoding') ?? '', GIT_PROTOCOL: request.headers.get('git-protocol') ?? '',
      },
      stdin: body, stdout: 'pipe', stderr: 'ignore',
    });
    const [all] = await Promise.all([new Response(child.stdout).arrayBuffer().then(Buffer.from), child.exited]);
    const end = all.indexOf('\r\n\r\n');
    const headers = all.subarray(0, end).toString().split('\r\n').map(line => line.split(/: (.*)/) as [string, string]);
    const status = Number(headers.find(([name]) => name === 'Status')?.[1].slice(0, 3) ?? 200);
    return new Response(new Uint8Array(all.subarray(end + 4)), { status, headers: headers.filter(([name]) => name !== 'Status').map(([name, value]): [string, string] => [name, value]) });
  }

  // GitHub keeps the content of LFS files on another server. That one gets no token.
  const store = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      requests.push(`${request.method} store${request.headers.has('authorization') ? ' with a token' : ''}`);
      const log = /^\/logs\/(\d+)$/.exec(pathname);
      if (log !== null) {
        const found = ci.logs.get(Number(log[1]));
        return found === undefined ? new Response('', { status: 404 }) : new Response(found, { headers: { 'content-type': 'text/plain' } });
      }
      if (request.method === 'PUT') {
        files.set(pathname.slice(1), new Uint8Array(await request.arrayBuffer()));
        return new Response();
      }
      const file = files.get(pathname.slice(1));
      return file === undefined ? new Response('', { status: 404 }) : new Response(file);
    },
  });
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 60,
    async fetch(request) {
      const { pathname, searchParams, search } = new URL(request.url);
      requests.push(`${request.method} ${pathname}`);
      const body = new Uint8Array(await request.arrayBuffer());
      const text = pathname.endsWith('-pack') ? '' : new TextDecoder().decode(body);
      const other = await made.intercept?.(request, text);
      if (other !== undefined) return other;
      try {
        if (pathname.startsWith('/api/')) {
          const answer = await api(request, pathname.slice('/api'.length), searchParams, text);
          answered.push(`${answer.status} ${request.method} ${pathname}`);
          // GitHub sends its time with every answer: here the stand-in's clock.
          if (!answer.headers.has('date')) answer.headers.set('date', new Date(clock).toUTCString());
          return answer;
        }
        const own = `/${name}.git`;
        if (pathname.startsWith(`${own}/info/lfs`)) return await lfs(request, pathname.slice(`${own}/info/lfs`.length), text);
        if (pathname.startsWith(`${own}/`)) {
          const answer = await overHttp(request, pathname.slice(own.length), search.slice(1), body);
          if (request.method === 'POST' && pathname.endsWith('/git-receive-pack')) await closeWithoutHead();
          return answer;
        }
        throw new Error(`The stand-in for GitHub has no answer for ${request.method} ${pathname}`);
      } catch (error) {
        return refusal(500, (error as Error).message);
      }
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const made: StandInGitHub = {
    dir, git, url: `${origin}/${name}.git`, lfsUrl: `${origin}/${name}.git/info/lfs`, address: `${origin}/api`, pulls, issues, comments, events, edits, reviews, reviewComments, people, person, act, boards, board, addToBoard,
    protectedBranches, environments,
    get isPublic() {
      return isPublic;
    },
    set isPublic(value) {
      isPublic = value;
    },
    get deleteMerged() {
      return deleteMerged;
    },
    set deleteMerged(value) {
      deleteMerged = value;
    },
    now: () => new Date(clock).toISOString().replace('.000Z', 'Z'),
    clockTo: (at: number) => void (clock = at),
    repoId,
    get pageAt() {
      return pageAt;
    },
    set pageAt(value) {
      pageAt = value;
    },
    get pollInterval() {
      return pollInterval;
    },
    set pollInterval(value) {
      pollInterval = value;
    },
    get oldestFirst() {
      return oldestFirst;
    },
    set oldestFirst(value) {
      oldestFirst = value;
    },
    files, requests, asked, answered, intercept: undefined, refuseProjects: false, refuseEdits: false, ci, apps, app, appTokenTail: '', elsewhere,
    stop: async () => {
      await Promise.all([server.stop(true), store.stop(true)]);
    },
  };
  return made;
}
