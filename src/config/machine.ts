import { existsSync, readFileSync, statSync } from 'node:fs';
import { CODEX_SIGN_INS, type CodexSignIn } from '../agents.ts';
import type { Author } from '../git.ts';
import { appKeyCommand } from '../github/app-key.ts';
import { jiraTokenCommand } from '../jira/token.ts';
import { ACCOUNT_ID, PROJECT_KEY, SITE } from '../jira/types.ts';
import type { Ref } from '../state/tickets.ts';
import { visible, visibleName } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';
import { type KeyMistake, keyMistake } from './double-keys.ts';

// The developer's own settings on this machine: docs/configuration.md. Only `wozka config`, a confirmed request and the
// MCP server write the file: src/control/config-change.ts. A repo has no say in it. What the poller needs, the limits of the circuit breaker, the budget, the sign-in for Codex, and what runs get. Another key is refused, so that a later
// version can add one without an old file meaning something else.

export type TriggerMode = 'label+assignee' | 'label';

export interface Project {
  /** At least one, such as `github.com/acme/webshop`. More than one only with a tracker. */
  repos: string[];
  /** Repos that the one repo has as submodules and that its tickets work on too: docs/superprojects.md. Absent when there are none. */
  submodules?: string[];
  /** The people who can start work, besides the developer. */
  people: ListedPerson[];
  /** The Jira project whose issues are read for these repos. Without it, only issues on GitHub are. */
  tracker?: JiraProject;
  /** The project roles in Jira whose direct members can answer triage's questions. Absent: those who can edit the issue. Empty: nobody else. */
  inform?: string[];
  /** Whether work without a ticket gets an issue in Jira first, and what that issue is like. */
  tickets?: RequiredTickets;
  /** Per moment, the status names to look for, the first that fits winning. An empty list: that moment is off. */
  status: StatusNames;
  /** How triage chooses a workflow in this project: docs/triage.md. */
  triage: TriageSettings;
  /** The developer accepts that CI gives secrets to code that nobody read: docs/configuration.md. Absent: no run starts in such a repo. */
  ciSecrets?: 'accepted';
  /** The same for a token that can write, or whose rights nobody stated. */
  ciRights?: 'accepted';
  /** The same for a runner that is not GitHub's. */
  ciRunners?: 'accepted';
}

/** Who can start work on a project: by GitHub login, and in Jira by the address or the account id, when one is named. */
export interface ListedPerson {
  github: string;
  email?: string;
  jira?: string;
}

/** A project of a Jira site: `acme.atlassian.net` in lower case, and `PLAT`. */
export interface JiraProject {
  site: string;
  project: string;
}

/** What the factory creates in Jira for work without a ticket. `type` is there when `required` is true. */
export interface RequiredTickets {
  required: boolean;
  type?: string;
  components: string[];
  /** Jira's field ids with their values, as Jira takes them. */
  fields: Record<string, unknown>;
}

/** Where a ticket's own thread is: a repo on GitHub, or a Jira project. Each belongs to one entry of `projects` at most. */
export type Place = string | JiraProject;

/** The place of a ticket: its repo, or its site and the part of its key before the number. */
export function placeOf({ tracker, key }: Ref): Place {
  if (tracker.includes('/')) return tracker;
  return { site: tracker, project: key.slice(0, Math.max(key.lastIndexOf('-'), 0)) };
}

