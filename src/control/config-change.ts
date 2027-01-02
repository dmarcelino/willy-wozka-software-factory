import { chmodSync, closeSync, existsSync, fsyncSync, fstatSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Content, copyOf, editText, isMap, lineDifference } from '../config/edit.ts';
import { type Form, isSecurity, type Setting, settingNamed, SETTINGS } from '../config/keys.ts';
import { assertOwnFile, checkConfig, ConfigError, DEFAULT_STATUS, type ListedPerson, type MachineConfig, parseConfig, type Project, reposIn } from '../config/machine.ts';
import { look } from '../ci/read.ts';
import { addedLines, onlyReadLine, projectNameOf } from '../ci/said.ts';
import { GitHub, GitHubError } from '../github/api.ts';
import { credentialStore } from '../credentials/store.ts';
import { storedTokens } from '../github/token.ts';
import { Jira } from '../jira/api.ts';
import type { JiraOptions } from '../jira/connect.ts';
import { findPerson } from '../jira/people.ts';
import { storedJiraTokens } from '../jira/token.ts';
import type { Layout } from '../layout.ts';
import { waitForLock } from '../lock.ts';
import { Told } from '../told.ts';
import { visible, visibleName } from '../visible.ts';
import { appendChange, noteOutsideChange, sha256 } from './config-log.ts';
import type { Source } from './source.ts';

// Changes `config.yaml`: docs/configuration.md and design decision D7 of mcp-server-and-commands. A change is worked out
// first, from the bytes that are there, and shown. It is written only when the file still has those bytes.

export const ACTIONS = ['set', 'add', 'remove'] as const;
export type ConfigAction = (typeof ACTIONS)[number];

/** A change as it was asked for. `value` is text as on a command line. `project` is one of its repos, but no submodule, or the key of its Jira project. */
export interface ConfigChange {
  action: ConfigAction;
  key: string;
  value?: string | undefined;
  project?: string | undefined;
}

/** A person that a change adds, with the project it is for. */
export interface AddedPerson {
  person: ListedPerson;
  project: Project;
}

/** A change that was worked out and not written. */
export interface Plan {
  /** With its project by name, and a value in YAML written anew: no comment in it reaches the log or a request. */
  change: ConfigChange;
  setting: Setting;
  /** Whether it waits for the developer's `yes`. */
  security: boolean;
  /** What the file held. Undefined when there is none. */
  before: string | undefined;
  after: string;
  /** What the file then means. */
  config: MachineConfig;
  added: AddedPerson[];
  /** The repos, also as submodules, that no project had before. */
  addedRepos: string[];
}

/** Longer values are refused: nothing in the file needs one. */
const MAX_VALUE = 2_000;

const place = (path: string): Told => new Told(`${path} is a link, so the factory does not write it. Edit the file it leads to by hand.`);

function assertNoLink(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw place(path);
}

/** The text of the file, or undefined when there is none. Refuses a link and a file that others can change. */
function textOf(path: string): string | undefined {
  assertNoLink(path);
  if (!existsSync(path)) return undefined;
  assertOwnFile(path);
  const bytes = readFileSync(path);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) throw new ConfigError(`${path} is not text in UTF-8, so it was not changed`);
  return text;
}

/**
 * Works out what a change makes of the file, and changes nothing. Undefined when the setting has that value already.
 * Throws what `wozka watch` would say of the result, and refuses a key it does not know. Only tests take other settings.
 */
