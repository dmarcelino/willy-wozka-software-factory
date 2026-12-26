import { keyMistake } from '../config/double-keys.ts';
import { isMap } from '../config/edit.ts';
import { begins, bool, meets, NULL, OBJECT, type Situation, text, UNKNOWN, type Value } from './condition.ts';

// Whether the workflows of GitHub Actions give secrets to code of the factory's branches before a person agreed: design
// decisions 2 to 4 of gate-ci-secrets, and docs/github.md, "Secrets in CI". On texts alone, without a call. Doubt counts
// against a job: it is safe only when it is certain that it does not run, or that it waits for a person.

/** A file of `.github/workflows/`. Without a text it could not be read, and `problem` says why. */
export type WorkflowFile = { name: string; text: string } | { name: string; problem: string };

export interface Known {
  /** The base branch: the one that pull requests go to. */
  base: string;
  /** `owner/name`. */
  repo: string;
  /** The environments, in lower case, that have required reviewers. */
  reviewed: ReadonlySet<string>;
}

/** A job that would give secrets to code nobody read, or a file of which that cannot be told. */
export type Finding =
  | {
      file: string;
      job: string;
      /** `none`: it runs. `stays`: its condition asks for a label the pull request has, which a push does not take away. `unclear`: its condition cannot be judged. */
      why: 'none' | 'stays' | 'unclear';
      /** Its environment, which has no required reviewers as far as is known. */
      environment?: string | undefined;
    }
  | { file: string; problem: string };

/** What the branches of the factory begin with: src/worktree/names.ts. */
export const FACTORY_BRANCHES = 'wozka/';

/** The events that code of a branch can start, with the kinds of each that count when the workflow names none. */
const PULL_EVENTS: Readonly<Record<string, readonly string[]>> = {
  pull_request: ['opened', 'synchronize', 'reopened'],
  pull_request_target: ['opened', 'synchronize', 'reopened'],
  pull_request_review: ['submitted', 'edited', 'dismissed'],
  pull_request_review_comment: ['created', 'edited', 'deleted'],
};

/** The events of a deployment. A host makes one for each branch that is pushed, and the workflow runs on the commit that was deployed. */
const DEPLOYMENTS = ['deployment', 'deployment_status'];

interface Workflow {
  name: string;
  on: Record<string, unknown>;
  env: unknown;
  permissions: unknown;
  jobs: Record<string, Record<string, unknown>>;
}

/** The jobs that use secrets and that nothing keeps from running for a branch of the factory, in the order of the files. */
export function judge(files: readonly WorkflowFile[], known: Known): Finding[] {
  return files.flatMap((file): Finding[] => {
    const workflow = workflowOf(file);
    return 'problem' in workflow ? [{ file: file.name, problem: workflow.problem }] : judgeWorkflow(workflow, known);
  });
}

/** The environments that the jobs name, each once: whether they have required reviewers decides. */
export function environmentsOf(files: readonly WorkflowFile[]): string[] {
  const found = files.flatMap(file => {
    const workflow = workflowOf(file);
    return 'problem' in workflow ? [] : Object.values(workflow.jobs).flatMap(job => environmentOf(job) ?? []);
  });
  return [...new Map(found.map(name => [name.toLowerCase(), name])).values()];
}

function workflowOf(file: WorkflowFile): Workflow | { problem: string } {
  if ('problem' in file) return file;
  let content: unknown;
  try {
    content = Bun.YAML.parse(file.text);
  } catch {
    return { problem: 'it is no YAML that can be read' };
  }
  if (!isMap(content)) return { problem: 'it is no workflow' };
  // The parser keeps the last of two equal keys. That the check cannot tell is no sign of one: many ordinary scripts do that.
  const mistake = keyMistake(file.text, content);
  if (mistake !== undefined && 'key' in mistake) return { problem: 'it holds a key twice' };
  const { on, env, permissions, jobs } = content;
  const events = typeof on === 'string' ? { [on]: null } : Array.isArray(on) && on.every(name => typeof name === 'string') ? Object.fromEntries(on.map(name => [name, null])) : on;
  if (!isMap(events)) return { problem: 'what starts it cannot be read' };
  if (!isMap(jobs) || !Object.values(jobs).every(isMap)) return { problem: 'its jobs cannot be read' };
  return { name: file.name, on: events, env, permissions, jobs: jobs as Workflow['jobs'] };
}