/** What a rule looks at, as the file names it. The last two are Jira's only. */
export const RULE_KINDS = ['label', 'jira_type', 'component'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** One property of the ticket, exactly one of the first three, and what it chooses: a workflow, a repo of the project, or both. */
export interface TriageRule {
  label?: string;
  jiraType?: string;
  component?: string;
  workflow?: string;
  repo?: string;
}

/** A project's rules for the choice of a workflow and a repo, and its default: docs/triage.md. */
export interface TriageSettings {
  /** In order: the first that applies wins. A label counts only when someone who can start work added it. */
  rules: TriageRule[];
  /** When nothing else chose. */
  default: string;
}

/** The workflow taken when nothing else chose. */
export const DEFAULT_WORKFLOW = 'story';
/** The names of workflows that the factory accepts: a plain name, as runs record it. */
const WORKFLOW_NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;

/** The factory's two moments of a ticket: it starts executing the spec, and it opened the code pull request. No "Done". */
export const MOMENTS = ['started', 'review'] as const;
export type Moment = (typeof MOMENTS)[number];
export type StatusNames = Record<Moment, string[]>;
export const DEFAULT_STATUS: Readonly<Record<Moment, readonly string[]>> = Object.freeze({
  started: Object.freeze(['In Progress']),
  review: Object.freeze(['In Review', 'Review', 'Code Review']),
});
/** Longer names are refused, so that a mistake in the file shows. */
const MAX_STATUS = 100;
/** The same for the names of roles, issue types and components in Jira. */
const MAX_NAME = 255;
/** What the id of a field in Jira looks like, such as `priority` or `customfield_10011`. The name a form shows is no id. */
const FIELD_ID = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
/** What the factory sets itself on an issue it creates, in lower case. A label or an assignee could trigger the issue. */
const OWN_FIELDS = ['project', 'type', 'issuetype', 'summary', 'description', 'labels', 'assignee'];

/** How many of something a ticket may have within an hour, and within 24 hours. */
export interface Limit {
  hour: number;
  day: number;
}

/** The limits of the circuit breaker, per ticket. */
export interface Limits {
  runs: Limit;
  comments: Limit;
}

/** How much of the developer's Claude plan may be used before no new run starts: docs/configuration.md. */
export interface Budget {
  /** Percent of the plan's five-hour limit. */
  fiveHour: number;
  /** Percent of its weekly limit. */
  weekly: number;
  /** Runs in 24 hours on this machine, for all tickets together. */
  runs: number;
}

export interface MachineConfig {
  projects: Project[];
  /** The account at each Jira site, by the name of the site in lower case. Its token is in the credential store only. */
  jira: Record<string, { email: string }>;
  trigger: { label: string; mode: TriggerMode };
  labels: { approved: string };
  /** Seconds between two passes. */
  interval: number;
  limits: Limits;
  /** How many runs may be active at a time on this machine, for all tickets together. */
  parallel: number;
  budget: Budget;
  /** The sign-in to OpenAI that steps of Codex use. Undefined: Codex is off. The sign-in itself is in sbx only. */
  codex: CodexSignIn | undefined;
  /** Whose name the commits of runs get. Without one, no step commits. */
  author: Author | undefined;
  /** The GitHub App that posts for the factory in the repos of an owner, by the owner in lower case. Its key is in the credential store only. */
  apps: Record<string, AppSettings>;
}

export interface AppSettings {
  /** The App ID, as GitHub shows it on the page of the app. */
  id: number;
  /** Whether it also opens the spec pull requests, so that the developer can approve them in a review. */
  specPullRequests: boolean;
}

/** What a run reads from the file at its start. */
export interface RunSettings {
  limits: Limits;
  parallel: number;
  budget: Budget;
  codex: CodexSignIn | undefined;
  author: Author | undefined;
}

export const DEFAULTS = { label: 'wozka', mode: 'label+assignee' as TriggerMode, approved: 'approved', interval: 30 };
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({ runs: Object.freeze({ hour: 5, day: 20 }), comments: Object.freeze({ hour: 10, day: 40 }) });
export const DEFAULT_PARALLEL = 5;
/** From the figures of ten real tickets, measured on 26 December 2026. docs/usage.md says how; it and docs/configuration.md name these numbers. */
export const DEFAULT_BUDGET: Readonly<Budget> = Object.freeze({ fiveHour: 80, weekly: 80, runs: 100 });
const MIN_INTERVAL = 10;
/** A day. A session can change the interval without the developer's answer, and a longer one would nearly stop the factory. */
const MAX_INTERVAL = 86_400;
/** GitHub allows no longer name for a label. */
const MAX_LABEL = 50;

/** The smallest file that works, with made-up values. docs/configuration.md shows the same. */
export const EXAMPLE = `projects:
  - repo: github.com/acme/webshop
    people: [rui-acme]   # optional: who else can start work there, by GitHub login
`;

/** A mistake in the file. The message names the key and where it is. */
export class ConfigError extends Error {}

const EMAIL = /^[^@\s\p{C}]+@[^@\s\p{C}]+$/u;
/** What GitHub allows in a login. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Reads and checks the file. Throws a `ConfigError` for anything it does not know, and refuses a file others can change. */
export function readMachineConfig(path: string): MachineConfig {
  if (!existsSync(path)) {
    throw new ConfigError(`There is no machine configuration. Write ${path}, for example:\n\n${EXAMPLE}\nSee docs/configuration.md.`);
  }
  assertOwnFile(path);
  return checkConfig(parseConfig(readFileSync(path, 'utf8'), path), path);
}

/**
 * The content of the file's text, not checked yet. The one way from text to content: the parser keeps the last of two equal
 * keys and says nothing, so a text that holds a key twice is refused here.
 */
export function parseConfig(text: string, path: string): unknown {
  let content: unknown;
  try {
    content = Bun.YAML.parse(text);
  } catch (error) {
    throw new ConfigError(`${path} is no YAML that can be read: ${visible((error as Error).message)}`);
  }
  const mistake = keyMistake(text, content);
  if (mistake !== undefined) throw new ConfigError(`${path}: ${saidOf(mistake, text)}`);
  return content;
}

/** Without the values, and without a name that somebody pasted a private key or a token into. */
function saidOf(mistake: KeyMistake, text: string): string {
  const named = (key: string | undefined): string => (key === undefined ? 'A key' : SECRET.test(key) ? 'A key that looks like a private key or a token' : `The key \`${visibleName(key)}\``);
  if ('unclear' in mistake) return `${named(mistake.unclear)} is written in a form in which the factory cannot tell whether it is there twice. Write each key as \`name: value\`, with the name in quotes when it holds a comma, a bracket or a quote.${SECRET.test(text) ? ` ${NEVER_HERE}` : ''}`;
  const { key, lines: [first, second], within: [top, entry, ...deeper] } = mistake;
  const twice = `${named(key)} is there twice, ${first === second ? `both in line ${first}` : `in lines ${first} and ${second}`}.`;
  const ofEntry = entry !== undefined && deeper.length === 0;
  // Keeping one would leave a secret in the file.
  if (top === 'jira' && ofEntry && key === 'token') return `${twice} Remove both. A token is never in this file: store it${SITE.test(entry) ? ` with: ${jiraTokenCommand(entry)}` : ' as docs/jira.md says'}`;
  if (SECRET.test(key) || (top === 'apps' && ofEntry && SECRET_NAME.test(key))) return `${twice} Remove both. ${NEVER_HERE}`;
  return `${twice} Only the last one counted until now. Keep one of them.${SECRET.test(text) ? ` ${NEVER_HERE}` : ''}`;
}

/** Refuses a file that another account owns or can change. */
export function assertOwnFile(path: string): void {
  const { mode, uid } = statSync(path);
  if (typeof process.getuid === 'function' && uid !== process.getuid()) throw new ConfigError(`${path} belongs to another account, so it was not read`);
  if ((mode & 0o022) !== 0) throw new ConfigError(`${path} can be changed by other accounts, so it was not read. Fix it with: chmod go-w ${path}`);
}

/**
 * The limits of the circuit breaker, read again at each call so that a change counts at once. Without a file, the
 * defaults. A file with a mistake throws, as for `wozka watch`.
 */
export function readLimits(path: string): Limits {
  if (!existsSync(path)) return copyOf(DEFAULT_LIMITS);
  return readMachineConfig(path).limits;
}

/** The approval label, for the text of a spec pull request. Without a file, the default. */
export function readApprovedLabel(path: string): string {
  if (!existsSync(path)) return DEFAULTS.approved;
  return readMachineConfig(path).labels.approved;
}

/** The same for the start of a run: the limits, `parallel`, `budget`, `codex` and `author`, read again at each call. */
export function readRunSettings(path: string): RunSettings {
  if (!existsSync(path)) return { limits: copyOf(DEFAULT_LIMITS), parallel: DEFAULT_PARALLEL, budget: { ...DEFAULT_BUDGET }, codex: undefined, author: undefined };
  const { limits, parallel, budget, codex, author } = readMachineConfig(path);
  return { limits, parallel, budget, codex, author };
}

/**
 * The sign-in for a step of Codex, read again at each call so that a step does not start once the developer switched Codex
 * off. Undefined when it is off, also without a file. A file with a mistake throws, as for `wozka watch`.
 */
export function readCodex(path: string): CodexSignIn | undefined {
  return existsSync(path) ? readMachineConfig(path).codex : undefined;
}

/** The app that posts in a repo, by the repo's owner. Undefined when it is the developer. */
export function appAt({ apps }: Pick<MachineConfig, 'apps'>, repo: string): AppSettings | undefined {
  const owner = checkedRepo(repo).split('/')[1]!.toLowerCase();
  return Object.hasOwn(apps, owner) ? apps[owner] : undefined;
}

/** The same from the file, read again at each call so that a change counts from the next comment. Without a file, none. */
export function readApp(path: string, repo: string): AppSettings | undefined {
  return existsSync(path) ? appAt(readMachineConfig(path), repo) : undefined;
}

/** The entry that a repo, also as a submodule, or a Jira project belongs to. GitHub sees no difference of case in a repo, and nobody in a site. */
export function projectAt({ projects }: Pick<MachineConfig, 'projects'>, place: Place): Project | undefined {
  if (typeof place === 'string') return projects.find(project => reposIn(project).some(repo => sameName(repo, place)));
  return projects.find(({ tracker }) => tracker !== undefined && sameName(tracker.site, place.site) && tracker.project === place.project);
}

/**
 * The same from the file, read again at each call so that a change counts from the next use. Undefined without a file, or
 * for a place that is in no project of the file. A file with a mistake throws, as for `wozka watch`.
 */
export function readProject(path: string, place: Place): Project | undefined {
  if (!existsSync(path)) return undefined;
  return projectAt(readMachineConfig(path), place);
}

/** The status names of the project of a place, read as `readProject` does. Without such a project, the defaults. */
export function readStatusNames(path: string, place: Place): StatusNames {
  return readProject(path, place)?.status ?? defaultStatus();
}

/** The triage settings of the project of a place, read as `readProject` does. Without such a project, the defaults. */
export function readTriage(path: string, place: Place): TriageSettings {
  return readProject(path, place)?.triage ?? { rules: [], default: DEFAULT_WORKFLOW };
}

/** Every repo of an entry: its own, and then those it lists as submodules. */
export const reposIn = ({ repos, submodules = [] }: Pick<Project, 'repos' | 'submodules'>): string[] => [...repos, ...submodules];

const sameName = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

const defaultStatus = (): StatusNames => ({ started: [...DEFAULT_STATUS.started], review: [...DEFAULT_STATUS.review] });

const copyOf = ({ runs, comments }: Limits): Limits => ({ runs: { ...runs }, comments: { ...comments } });

/** The same check for content that was read already. */
export function checkConfig(content: unknown, path = 'The machine configuration'): MachineConfig {
  const wrong = (where: string, what: string) => new ConfigError(`${path}: ${where} ${what}`);
  const top = objectAt(content, 'The file', wrong);
  onlyKeys(top, ['projects', 'jira', 'trigger', 'labels', 'interval', 'limits', 'parallel', 'budget', 'codex', 'author', 'apps'], 'The file', wrong);

  const trigger = top.trigger === undefined ? {} : objectAt(top.trigger, '`trigger`', wrong);
  onlyKeys(trigger, ['label', 'mode'], '`trigger`', wrong);
  const label = labelAt(trigger.label, '`trigger.label`', DEFAULTS.label, wrong);
  const mode = trigger.mode ?? DEFAULTS.mode;
  if (mode === 'account') throw wrong('`trigger.mode`', 'is `account`. The mode with a dedicated account is not available yet: use `label+assignee` or `label`');
  if (mode !== 'label+assignee' && mode !== 'label') throw wrong('`trigger.mode`', `is ${shown(mode)}. It has to be \`label+assignee\` or \`label\``);

  const labels = top.labels === undefined ? {} : objectAt(top.labels, '`labels`', wrong);
  onlyKeys(labels, ['approved'], '`labels`', wrong);
  const approved = labelAt(labels.approved, '`labels.approved`', DEFAULTS.approved, wrong);
  // GitHub sees no difference of case in the names of labels.
  if (approved.toLowerCase() === label.toLowerCase()) throw wrong('`labels.approved`', 'is the trigger label. The two have to differ');

  const interval = top.interval ?? DEFAULTS.interval;
  if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < MIN_INTERVAL || interval > MAX_INTERVAL) {
    throw wrong('`interval`', `is ${shown(interval)}. It has to be a whole number of seconds, at least ${MIN_INTERVAL} and at most ${MAX_INTERVAL}, which is a day`);
  }

  const limits = limitsAt(top.limits, wrong);

  const parallel = top.parallel ?? DEFAULT_PARALLEL;
  if (typeof parallel !== 'number' || !Number.isSafeInteger(parallel) || parallel < 1) {
    throw wrong('`parallel`', `is ${shown(parallel)}. It has to be a whole number of runs, at least 1`);
  }
  const budget = budgetAt(top.budget, wrong);
  const codex = codexAt(top.codex, wrong);
  const author = authorAt(top.author, wrong);

  const jira = jiraAt(top.jira, wrong);
  const apps = appsAt(top.apps, wrong);

  if (!Array.isArray(top.projects) || top.projects.length === 0) throw wrong('`projects`', 'has to be a list with at least one project');
  const projects: Project[] = [];
  top.projects.forEach((entry: unknown, index: number) => {
    const project = objectAt(entry, `Project ${index + 1}`, wrong);
    const where = nameOf(project, index);
    onlyKeys(project, ['repo', 'repos', 'submodules', 'tracker', 'people', 'inform', 'tickets', 'status', 'triage', 'ci_secrets', 'ci_rights', 'ci_runners'], where, wrong);
    const tracker = trackerAt(project.tracker, where, jira, wrong);
    const repos = reposAt(project, where, tracker, wrong);
    for (const repo of repos) {
      if (projects.some(other => other.repos.some(theirs => sameName(theirs, repo)))) throw wrong(where, `${repos.length > 1 ? `names ${shown(repo)}, which ` : ''}is there twice`);
    }
    const submodules = submodulesAt(project, where, wrong);
    // Whose people would count is not clear for a repo that is in two entries, whichever way.
    const taken = [...repos, ...submodules].flatMap(repo => projects.filter(other => reposIn(other).some(theirs => sameName(theirs, repo))).map(other => ({ repo, other })))[0];
    if (taken !== undefined) throw wrong(where, `names ${shown(taken.repo)}, which the project ${visible(taken.other.repos[0]!)} names too. A repo belongs to one project, as its \`repo\`, in its \`repos\` or in its \`submodules\``);
    if (tracker !== undefined) {
      if (projectAt({ projects }, tracker) !== undefined) throw wrong(`${where}:`, `\`tracker.project\` is ${shown(tracker.project)} of ${tracker.site}, which another project names already. A Jira project belongs to one`);
      if (/\s/.test(label)) throw wrong('`trigger.label`', `is ${shown(label)}, and ${where.replace('The', 'the')} has a \`tracker\`. A label in Jira has no spaces: use one without`);
    }
    projects.push({
      repos,
      ...(submodules.length > 0 && { submodules }),
      people: peopleAt(project.people, where, tracker, wrong),
      ...(tracker !== undefined && { tracker }),
      ...(project.inform !== undefined && { inform: informAt(project.inform, where, tracker, wrong) }),
      ...(project.tickets !== undefined && { tickets: ticketsAt(project.tickets, where, tracker, wrong) }),
      status: statusAt(project.status, where, wrong),
      triage: triageAt(project.triage, where, { repos, tracker }, wrong),
      ...(isAcceptedAt(project, 'ci_secrets', where, wrong) && { ciSecrets: 'accepted' }),
      ...(isAcceptedAt(project, 'ci_rights', where, wrong) && { ciRights: 'accepted' }),
      ...(isAcceptedAt(project, 'ci_runners', where, wrong) && { ciRunners: 'accepted' }),
    });
  });
  return { projects, jira, trigger: { label, mode }, labels: { approved }, interval, limits, parallel, budget, codex, author, apps };
}

