import { existsSync, readFileSync, statSync } from 'node:fs';
import type { Author } from '../git.ts';
import { visible } from '../visible.ts';
import { checkedRepo } from '../worktree/names.ts';

// The developer's own settings on this machine: docs/configuration.md. The factory only reads the file. A repo has no
// say in it. What the poller needs, the limits of the circuit breaker, and what runs get. Another key is refused, so that a later
// version can add one without an old file meaning something else.

export type TriggerMode = 'label+assignee' | 'label';

export interface Project {
  /** Such as `github.com/acme/webshop`. */
  repo: string;
  /** GitHub logins of the people who can start work, besides the developer. */
  people: string[];
  /** Per moment, the status names to look for, the first that fits winning. An empty list: that moment is off. */
  status: StatusNames;
  /** How triage chooses a workflow in this project: docs/triage.md. */
  triage: TriageSettings;
}

/** A project's rules for the choice of a workflow, and its default: docs/triage.md. */
export interface TriageSettings {
  /** In order: the first whose label the ticket carries, added by someone who can start work, wins. */
  rules: { label: string; workflow: string }[];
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

export interface MachineConfig {
  projects: Project[];
  trigger: { label: string; mode: TriggerMode };
  labels: { approved: string };
  /** Seconds between two passes. */
  interval: number;
  limits: Limits;
  /** How many runs may be active at a time on this machine, for all tickets together. */
  parallel: number;
  /** Whose name the commits of runs get. Without one, no step commits. */
  author: Author | undefined;
}

/** What a run reads from the file at its start. */
export interface RunSettings {
  limits: Limits;
  parallel: number;
  author: Author | undefined;
}

export const DEFAULTS = { label: 'wozka', mode: 'label+assignee' as TriggerMode, approved: 'approved', interval: 30 };
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({ runs: Object.freeze({ hour: 5, day: 20 }), comments: Object.freeze({ hour: 10, day: 40 }) });
export const DEFAULT_PARALLEL = 5;
const MIN_INTERVAL = 10;
/** GitHub allows no longer name for a label. */
const MAX_LABEL = 50;

/** The smallest file that works, with made-up values. docs/configuration.md shows the same. */
export const EXAMPLE = `projects:
  - repo: github.com/acme/webshop
    people: [rui-acme]   # optional: who else can start work there, by GitHub login
`;

/** A mistake in the file. The message names the key and where it is. */
export class ConfigError extends Error {}

/** What GitHub allows in a login. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Reads and checks the file. Throws a `ConfigError` for anything it does not know, and refuses a file others can change. */
export function readMachineConfig(path: string): MachineConfig {
  if (!existsSync(path)) {
    throw new ConfigError(`There is no machine configuration. Write ${path}, for example:\n\n${EXAMPLE}\nSee docs/configuration.md.`);
  }
  const { mode, uid } = statSync(path);
  if (typeof process.getuid === 'function' && uid !== process.getuid()) throw new ConfigError(`${path} belongs to another account, so it was not read`);
  if ((mode & 0o022) !== 0) throw new ConfigError(`${path} can be changed by other accounts, so it was not read. Fix it with: chmod go-w ${path}`);
  let content: unknown;
  try {
    content = Bun.YAML.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${path} is no YAML that can be read: ${visible((error as Error).message)}`);
  }
  return checkConfig(content, path);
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

/** The same for the start of a run: the limits, `parallel` and `author`, read again at each call. */
export function readRunSettings(path: string): RunSettings {
  if (!existsSync(path)) return { limits: copyOf(DEFAULT_LIMITS), parallel: DEFAULT_PARALLEL, author: undefined };
  const { limits, parallel, author } = readMachineConfig(path);
  return { limits, parallel, author };
}

/**
 * The status names of the project of a repo, read again at each call so that a change counts from the next move.
 * Without a file, or for a repo that is no project of the file, the defaults. A file with a mistake throws, as for `wozka watch`.
 */
export function readStatusNames(path: string, repo: string): StatusNames {
  if (!existsSync(path)) return defaultStatus();
  const project = readMachineConfig(path).projects.find(other => other.repo.toLowerCase() === repo.toLowerCase());
  return project?.status ?? defaultStatus();
}

/**
 * The triage settings of the project of a repo, read again at each call so that a change counts from the next triage.
 * Without a file, or for a repo that is no project of the file, the defaults. A file with a mistake throws.
 */
export function readTriage(path: string, repo: string): TriageSettings {
  if (!existsSync(path)) return { rules: [], default: DEFAULT_WORKFLOW };
  const project = readMachineConfig(path).projects.find(other => other.repo.toLowerCase() === repo.toLowerCase());
  return project?.triage ?? { rules: [], default: DEFAULT_WORKFLOW };
}

const defaultStatus = (): StatusNames => ({ started: [...DEFAULT_STATUS.started], review: [...DEFAULT_STATUS.review] });

const copyOf = ({ runs, comments }: Limits): Limits => ({ runs: { ...runs }, comments: { ...comments } });

/** The same check for content that was read already. */
export function checkConfig(content: unknown, path = 'The machine configuration'): MachineConfig {
  const wrong = (where: string, what: string) => new ConfigError(`${path}: ${where} ${what}`);
  const top = objectAt(content, 'The file', wrong);
  onlyKeys(top, ['projects', 'trigger', 'labels', 'interval', 'limits', 'parallel', 'author'], 'The file', wrong);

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
  if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < MIN_INTERVAL) {
    throw wrong('`interval`', `is ${shown(interval)}. It has to be a whole number of seconds, at least ${MIN_INTERVAL}`);
  }

  const limits = limitsAt(top.limits, wrong);

  const parallel = top.parallel ?? DEFAULT_PARALLEL;
  if (typeof parallel !== 'number' || !Number.isSafeInteger(parallel) || parallel < 1) {
    throw wrong('`parallel`', `is ${shown(parallel)}. It has to be a whole number of runs, at least 1`);
  }
  const author = authorAt(top.author, wrong);

  if (!Array.isArray(top.projects) || top.projects.length === 0) throw wrong('`projects`', 'has to be a list with at least one project');
  const projects: Project[] = [];
  top.projects.forEach((entry: unknown, index: number) => {
    const project = objectAt(entry, `Project ${index + 1}`, wrong);
    const repoText = project.repo;
    const where = typeof repoText === 'string' ? `The project ${visible(repoText)}` : `Project ${index + 1}`;
    onlyKeys(project, ['repo', 'people', 'status', 'triage'], where, wrong);
    if (typeof repoText !== 'string') throw wrong(where, 'has no `repo`, such as github.com/acme/webshop');
    let repo: string;
    try {
      repo = checkedRepo(repoText);
    } catch (error) {
      throw wrong(`${where}:`, (error as Error).message);
    }
    if (projects.some(other => other.repo.toLowerCase() === repo.toLowerCase())) throw wrong(where, 'is there twice');
    const people = project.people ?? [];
    if (!Array.isArray(people)) throw wrong(`${where}:`, '`people` has to be a list of GitHub logins');
    const logins: string[] = [];
    for (const person of people) {
      if (typeof person === 'string' && person.includes('@')) {
        throw wrong(`${where}:`, `\`people\` holds ${shown(person)}. GitHub cannot look up an email address: write that person's GitHub login`);
      }
      if (typeof person !== 'string' || !LOGIN.test(person)) throw wrong(`${where}:`, `\`people\` holds ${shown(person)}, which is no GitHub login`);
      if (!logins.some(other => other.toLowerCase() === person.toLowerCase())) logins.push(person);
    }
    projects.push({ repo, people: logins, status: statusAt(project.status, where, wrong), triage: triageAt(project.triage, where, wrong) });
  });
  return { projects, trigger: { label, mode }, labels: { approved }, interval, limits, parallel, author };
}