export function planChange(path: string, change: ConfigChange, settings: readonly Setting[] = SETTINGS): Plan | undefined {
  const { action, key, value } = change;
  const named = settingNamed(key, settings);
  if (named === undefined) throw new Told(`There is no setting \`${visibleName(key)}\` that can be changed. See: wozka config --help`);
  const { setting } = named;
  if (value !== undefined && value.length > MAX_VALUE) throw new Told(`The value is longer than ${MAX_VALUE} characters, so nothing was changed`);
  if (action === 'add' && setting.list !== true) throw new Told(`\`${visibleName(key)}\` holds no list, so nothing can be added. Use: wozka config set`);
  if (action === 'remove' && value !== undefined && setting.list !== true) throw new Told(`\`${visibleName(key)}\` holds no list. Remove it without a value: it then has its default`);
  if (action !== 'remove' && value === undefined) throw new Told(`A value is missing for \`${visibleName(key)}\``);

  const text = textOf(path);
  const content = text === undefined ? {} : (parseConfig(text, path) ?? {});
  if (!isMap(content)) throw new ConfigError(`${path}: The file has to be a map of keys and values`);

  const wanted = copyOf(content);
  const target = setting.ofProject === true ? projectOf(wanted, change) : wanted;
  const plain: ConfigChange = {
    action, key,
    ...(value !== undefined && { value: action === 'remove' ? value : asText(parsed(formOf(setting, action), value), value) }),
    ...(setting.ofProject === true && { project: namesOf(target)[0] ?? change.project }),
  };
  if (setting.ofProject !== true && change.project !== undefined) throw new Told(`\`${visibleName(key)}\` is no setting of a project, so leave --project out`);
  edit(target, named.path, setting, change, path);

  if (Bun.deepEquals(content, wanted)) {
    // Also a file that has a mistake elsewhere gets the message about it.
    if (text !== undefined) checkConfig(content, path);
    return undefined;
  }
  const after = checkConfig(wanted, path);
  const before = checked(content, path);
  // A value that is the default already says nothing new. Removing one that is written out does change the file.
  if (action !== 'remove' && before !== undefined && Bun.deepEquals(before, after)) return undefined;
  const made = text === undefined ? `${Bun.YAML.stringify(wanted, null, 2)!}\n` : editText(text, content, wanted);
  // The text is what `wozka watch` reads, so it counts and not the value it was made from.
  if (made === undefined || !Bun.deepEquals(checked(parseConfig(made, path), path), after)) {
    throw new Told(`${path} is written in a way in which the factory cannot make this change alone, so nothing was changed. Edit it by hand.`);
  }
  return { change: plain, setting, security: isSecurity(setting), before: text, after: made, config: after, added: addedPeople(before, after), addedRepos: addedRepos(before, after) };
}