type Wrong = (where: string, what: string) => ConfigError;

/** Whether the developer accepts one kind of what CI gives to code that nobody read. */
function isAcceptedAt(project: Record<string, unknown>, key: 'ci_secrets' | 'ci_rights' | 'ci_runners', where: string, wrong: Wrong): boolean {
  if (project[key] === undefined) return false;
  if (project[key] !== 'accepted') throw wrong(`${where}:`, `\`${key}\` can only be \`accepted\`. Write that, or remove the key`);
  return true;
}

/** What a message calls a project: its repo, or the first of them. */
function nameOf({ repo, repos, tracker }: Record<string, any>, index: number): string {
  const name = [repo, Array.isArray(repos) ? repos[0] : undefined, tracker?.project].find(given => typeof given === 'string');
  return name === undefined ? `Project ${index + 1}` : `The project ${visible(name)}`;
}

/** `jira`: the account at each site. A token is refused with where it belongs, and no value is shown: it could be a token. */
function jiraAt(value: unknown, wrong: Wrong): MachineConfig['jira'] {
  const jira: MachineConfig['jira'] = {};
  if (value === undefined) return jira;
  for (const [name, entry] of Object.entries(objectAt(value, '`jira`', wrong))) {
    const site = siteAt(name, '`jira`', 'holds', wrong);
    const where = `\`jira.${site}\``;
    if (jira[site] !== undefined) throw wrong(where, 'is there twice');
    const account = objectAt(entry, where, wrong);
    if (Object.hasOwn(account, 'token')) throw wrong(where, `has the key \`token\`. A token is never in this file: remove it here, and store it with: ${jiraTokenCommand(site)}`);
    onlyKeys(account, ['email'], where, wrong);
    if (account.email === undefined) throw wrong(where, 'has no `email`. It has to be the email address of the account whose token the factory uses there');
    if (typeof account.email !== 'string' || !EMAIL.test(account.email)) throw wrong(`\`jira.${site}.email\``, 'is no email address. It has to be that of the account whose token the factory uses there');
    jira[site] = { email: account.email };
  }
  return jira;
}