function judgeWorkflow(workflow: Workflow, known: Known): Finding[] {
  const { name, jobs } = workflow;
  const situations = situationsOf(workflow, known);
  if (situations.length === 0) return [];
  const ofAll = usesSecrets(workflow.env);
  const using = Object.entries(jobs).filter(([, job]) => ofAll || 'secrets' in job || usesSecrets(job) || mayAskForToken(job.permissions ?? workflow.permissions));
  if (using.length === 0) return [];
  /** Per job, whether it runs in one of the situations, and whether that is only possible. */
  const runs = new Map<string, 'yes' | 'unknown'>();
  for (const github of situations) {
    const kept = new Map<string, boolean>();
    const met = new Map<string, 'yes' | 'unknown'>();
    /** Whether the job certainly does not run by itself here. `path`: the jobs above it, against a circle. */
    const isKept = (id: string, path: readonly string[] = []): boolean => {
      const before = kept.get(id);
      if (before !== undefined) return before;
      const job = Object.hasOwn(jobs, id) ? jobs[id]! : undefined;
      if (job === undefined || path.includes(id)) return false;
      const skipped = needsOf(job).some(other => isKept(other, [...path, id]));
      const answer = meets(job.if, { github, skipped });
      if (answer !== 'no') met.set(id, answer);
      const environment = environmentOf(job);
      const waits = answer === 'no' || (environment !== undefined && known.reviewed.has(environment.toLowerCase()));
      kept.set(id, waits);
      return waits;
    };
    for (const [id] of using) if (!isKept(id) && runs.get(id) !== 'yes') runs.set(id, met.get(id) ?? 'unknown');
  }
  return using.flatMap(([id, job]): Finding[] => {
    const answer = runs.get(id);
    if (answer === undefined) return [];
    const stays = typeof job.if === 'string' && /pull_request\s*\.\s*labels/i.test(job.if);
    const environment = environmentOf(job);
    return [{ file: name, job: id, why: stays ? 'stays' : answer === 'yes' ? 'none' : 'unclear', ...(environment !== undefined && { environment }) }];
  });
}

const needsOf = ({ needs }: Record<string, unknown>): string[] => (Array.isArray(needs) ? needs : [needs]).filter(name => typeof name === 'string');

/** The environment of a job, when its name is written out. */
function environmentOf({ environment }: Record<string, unknown>): string | undefined {
  const name = isMap(environment) ? environment.name : environment;
  return typeof name === 'string' && name !== '' && !name.includes('${{') ? name : undefined;
}

/** `id-token: write` gets credentials of a cloud, with no secret that is stored. */
const mayAskForToken = (permissions: unknown): boolean => permissions === 'write-all' || (isMap(permissions) && permissions['id-token'] === 'write');

/** A name of the context `secrets` in an expression, and what follows it when that is `GITHUB_TOKEN`. */
const SECRETS = /(?<![\w.-])secrets(?![\w-])(\s*(?:\.\s*GITHUB_TOKEN(?![\w-])|\[\s*'GITHUB_TOKEN'\s*\]))?/gi;

/** Whether a text anywhere in it has an expression with a secret other than `GITHUB_TOKEN`. */
function usesSecrets(value: unknown): boolean {
  const seen = new Set<unknown>();
  const waiting = [value];
  while (waiting.length > 0) {
    const its = waiting.pop();
    if (typeof its === 'string') {
      if (expressionsIn(its).some(part => [...part.matchAll(SECRETS)].some(([, token]) => token === undefined))) return true;
    } else if (typeof its === 'object' && its !== null && !seen.has(its)) {
      seen.add(its);
      waiting.push(...Object.values(its));
    }
  }
  return false;
}