type Wrong = (where: string, what: string) => ConfigError;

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

/** `triage` of a project: rules, each one label and one workflow, and a default. */
function triageAt(value: unknown, where: string, wrong: Wrong): TriageSettings {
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
  if (top.default !== undefined) settings.default = workflowAt(top.default, 'triage.default');
  if (top.rules === undefined) return settings;
  if (!Array.isArray(top.rules)) throw wrong(`${where}:`, '`triage.rules` has to be a list of rules, each with `when` and `workflow`');
  top.rules.forEach((entry: unknown, index: number) => {
    const key = `triage.rules[${index}]`;
    const rule = objectAt(entry, `${where}: \`${key}\``, wrong);
    onlyKeys(rule, ['when', 'workflow'], `${where}: \`${key}\``, wrong);
    const when = objectAt(rule.when, `${where}: \`${key}.when\``, wrong);
    const other = Object.keys(when).find(kind => kind !== 'label');
    if (other !== undefined) throw wrong(`${where}:`, `\`${key}.when.${visible(other)}\` is no property the factory knows for a rule. It knows: \`label\``);
    if (when.label === undefined) throw wrong(`${where}:`, `\`${key}.when\` has no \`label\``);
    const label = labelAt(when.label, `${where}: \`${key}.when.label\``, '', wrong);
    settings.rules.push({ label, workflow: workflowAt(rule.workflow, `${key}.workflow`) });
  });
  return settings;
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
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw wrong('`author.email`', `is ${shown(email)}, which is no email address`);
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