/** What a private key, or a token of GitHub's, looks like. */
const SECRET = /PRIVATE KEY|\bgh[a-z]_|github_pat_/;
/** A key of an app that is for one of them. */
const SECRET_NAME = /key|token|secret|pem/i;
const NEVER_HERE = "A private key or a token is never in this file: remove it, and store an app's private key with: wozka app-key <id> <file>";

/** `apps`: the GitHub App of each owner. No value is shown, because somebody could have put the key there. */
function appsAt(value: unknown, wrong: Wrong): MachineConfig['apps'] {
  const apps: MachineConfig['apps'] = {};
  if (value === undefined) return apps;
  const never = (where: string, id?: unknown) => wrong(where, `holds a private key or a token, or a key for one. Neither is ever in this file: remove it here, and store the app's private key with: ${typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? appKeyCommand(id) : 'wozka app-key <id> <file>'}`);
  if (typeof value === 'string' && SECRET.test(value)) throw never('`apps`');
  for (const [name, entry] of Object.entries(objectAt(value, '`apps`', wrong))) {
    if (SECRET.test(name)) throw never('`apps`');
    if (!LOGIN.test(name)) throw wrong('`apps`', `holds ${shown(name)}, and an owner is expected: the login of an account or organization on GitHub, such as \`acme\`, without a repo`);
    const owner = name.toLowerCase();
    const where = `\`apps.${name}\``;
    if (Object.hasOwn(apps, owner)) throw wrong(where, 'is there twice. GitHub sees no difference of case in a login');
    if (typeof entry === 'string' && SECRET.test(entry)) throw never(where);
    const app = objectAt(entry, where, wrong);
    if (Object.entries(app).some(([key, held]) => SECRET_NAME.test(key) || (typeof held === 'string' && SECRET.test(held)))) throw never(where, app.id);
    onlyKeys(app, ['id', 'spec_pull_requests'], where, wrong);
    if (typeof app.id !== 'number' || !Number.isSafeInteger(app.id) || app.id < 1) throw wrong(`\`apps.${name}.id\``, 'has to be the App ID, a whole number of at least 1, as GitHub shows it on the page of the app');
    const { spec_pull_requests: specs = false } = app;
    if (typeof specs !== 'boolean') throw wrong(`\`apps.${name}.spec_pull_requests\``, 'has to be `true` or `false`');
    apps[owner] = { id: app.id, specPullRequests: specs };
  }
  return apps;
}