/** The checked content, or undefined when it has a mistake: a change can be what removes it. */
function checked(content: unknown, path: string): MachineConfig | undefined {
  try {
    return checkConfig(content, path);
  } catch (error) {
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
}

/** The names by which `--project` can mean this entry, in lower case. The file can have a mistake, so nothing is taken for granted. */
function namesOf(entry: unknown): string[] {
  if (!isMap(entry)) return [];
  const { repo, repos, tracker } = entry;
  return [repo, ...(Array.isArray(repos) ? repos : []), isMap(tracker) ? tracker.project : undefined].filter(name => typeof name === 'string').map(name => name.toLowerCase());
}

/** The entry of `projects` that is meant: the named one, or the only one. */
function projectOf(content: Content, { key, project }: ConfigChange): Content {
  const entries = Array.isArray(content.projects) ? (content.projects as unknown[]).filter(isMap) : [];
  const list = entries.map(entry => `  ${visibleName(namesOf(entry)[0] ?? 'a project without a repo')}`).join('\n');
  if (entries.length === 0) throw new Told('No project is configured yet. Add one first, such as: wozka config add projects "{ repo: github.com/acme/webshop }"');
  if (project === undefined) {
    if (entries.length === 1) return entries[0]!;
    throw new Told(`\`${visibleName(key)}\` is a setting of a project, and more than one is configured. Name one with --project:\n${list}`);
  }
  const found = entries.filter(entry => namesOf(entry).includes(project.toLowerCase()));
  if (found.length === 1) return found[0]!;
  throw new Told(`${found.length === 0 ? 'No project' : 'More than one project'} is called ${visibleName(project)}. ${found.length === 0 ? 'These are configured' : 'Name one by a repo'}:\n${list}`);
}

const NUMBER = /^-?\d+(?:\.\d+)?$/;

/** The value that the text on the command line stands for. What does not fit stays text, and `checkConfig` refuses it by its key. */
function parsed(form: Form, text: string): unknown {
  if (form === 'number') return NUMBER.test(text.trim()) ? Number(text) : text;
  if (form === 'boolean') return text === 'true' ? true : text === 'false' ? false : text;
  if (form === 'text' || (form === 'text-or-yaml' && !/^\s*[[{]/.test(text))) return text;
  let value: unknown;
  try {
    value = Bun.YAML.parse(text);
  } catch {
    throw new Told(`The value is no YAML that can be read. Write a map like { repo: github.com/acme/webshop }, or a list like [one, two]`);
  }
  assertPlain(value);
  return value;
}

/** What one value of a list is taken for: a name as it is, unless the list holds maps only. */
const formOf = ({ form }: Setting, action: ConfigAction): Form => (action === 'add' && form !== 'yaml' ? 'text-or-yaml' : form);

/** The value as one line of text that stands for the same. A person with a login only is the login. */
function asText(value: unknown, text: string): string {
  if (isMap(value) && typeof value.github === 'string' && Object.keys(value).length === 1) return value.github;
  if (typeof value !== 'object' || value === null) return typeof value === 'string' && value !== text ? JSON.stringify(value) : value === null ? 'null' : typeof value === 'string' ? text : String(value);
  const written = JSON.stringify(value);
  if (!Bun.deepEquals(Bun.YAML.parse(written), value)) throw new Told('The value has a part that cannot be written as text. Edit config.yaml by hand');
  return written;
}

/** Refuses a value that names a part of itself again: a short text could then stand for more than any machine can hold. */
function assertPlain(value: unknown, seen = new Set<unknown>()): void {
  if (typeof value !== 'object' || value === null) return;
  if (seen.has(value)) throw new Told('The value has an anchor or an alias. Write it out');
  seen.add(value);
  for (const its of Object.values(value)) assertPlain(its, seen);
}

function edit(root: Content, path: readonly string[], setting: Setting, { action, value: text }: ConfigChange, file: string): void {
  const parents: Content[] = [root];
  for (const part of path.slice(0, -1)) {
    const next = parents.at(-1)![part] ?? {};
    if (!isMap(next)) throw new ConfigError(`${file}: \`${visibleName(part)}\` has to be a map of keys and values`);
    if (action !== 'remove') parents.at(-1)![part] = next;
    parents.push(next);
  }
  const holder = parents.at(-1)!;
  // The name of a site is the same in any case, and so is a login on GitHub.
  const last = setting.key === 'jira.<site>' || setting.key === 'apps.<owner>' ? (Object.keys(holder).find(name => name.toLowerCase() === path.at(-1)!.toLowerCase()) ?? path.at(-1)!) : path.at(-1)!;
  const now = Object.hasOwn(holder, last) ? holder[last] : undefined;

  if (action === 'set') {
    const value = parsed(setting.form, text!);
    put(holder, last, setting.key === 'jira.<site>' ? { email: value } : value);
    return;
  }
  if (action === 'add') {
    const value = parsed(formOf(setting, 'add'), text!);
    if (Array.isArray(value)) throw new Told('One value is added at a time');
    const list = listOf(now, setting);
    if (positionOf(list, setting, value) < 0) put(holder, last, [...list, value]);
    return;
  }
  // Status names have a default, and one of those can be removed too.
  if (now === undefined && (text === undefined || listOf(now, setting).length === 0)) return;
  if (text === undefined) {
    delete holder[last];
    // A map that this left empty says nothing any more.
    for (let index = parents.length - 1; index > 0; index--) if (Object.keys(parents[index]!).length === 0) delete parents[index - 1]![path[index - 1]!];
    return;
  }
  const list = listOf(now, setting);
  const at = removedAt(list, setting, text);
  if (at < 0) return;
  put(holder, last, list.toSpliced(at, 1));
  // A map that was not in the file is there now, for what is left of a default.
  for (const [index, part] of path.slice(0, -1).entries()) parents[index]![part] = parents[index + 1]!;
}

/** Also a name like `__proto__` becomes a key, which `checkConfig` then refuses. */
const put = (holder: Content, key: string, value: unknown): void => void Object.defineProperty(holder, key, { value, enumerable: true, configurable: true, writable: true });

/** The list as it counts now: one name alone is a list of one, and status names have a default. */
function listOf(now: unknown, { key }: Setting): unknown[] {
  if (now === undefined) return key === 'status.started' ? [...DEFAULT_STATUS.started] : key === 'status.review' ? [...DEFAULT_STATUS.review] : [];
  return Array.isArray(now) ? now : [now];
}

const loginOf = (person: unknown): string => String(isMap(person) ? person.github : person).toLowerCase();

/** Where a value that is to be added is already, or -1. */
function positionOf(list: readonly unknown[], { key }: Setting, value: unknown): number {
  if (key === 'repos' || key === 'submodules') return list.findIndex(repo => String(repo).toLowerCase() === String(value).toLowerCase());
  return list.findIndex(other => Bun.deepEquals(other, value));
}

/** Where the entry is that `remove` names: a person by login, a project by its name, a rule by its position from 1, anything else by itself. */
function removedAt(list: readonly unknown[], { key }: Setting, text: string): number {
  if (key === 'people') return list.findIndex(person => loginOf(person) === text.toLowerCase());
  if (key === 'projects') {
    const found = list.flatMap((entry, index) => (namesOf(entry).includes(text.toLowerCase()) ? [index] : []));
    if (found.length > 1) throw new Told(`More than one project is called ${visibleName(text)}. Name one by a repo`);
    return found[0] ?? -1;
  }
  if (key === 'triage.rules') {
    if (!/^[1-9]\d{0,3}$/.test(text)) throw new Told('A rule is removed by its position in the list, from 1');
    if (Number(text) > list.length) throw new Told(`There ${list.length === 1 ? 'is 1 rule' : `are ${list.length} rules`}, so there is none at position ${text}`);
    return Number(text) - 1;
  }
  return list.findIndex(other => String(other).toLowerCase() === text.toLowerCase());
}

/** With the site for a person named there: at another site the same address is another account. */
const personKey = ({ github, email, jira }: ListedPerson, { tracker }: Project): string => JSON.stringify([github.toLowerCase(), ...(email === undefined && jira === undefined ? [] : [email?.toLowerCase(), jira, tracker?.site])]);

function addedRepos(before: MachineConfig | undefined, after: MachineConfig): string[] {
  const known = new Set((before?.projects ?? []).flatMap(reposIn).map(repo => repo.toLowerCase()));
  return after.projects.flatMap(reposIn).filter(repo => !known.has(repo.toLowerCase()));
}

/** The people who can start work in a project after a change and could not before, or are somebody else in Jira now. */
function addedPeople(before: MachineConfig | undefined, after: MachineConfig): AddedPerson[] {
  return after.projects.flatMap(project => {
    const was = before?.projects.filter(({ repos }) => repos.some(repo => project.repos.some(other => other.toLowerCase() === repo.toLowerCase()))) ?? [];
    const known = new Set(was.flatMap(project => project.people.map(person => personKey(person, project))));
    return project.people.filter(person => !known.has(personKey(person, project))).map(person => ({ person, project }));
  });
}

/** What a lookup needs. Only tests take another place for the tokens, and other servers. */
export interface LookUpOptions extends Omit<JiraOptions, 'layout'> {
  layout: Pick<Layout, 'credentials'>;
  tokens?: ((repo: string) => Promise<string | undefined>) | undefined;
  address?: string | undefined;
}

/**
 * Looks up each person that the change adds, as `wozka watch` does at its start, and returns a line for each. Throws when
 * one is not found or cannot be looked up, with what to do about it: then nothing is asked and nothing is changed.
 */
export async function lookUpPeople({ added, config }: Pick<Plan, 'added' | 'config'>, options: LookUpOptions): Promise<string[]> {
  const store = credentialStore(options.layout);
  const { tokens = storedTokens(store), address, signal, jiraTokens = storedJiraTokens(store), jiraAddress } = options;
  const lines: string[] = [];
  for (const { person, project } of added) {
    const login = person.github;
    const account = await new GitHub({ repo: project.repos[0]!, tokens, address, signal }).account(login);
    if (account === undefined) throw new Told(`GitHub knows no login ${visibleName(login)}, so nothing was changed.`);
    const { tracker } = project;
    const named = person.email !== undefined || person.jira !== undefined;
    const inJira = tracker === undefined || !named ? undefined : await findPerson(new Jira({ site: tracker.site, email: config.jira[tracker.site]!.email, tokens: jiraTokens, signal, address: jiraAddress }), person);
    const jira = inJira === undefined ? '' : `. In Jira, on ${tracker!.site}: "${visibleName(inJira.name)}", id ${visibleName(inJira.id)}`;
    lines.push(`${visibleName(account.login)} is on GitHub with the id ${account.id}${account.bot ? ', and is a bot' : ''}${jira}`);
  }
  return lines;
}

/**
 * What the CI of each repo that the change adds gives to code that nobody read, as `wozka watch` finds it. A repo that cannot be read is
 * said to be not checked, and keeps nothing from being changed. Of a submodule that tickets only read, as `checkRepos` in
 * src/work/submodules.ts decides it, no run waits for what is found.
 */
export async function lookAtCi({ addedRepos, config }: Pick<Plan, 'addedRepos' | 'config'>, options: LookUpOptions): Promise<string[]> {
  const { tokens = storedTokens(credentialStore(options.layout)), address, signal } = options;
  const gitHubOf = (repo: string) => new GitHub({ repo, tokens, address, signal });
  /** A token that cannot be used is an error of the same kind as in a call of GitHub. */
  const hasToken = async (repo: string): Promise<boolean> => {
    try {
      return (await tokens(repo)) !== undefined;
    } catch (error) {
      throw new GitHubError((error as Error).message, undefined, false);
    }
  };
  const lines: string[] = [];
  for (const repo of addedRepos) {
    const superproject = projectNameOf(config, repo);
    const isSubmodule = superproject !== repo;
    try {
      if (isSubmodule && !(await hasToken(repo))) {
        lines.push(`${repo}: what its CI gives to code that nobody read was not checked. It has no token, so nothing is pushed there. Once it has one and tickets can change it, \`wozka watch\` checks it at its start.`);
        continue;
      }
      const found = await look(gitHubOf(repo), repo);
      const isOnlyRead = isSubmodule && (await gitHubOf(repo).isPublic()) && !(await gitHubOf(superproject).isPublic());
      lines.push(...(isOnlyRead ? [onlyReadLine(repo, superproject, found)] : addedLines(config, repo, found)));
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      lines.push(`${repo}: what its CI gives to code that nobody read was not checked. \`wozka watch\` checks it at its start. ${error.message}`);
    }
  }
  return lines;
}

/** The difference that a plan makes, by line, safe to show. */
export const differenceOf = ({ before, after }: Pick<Plan, 'before' | 'after'>): string[] => lineDifference(before ?? '', after).map(visible);

/** The moments at which a test can end the process. */
export type WriteStep = 'locked' | 'previous' | 'written' | 'renamed' | 'logged';

export interface ApplyOptions {
  layout: Pick<Layout, 'config' | 'configLock' | 'configPrevious' | 'configLog'>;
  source: Source;
  /** The id of the request that the developer confirmed. */
  request?: string | undefined;
  onStep?: ((step: WriteStep) => void) | undefined;
}

/**
 * Writes a plan, when the file still holds what the plan was made from. At each moment the file is the old one or the new
 * one. The entry in the log comes last: killed before it, the next look finds a change from outside.
 */
export async function applyPlan({ change, before, after }: Pick<Plan, 'change' | 'before' | 'after'>, { layout, source, request, onStep }: ApplyOptions): Promise<void> {
  const { config, configLock, configPrevious } = layout;
  const unlock = await waitForLock(configLock, 'the machine configuration', 5_000);
  try {
    onStep?.('locked');
    if (textOf(config) !== before) throw new Told(`${config} was changed in the meantime, so nothing was written. Run the command again to see the change against the file as it is now.`);
    noteOutsideChange(layout);
    const mode = before === undefined ? 0o600 : lstatSync(config).mode & 0o777;
    if (before !== undefined) replaceFile(configPrevious, before, 0o600);
    onStep?.('previous');
    replaceFile(config, after, mode, () => onStep?.('written'));
    onStep?.('renamed');
    appendChange(layout, { source, request, change, before: before === undefined ? null : sha256(before), after: sha256(after) });
    onStep?.('logged');
  } finally {
    unlock();
  }
}

/** Puts a whole file in the place of another in one step, on the disk before it counts. */
function replaceFile(path: string, content: string, mode: number, written?: () => void): void {
  const next = `${path}.next`;
  // One left behind by a process that was killed, or a link that somebody put there.
  rmSync(next, { force: true });
  const file = openSync(next, 'wx', 0o600);
  try {
    // Not `writeSync`, which can store a part and say nothing. The size is compared too, before it counts.
    writeFileSync(file, content);
    fsyncSync(file);
    if (fstatSync(file).size !== Buffer.byteLength(content)) throw new Told(`${next} could not be written whole, so ${path} was not changed. Is the disk full?`);
  } finally {
    closeSync(file);
  }
  chmodSync(next, mode);
  written?.();
  renameSync(next, path);
  const folder = openSync(dirname(path), 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}