/** What stands in `${{ }}`. A closing mark in quotes is no end, and one that is missing leaves the rest of the text in. */
const expressionsIn = (its: string): string[] => [...its.matchAll(/\$\{\{((?:'[^']*'|[^'}]|\}(?!\}))*)(?:\}\}|('?[\s\S]*))/g)].map(([, inside, rest = '']) => inside! + rest);

/** The situations in which a push of the factory, or its pull request, starts the workflow: one for each kind of event. */
function situationsOf({ on }: Workflow, known: Known): Situation['github'][] {
  const found: Situation['github'][] = [];
  for (const [given, filter] of Object.entries(on)) {
    const event = given.toLowerCase();
    if (event === 'create' || (event === 'push' && pushStarts(filter))) found.push(situation(event, known, new Map()));
    // Made of a branch or of a commit: with a commit there is no branch to ask for. The rest is what the host says.
    if (DEPLOYMENTS.includes(event)) {
      const unsure = [['event.action', UNKNOWN], ['event.ref', UNKNOWN], ['ref_type', UNKNOWN]] as const;
      found.push(situation(event, known, new Map<string, Value>(unsure)), situation(event, known, new Map<string, Value>([...unsure, ['ref', text('')], ['ref_name', text('')]])));
    }
    const kinds = Object.hasOwn(PULL_EVENTS, event) ? PULL_EVENTS[event]! : undefined;
    if (kinds === undefined || !pullStarts(filter, known.base)) continue;
    const types = isMap(filter) ? filter.types : undefined;
    const wanted = types === undefined || types === null ? kinds : typeof types === 'string' ? [types] : types;
    if (Array.isArray(wanted) && wanted.every(type => typeof type === 'string')) found.push(...wanted.map(type => situation(event, known, new Map([['event.action', text(type)]]))));
    else found.push(situation(event, known, new Map([['event.action', UNKNOWN]])));
  }
  return found;
}

/** A label that no condition can name: GitHub refuses a control character in one. */
const NO_LABEL = '\u0001';

/** What is known of the context `github` for an event of the factory's branch or its pull request. */
function situation(event: string, { base, repo }: Known, more: ReadonlyMap<string, Value>): Situation['github'] {
  const branch = begins(FACTORY_BRANCHES);
  const values = new Map<string, Value>([
    ['event', OBJECT], ['event_name', text(event)], ['repository', text(repo)], ['repository_owner', text(repo.split('/')[0]!)],
    ['event.repository.full_name', text(repo)], ['event.repository.default_branch', text(base)], ['event.repository', OBJECT],
  ]);
  const isPull = Object.hasOwn(PULL_EVENTS, event);
  if (isPull) {
    const ofBase = event === 'pull_request_target';
    // Only two of the events have the names of the branches. The others have an empty text there.
    const named = event === 'pull_request' || ofBase;
    for (const [path, value] of [
      ['head_ref', named ? branch : text('')], ['base_ref', named ? text(base) : text('')],
      ['ref', ofBase ? text(`refs/heads/${base}`) : begins('refs/pull/')], ['ref_name', ofBase ? text(base) : UNKNOWN], ['ref_type', text('branch')],
      ['event.pull_request', OBJECT], ['event.pull_request.head.ref', branch], ['event.pull_request.base.ref', text(base)],
      ['event.pull_request.head.repo.full_name', text(repo)], ['event.pull_request.base.repo.full_name', text(repo)], ['event.pull_request.head.repo.fork', bool(false)],
      // The factory merges nothing. Once a person merged, they agreed.
      ['event.pull_request.merged', bool(false)],
    ] as const) values.set(path, value);
  } else {
    for (const [path, value] of [
      ['head_ref', text('')], ['base_ref', text('')], ['ref', begins(`refs/heads/${FACTORY_BRANCHES}`)], ['ref_name', branch], ['ref_type', text('branch')],
      ['event.ref', event === 'push' ? begins(`refs/heads/${FACTORY_BRANCHES}`) : branch],
    ] as const) values.set(path, value);
  }
  for (const [path, value] of more) values.set(path, value);
  const action = values.get('event.action');
  // The label that was added is one that the condition does not name: it is met only when any label would do. One that was
  // taken off can be the one it names, and that is no approval.
  const label = action?.kind === 'text' ? action.text.toLowerCase() : undefined;
  const ofLabel = label === 'labeled' ? 'added' : label === 'unlabeled' || label === undefined ? 'any' : 'none';
  return path => {
    const value = values.get(path);
    if (value !== undefined) return value;
    if (path === 'event.action') return NULL;
    if (path === 'event.label' || path.startsWith('event.label.')) return !isPull || ofLabel === 'none' ? NULL : ofLabel === 'any' ? UNKNOWN : path === 'event.label' ? OBJECT : path === 'event.label.name' ? text(NO_LABEL) : UNKNOWN;
    if (!isPull && (path === 'event.pull_request' || path.startsWith('event.pull_request.'))) return NULL;
    return UNKNOWN;
  };
}

/** The names in a filter. Undefined when there is none, and `null` for one that cannot be read. */
function patternsOf(filter: unknown, key: string): string[] | undefined | null {
  if (!isMap(filter) || !Object.hasOwn(filter, key)) return undefined;
  const given = filter[key];
  const list = Array.isArray(given) ? given : [given];
  return list.every(pattern => typeof pattern === 'string') ? list : null;
}

/** A pattern that takes names away again. GitHub asks for one without `!` beside it, so a list of these alone says nothing. */
const isTaken = (pattern: string): boolean => pattern.startsWith('!');

/** Whether a push to a branch of the factory passes the filters of `push`. Those for paths are not looked at: it can change any file. */
export function pushStarts(filter: unknown): boolean {
  const [only, not] = [patternsOf(filter, 'branches'), patternsOf(filter, 'branches-ignore')];
  if (only === undefined && not === undefined) return patternsOf(filter, 'tags') === undefined && patternsOf(filter, 'tags-ignore') === undefined;
  if (Array.isArray(only)) return only.every(isTaken) || only.some(canMatchOurs);
  return !(Array.isArray(not) && !not.some(isTaken) && not.some(pattern => pattern === `${FACTORY_BRANCHES}**` || pattern === '**' || pattern === '*/**'));
}

/** The same for a pull request into the base branch. */
export function pullStarts(filter: unknown, base: string): boolean {
  const [only, not] = [patternsOf(filter, 'branches'), patternsOf(filter, 'branches-ignore')];
  if (Array.isArray(only)) return only.every(isTaken) || only.some(pattern => canMatch(pattern, base));
  return !(Array.isArray(not) && !not.some(isTaken) && not.some(pattern => pattern === base || pattern === '**' || (pattern === '*' && !base.includes('/'))));
}

/** The start of a pattern that stands for itself. `?` and `+` say something of the character before them. */
function startOf(pattern: string): { start: string; whole: boolean } {
  const at = pattern.search(/[*?+[\]\\]/);
  return at < 0 ? { start: pattern, whole: true } : { start: pattern.slice(0, /[?+]/.test(pattern[at]!) ? Math.max(at - 1, 0) : at), whole: false };
}

/** Whether a pattern without one of these can match a name with a slash: a single `*` does not. */
const hasSlash = (pattern: string): boolean => /\/|\*\*|\[/.test(pattern);

/** Whether a pattern can match some branch of the factory. What a later one with `!` takes away is not looked at. */
function canMatchOurs(pattern: string): boolean {
  if (isTaken(pattern)) return false;
  const { start, whole } = startOf(pattern);
  if (whole) return start.startsWith(FACTORY_BRANCHES);
  return hasSlash(pattern) && (start.startsWith(FACTORY_BRANCHES) || FACTORY_BRANCHES.startsWith(start));
}

function canMatch(pattern: string, name: string): boolean {
  if (isTaken(pattern)) return false;
  const { start, whole } = startOf(pattern);
  return whole ? start === name : name.startsWith(start) && (!name.includes('/') || hasSlash(pattern));
}