/** The token goes to the site this names, so nothing but Jira Cloud's own form is taken. */
function siteAt(value: unknown, where: string, verb: string, wrong: Wrong): string {
  const site = typeof value === 'string' ? value.toLowerCase() : '';
  if (!SITE.test(site)) throw wrong(where, `${verb} ${shown(value)}, which is no site of Jira Cloud. It has to be a name like \`acme.atlassian.net\`, without https:// and without a path`);
  return site;
}

function trackerAt(value: unknown, where: string, jira: MachineConfig['jira'], wrong: Wrong): JiraProject | undefined {
  if (value === undefined) return undefined;
  const top = objectAt(value, `${where}: \`tracker\``, wrong);
  onlyKeys(top, ['jira', 'project'], `${where}: \`tracker\``, wrong);
  const site = siteAt(top.jira, `${where}: \`tracker.jira\``, 'is', wrong);
  if (jira[site] === undefined) throw wrong(`${where}:`, `\`tracker.jira\` is ${shown(site)}, and the key \`jira\` has no entry for that site. Add one with the \`email\` of the account: \`jira: { ${site}: { email: ana@acme.example } }\``);
  if (typeof top.project !== 'string' || !PROJECT_KEY.test(top.project)) {
    throw wrong(`${where}:`, `\`tracker.project\` is ${shown(top.project)}. It has to be the key of a Jira project, such as \`PLAT\`: capital letters, digits and \`_\`, with a letter first`);
  }
  return { site, project: top.project };
}

/** The one `repo` of a project, or its `repos`: only a ticket in a tracker can be for one of several. */
function reposAt({ repo, repos }: Record<string, any>, where: string, tracker: JiraProject | undefined, wrong: Wrong): string[] {
  if (repo !== undefined && repos !== undefined) throw wrong(where, 'has both `repo` and `repos`. Keep one of them');
  if (repos !== undefined && tracker === undefined) throw wrong(where, 'has `repos` and no `tracker`. An issue on GitHub belongs to its own repo, so give each repo a project of its own, or name the Jira `tracker` whose tickets are for these repos');
  if (repos !== undefined && (!Array.isArray(repos) || repos.length === 0)) throw wrong(`${where}:`, '`repos` has to be a list with at least one repo, such as github.com/acme/webshop');
  if (repos === undefined && typeof repo !== 'string') throw wrong(where, `has no \`repo\`${tracker === undefined ? '' : ' and no `repos`'}, such as github.com/acme/webshop`);
  const checked: string[] = [];
  for (const given of repos ?? [repo]) {
    if (typeof given !== 'string') throw wrong(`${where}:`, `\`repos\` holds ${shown(given)}, which is not a repo like github.com/acme/webshop`);
    try {
      checkedRepo(given);
    } catch (error) {
      throw wrong(`${where}:`, (error as Error).message);
    }
    if (checked.some(other => sameName(other, given))) throw wrong(`${where}:`, `\`repos\` holds ${shown(given)} twice`);
    checked.push(given);
  }
  return checked;
}

/** `submodules`: the repos that the project's one repo has as submodules and whose code its tickets can change. */
function submodulesAt({ repo, repos, submodules }: Record<string, any>, where: string, wrong: Wrong): string[] {
  if (submodules === undefined) return [];
  if (repos !== undefined) throw wrong(where, 'has both `repos` and `submodules`. Which of the repos has the submodules would not be clear: give that one a project of its own, with `repo` and `submodules`');
  if (!Array.isArray(submodules)) throw wrong(`${where}:`, '`submodules` has to be a list of repos, such as github.com/acme/platform-api');
  const checked: string[] = [];
  for (const given of submodules) {
    if (typeof given !== 'string') throw wrong(`${where}:`, `\`submodules\` holds ${shown(given)}, which is not a repo like github.com/acme/platform-api`);
    try {
      checkedRepo(given);
    } catch (error) {
      throw wrong(`${where}:`, (error as Error).message);
    }
    if (sameName(given, repo)) throw wrong(`${where}:`, `\`submodules\` holds ${shown(given)}, which is the project's own \`repo\``);
    if (checked.some(other => sameName(other, given))) throw wrong(`${where}:`, `\`submodules\` holds ${shown(given)} twice`);
    checked.push(given);
  }
  return checked;
}

/** `people`: a GitHub login each, or a map with the login and, with a tracker, who that is in Jira. */
function peopleAt(value: unknown, where: string, tracker: JiraProject | undefined, wrong: Wrong): ListedPerson[] {
  const given = value ?? [];
  if (!Array.isArray(given)) throw wrong(`${where}:`, '`people` has to be a list of GitHub logins');
  const people: ListedPerson[] = [];
  given.forEach((entry: unknown, index: number) => {
    const person = typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? personAt(entry as Record<string, unknown>, `people[${index}]`, where, tracker, wrong) : { github: loginAt(entry, where, wrong) };
    const same = people.find(({ github }) => sameName(github, person.github));
    if (same === undefined) people.push(person);
    // The same login twice says nothing new. With different accounts in Jira it is not clear which one is meant.
    else if (same.email !== person.email || same.jira !== person.jira) throw wrong(`${where}:`, `\`people\` holds ${shown(person.github)} twice, and not the same each time. Keep one of them`);
  });
  return people;
}

function loginAt(login: unknown, where: string, wrong: Wrong): string {
  if (typeof login === 'string' && login.includes('@')) {
    throw wrong(`${where}:`, `\`people\` holds ${shown(login)}. GitHub cannot look up an email address: write that person's GitHub login`);
  }
  if (typeof login !== 'string' || !LOGIN.test(login)) throw wrong(`${where}:`, `\`people\` holds ${shown(login)}, which is no GitHub login`);
  return login;
}

function personAt(entry: Record<string, unknown>, key: string, where: string, tracker: JiraProject | undefined, wrong: Wrong): ListedPerson {
  onlyKeys(entry, ['github', 'email', 'jira'], `${where}: \`${key}\``, wrong);
  const { email, jira } = entry;
  if (entry.github === undefined) {
    throw wrong(`${where}:`, `\`${key}\` has no \`github\`. ${email === undefined ? 'Write' : 'GitHub cannot look up an email address: write'} that person's GitHub login too`);
  }
  const github = loginAt(entry.github, where, wrong);
  const inJira = email !== undefined ? 'email' : jira !== undefined ? 'jira' : undefined;
  if (inJira === undefined) return { github };
  if (tracker === undefined) throw wrong(`${where}:`, `\`${key}.${inJira}\` says who ${shown(github)} is in Jira, and the project has no \`tracker\`. Remove it, or name the project's Jira \`tracker\``);
  if (email !== undefined && jira !== undefined) throw wrong(`${where}:`, `\`${key}\` has both \`email\` and \`jira\`. Keep one of them`);
  if (inJira === 'email') {
    if (typeof email !== 'string' || !EMAIL.test(email)) throw wrong(`${where}:`, `\`${key}.email\` is ${shown(email)}, which is no email address`);
    return { github, email };
  }
  if (typeof jira !== 'string' || !ACCOUNT_ID.test(jira)) {
    throw wrong(`${where}:`, `\`${key}.jira\` is ${shown(jira)}, which is no account id of Jira. Write the id as text, in quotes when it has digits only, or the person's address as \`email\``);
  }
  return { github, jira };
}

/** `inform`: names of project roles in Jira. An empty list is a choice too: only who can start work. */
function informAt(value: unknown, where: string, tracker: JiraProject | undefined, wrong: Wrong): string[] {
  if (tracker === undefined) throw wrong(where, 'has `inform` and no `tracker`. It names roles of a Jira project');
  if (!Array.isArray(value)) throw wrong(`${where}:`, '`inform` has to be a list of names of Jira project roles. An empty list means that only people who can start work can answer');
  return value.map(name => nameAt(name, `${where}:`, '`inform` holds', 'the name of a project role in Jira', wrong));
}

/** `tickets`: whether work needs an issue, and what a created one holds. What the factory sets itself is refused under `fields`. */
function ticketsAt(value: unknown, where: string, tracker: JiraProject | undefined, wrong: Wrong): RequiredTickets {
  if (tracker === undefined) throw wrong(where, 'has `tickets` and no `tracker`. The factory creates issues in Jira only');
  const top = objectAt(value, `${where}: \`tickets\``, wrong);
  onlyKeys(top, ['required', 'type', 'components', 'fields'], `${where}: \`tickets\``, wrong);
  const { required } = top;
  if (typeof required !== 'boolean') throw wrong(`${where}:`, `\`tickets.required\` ${required === undefined ? 'is missing' : `is ${shown(required)}`}. It has to be \`true\` or \`false\``);
  if (required && top.type === undefined) throw wrong(`${where}:`, '`tickets.type` is missing. With `required: true` it has to be the name of the issue type to create, such as `Task`');
  const tickets: RequiredTickets = { required, components: [], fields: {} };
  if (top.type !== undefined) tickets.type = nameAt(top.type, `${where}:`, '`tickets.type` is', 'the name of an issue type in Jira', wrong);
  if (top.components !== undefined) {
    if (!Array.isArray(top.components)) throw wrong(`${where}:`, '`tickets.components` has to be a list of names of components');
    tickets.components = top.components.map(name => nameAt(name, `${where}:`, '`tickets.components` holds', 'the name of a component in Jira', wrong));
  }
  if (top.fields === undefined) return tickets;
  tickets.fields = objectAt(top.fields, `${where}: \`tickets.fields\``, wrong);
  for (const id of Object.keys(tickets.fields)) {
    const key = `\`tickets.fields.${visible(id)}\``;
    if (OWN_FIELDS.includes(id.trim().toLowerCase())) throw wrong(`${where}:`, `${key} is what the factory sets itself or leaves empty: the project, type, summary, description, labels and assignee. Remove it`);
    if (!FIELD_ID.test(id)) throw wrong(`${where}:`, `${key} is no id of a field in Jira, such as \`priority\` or \`customfield_10011\``);
    if (id.toLowerCase() === 'components' && top.components !== undefined) throw wrong(`${where}:`, `${key} and \`tickets.components\` both set the components. Keep one of them`);
  }
  return tickets;
}

/** `limits`: each one a whole number from 1, missing ones the defaults, and no hour above its day. */
function limitsAt(value: unknown, wrong: Wrong): Limits {
  const limits = copyOf(DEFAULT_LIMITS);
  if (value === undefined) return limits;
  const top = objectAt(value, '`limits`', wrong);
  onlyKeys(top, ['runs', 'comments'], '`limits`', wrong);
  for (const what of ['runs', 'comments'] as const) {
    if (top[what] === undefined) continue;
    const where = `\`limits.${what}\``;
    const given = objectAt(top[what], where, wrong);
    onlyKeys(given, ['hour', 'day'], where, wrong);
    for (const per of ['hour', 'day'] as const) {
      const number = given[per];
      if (number === undefined) continue;
      if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
        throw wrong(`\`limits.${what}.${per}\``, `is ${shown(number)}. It has to be a whole number, at least 1`);
      }
      limits[what][per] = number;
    }
    if (limits[what].hour > limits[what].day) {
      throw wrong(`\`limits.${what}.hour\``, `is ${limits[what].hour}, more than the ${limits[what].day} of \`limits.${what}.day\`${given.day === undefined ? ', its default' : ''}. An hour cannot allow more than a day`);
    }
  }
  return limits;
}

/** `budget`: two shares in percent and a number of runs, missing ones the defaults. */
function budgetAt(value: unknown, wrong: Wrong): Budget {
  const budget = { ...DEFAULT_BUDGET };
  if (value === undefined) return budget;
  const top = objectAt(value, '`budget`', wrong);
  onlyKeys(top, ['five_hour', 'weekly', 'runs'], '`budget`', wrong);
  for (const [key, field] of [['five_hour', 'fiveHour'], ['weekly', 'weekly'], ['runs', 'runs']] as const) {
    const number = top[key];
    if (number === undefined) continue;
    const most = key === 'runs' ? Number.MAX_SAFE_INTEGER : 100;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || number > most) {
      throw wrong(`\`budget.${key}\``, `is ${shown(number)}. It has to be ${key === 'runs' ? 'a whole number of runs, at least 1' : 'a percentage from 1 to 100, a whole number'}`);
    }
    budget[field] = number;
  }
  return budget;
}

/** `codex`: one of the two sign-ins, and no default, because either sends code to OpenAI. The value is not shown: it could be the API key. */
function codexAt(value: unknown, wrong: Wrong): CodexSignIn | undefined {
  if (value === undefined) return undefined;
  const signIn = CODEX_SIGN_INS.find(name => name === value);
  if (signIn === undefined) throw wrong('`codex`', 'has to be `chatgpt`, for the ChatGPT plan that you signed in to in sbx, or `api-key`, for the OpenAI API key that you stored there. The key itself is never in this file. To switch Codex off, remove `codex`');
  return signIn;
}

/** `status` of a project: per moment a name or a list of names, a missing one the default, an empty list off. */
function statusAt(value: unknown, where: string, wrong: Wrong): StatusNames {
  const status = defaultStatus();
  if (value === undefined) return status;
  const top = objectAt(value, `${where}: \`status\``, wrong);
  const other = Object.keys(top).find(key => !(MOMENTS as readonly string[]).includes(key));
  if (other !== undefined) {
    throw wrong(`${where}:`, `\`status.${visible(other)}\` is no moment the factory knows. It knows: ${MOMENTS.map(moment => `\`${moment}\``).join(', ')}, and never moves a ticket to "Done"`);
  }
  for (const moment of MOMENTS) {
    const given = top[moment];
    if (given === undefined) continue;
    const names = Array.isArray(given) ? given : [given];
    status[moment] = names.map(name => {
      // A control character could start another line in a message, and no board shows one.
      if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_STATUS || /\p{Cc}/u.test(name)) {
        throw wrong(`${where}:`, `\`status.${moment}\` holds ${shown(name)}. It has to be the name of a status, or a list of them, each on one line and at most ${MAX_STATUS} characters`);
      }
      return name;
    });
  }
  return status;
}

/** `triage` of a project: rules, each one property of the ticket and a workflow, a repo or both, and a default. */
function triageAt(value: unknown, where: string, { repos, tracker }: Pick<Project, 'repos'> & { tracker: JiraProject | undefined }, wrong: Wrong): TriageSettings {
  const settings: TriageSettings = { rules: [], default: DEFAULT_WORKFLOW };
  if (value === undefined) return settings;
  const top = objectAt(value, `${where}: \`triage\``, wrong);
  onlyKeys(top, ['rules', 'default'], `${where}: \`triage\``, wrong);
  const workflowAt = (name: unknown, key: string): string => {
    if (typeof name !== 'string' || !WORKFLOW_NAME.test(name)) {
      throw wrong(`${where}:`, `\`${key}\` is ${shown(name)}. It has to be the name of a workflow: letters, digits, \`.\`, \`_\` and \`-\`, without a path`);
    }
    return name;
  };
  const repoAt = (name: unknown, key: string): string => {
    if (tracker === undefined) throw wrong(`${where}:`, `\`${key}\` chooses the repo of a Jira ticket, and the project has no \`tracker\``);
    const repo = repos.find(other => typeof name === 'string' && sameName(other, name));
    if (repo === undefined) throw wrong(`${where}:`, `\`${key}\` is ${shown(name)}, which is no repo of this project. It has: ${repos.map(shown).join(', ')}`);
    return repo;
  };
  if (top.default !== undefined) settings.default = workflowAt(top.default, 'triage.default');
  if (top.rules === undefined) return settings;
  if (!Array.isArray(top.rules)) throw wrong(`${where}:`, '`triage.rules` has to be a list of rules, each with `when`, and `workflow` or `repo`');
  settings.rules = top.rules.map((entry: unknown, index: number) => {
    const key = `triage.rules[${index}]`;
    const given = objectAt(entry, `${where}: \`${key}\``, wrong);
    onlyKeys(given, ['when', 'repo', 'workflow'], `${where}: \`${key}\``, wrong);
    const rule: TriageRule = whenAt(given.when, `${key}.when`, where, tracker, wrong);
    if (given.workflow === undefined && given.repo === undefined) throw wrong(`${where}:`, `\`${key}\` chooses nothing: it has no \`${key}.workflow\` and no \`${key}.repo\``);
    if (given.workflow !== undefined) rule.workflow = workflowAt(given.workflow, `${key}.workflow`);
    if (given.repo !== undefined) rule.repo = repoAt(given.repo, `${key}.repo`);
    return rule;
  });
  return settings;
}

/** `when` of a rule: exactly one property. Those of Jira need a tracker, since no ticket on GitHub has them. */
function whenAt(value: unknown, key: string, where: string, tracker: JiraProject | undefined, wrong: Wrong): TriageRule {
  const when = objectAt(value, `${where}: \`${key}\``, wrong);
  const known = RULE_KINDS.map(kind => `\`${kind}\``).join(', ');
  const kinds = Object.keys(when);
  const other = kinds.find(kind => !(RULE_KINDS as readonly string[]).includes(kind));
  if (other !== undefined) throw wrong(`${where}:`, `\`${key}.${visible(other)}\` is no property the factory knows for a rule. It knows: ${known}`);
  const inJira = kinds.find(kind => kind !== 'label');
  if (inJira !== undefined && tracker === undefined) throw wrong(`${where}:`, `\`${key}.${inJira}\` is a property of Jira issues, and the project has no \`tracker\``);
  if (kinds.length !== 1) throw wrong(`${where}:`, `\`${key}\` ${kinds.length === 0 ? 'names no property' : `names ${kinds.map(shown).join(' and ')}`}. A rule has exactly one of: ${known}`);
  if (kinds[0] === 'jira_type') return { jiraType: nameAt(when.jira_type, `${where}:`, `\`${key}.jira_type\` is`, 'the name of an issue type in Jira', wrong) };
  if (kinds[0] === 'component') return { component: nameAt(when.component, `${where}:`, `\`${key}.component\` is`, 'the name of a component in Jira', wrong) };
  return { label: labelAt(when.label ?? null, `${where}: \`${key}.label\``, '', wrong) };
}

/** `author`: a name and an email address, each on one line, as git takes them. */
function authorAt(value: unknown, wrong: Wrong): Author | undefined {
  if (value === undefined) return undefined;
  const top = objectAt(value, '`author`', wrong);
  onlyKeys(top, ['name', 'email'], '`author`', wrong);
  const text = (key: 'name' | 'email'): string => {
    const given = top[key];
    if (given === undefined) throw wrong(`\`author.${key}\``, `is missing. The author needs a name and an email address`);
    // Git ends a name at < and >, and a line break would start another header of the commit.
    if (typeof given !== 'string' || given.trim() === '' || given !== given.trim() || /[<>\p{C}]/u.test(given) || given.length > 200) {
      throw wrong(`\`author.${key}\``, `is ${shown(given)}. It has to be text on one line, without < or >, and without white space at its ends`);
    }
    return given;
  };
  const name = text('name');
  const email = text('email');
  if (!EMAIL.test(email)) throw wrong('`author.email`', `is ${shown(email)}, which is no email address`);
  return { name, email };
}

function objectAt(value: unknown, where: string, wrong: Wrong): Record<string, any> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw wrong(where, 'has to be a map of keys and values');
  return value as Record<string, any>;
}

function onlyKeys(value: Record<string, unknown>, known: readonly string[], where: string, wrong: Wrong): void {
  const other = Object.keys(value).find(key => !known.includes(key));
  if (other !== undefined) throw wrong(where, `has the key ${shown(other)}, which the factory does not know. It knows: ${known.map(key => `\`${key}\``).join(', ')}`);
}

/** The name of something in Jira. `what` says which key holds it. */
function nameAt(value: unknown, where: string, what: string, means: string, wrong: Wrong): string {
  if (typeof value !== 'string' || value === '' || value !== value.trim() || value.length > MAX_NAME || /\p{Cc}/u.test(value)) {
    throw wrong(where, `${what} ${shown(value)}. It has to be ${means}, on one line, at most ${MAX_NAME} characters, without white space at its ends`);
  }
  return value;
}

function labelAt(value: unknown, where: string, fallback: string, wrong: Wrong): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_LABEL || value !== value.trim()) {
    throw wrong(where, `is ${shown(value)}. It has to be the name of a label, at most ${MAX_LABEL} characters, without white space at its ends`);
  }
  return value;
}

/** A value from the file in a message, made safe to show. */
function shown(value: unknown): string {
  return `\`${visible(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value))}\``;
}
