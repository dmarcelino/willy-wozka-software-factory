import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Agent, AGENTS } from '../agents.ts';
import type { Layout } from '../layout.ts';
import { visibleName } from '../visible.ts';
import { BUILT_IN } from './built-in.ts';
import { TRIAGE_WORKFLOW } from './engine.ts';

// Which workflows a run may use: docs/engine.md. The engine writes them into one folder per run, and checks the one it
// starts and every child workflow against the list below before a run.

/**
 * The workflow format the lists below were read from: `packages/workflows/src/schemas/` of this Archon commit
 * (`dag-node.ts`, `dag-node-base.ts`, `exec-node.ts`, `workflow.ts`). Read them again when `pins.json` names another
 * commit: docs/testing.md.
 */
export const FORMAT_COMMIT = '3ff489a92c783f4fe9858537c7610b59b6e953b9';

/** Every kind of step of that format, each chosen by the one key of its name. */
export const ARCHON_STEP_KINDS = ['command', 'prompt', 'bash', 'script', 'loop', 'loop_group', 'approval', 'wait', 'cancel', 'include', 'workflow'] as const;

/** The keys that every kind of step of that format shares. `mcp` is one: a path, or `{ path, optional }`. */
export const ARCHON_STEP_KEYS = [
  'id', 'description', 'display', 'depends_on', 'when', 'trigger_rule', 'model', 'provider', 'context', 'output_format', 'allowed_tools',
  'denied_tools', 'idle_timeout', 'retry', 'hooks', 'mcp', 'skills', 'plugins', 'agents', 'tools', 'pi', 'effort', 'maxBudgetUsd',
  'systemPrompt', 'fallbackModel', 'settingSources', 'betas', 'sandbox', 'always_run', 'mutates_checkout', 'persist_session', 'output_type',
  'asks',
] as const;

/** The keys that only some kinds of step of that format have, besides the one that chooses the kind. */
export const ARCHON_KIND_KEYS = ['with', 'input', 'isolation', 'fan_out', 'timeout', 'on_timeout', 'runtime', 'deps'] as const;

/** The keys of a whole workflow of that format. */
export const ARCHON_WORKFLOW_KEYS = [
  'name', 'description', 'provider', 'model', 'webSearchMode', 'effort', 'fallbackModel', 'betas', 'sandbox', 'worktree', 'container', 'budget',
  'mutates_checkout', 'resource', 'persist_sessions', 'tags', 'requires', 'inputs', 'returns', 'observes', 'deprecated', 'display', 'outcome',
  'asks', 'options', 'waits', 'ends', 'summary', 'nodes', 'result',
] as const;

/** `trigger_rule` of that format. Without one, a step waits until every step it depends on succeeded. */
export const TRIGGER_RULES = ['all_success', 'one_success', 'none_failed_min_one_success', 'all_done'] as const;
export const DEFAULT_TRIGGER_RULE = 'all_success';

// What a workflow of the factory may use, as the maintainer confirmed it on 18 December 2026. Anything else is refused.

export const ALLOWED_WORKFLOW_KEYS: readonly string[] = ['name', 'description', 'provider', 'model', 'effort', 'tags', 'nodes'];

export const ALLOWED_STEP_KEYS: readonly string[] = [
  'id', 'description', 'display', 'depends_on', 'when', 'trigger_rule', 'model', 'provider', 'context', 'output_format', 'allowed_tools',
  'denied_tools', 'idle_timeout', 'retry', 'effort', 'maxBudgetUsd', 'systemPrompt', 'fallbackModel', 'output_type', 'always_run',
  'mutates_checkout',
];

type Kind = 'prompt' | 'command' | 'bash' | 'workflow' | 'cancel';

/** The kinds of step allowed, each with the keys only it may have besides its own. */
export const ALLOWED_KINDS: Readonly<Record<Kind, readonly string[]>> = {
  prompt: [],
  command: ['with'],
  bash: ['timeout', 'on_timeout'],
  workflow: ['input', 'with'],
  cancel: [],
};

const AGENT: readonly Kind[] = ['prompt', 'command'];
/**
 * What Archon does not apply to a step for Codex: it warns and goes on, or, for `maxBudgetUsd`, ends the run that was already
 * counted. Of these the format has only `fallbackModel` for a whole workflow too, which no workflow of the factory may use there.
 */
const IGNORED_BY_CODEX = ['allowed_tools', 'denied_tools', 'fallbackModel', 'maxBudgetUsd'] as const;
/** What must not run beside an agent step: it would read what the agent writes before the check. */
const BESIDE: readonly Kind[] = ['bash', 'workflow'];

/** The names of workflows and commands: a file of that name in the folder of a run. */
const NAME = /^[A-Za-z0-9][\w.-]{0,99}$/;
const FILE_LIMIT = 256_000;
/** Keeps Archon's own workflows and commands out of a run. Archon reads it from the folder of the source. */
export const SOURCE_SETTINGS = 'defaults:\n  loadDefaultWorkflows: false\n  loadDefaultCommands: false\n';

/** A workflow that a run may not use, or a folder of workflows that cannot be read. Nothing was started. */
export class WorkflowRefused extends Error {
  constructor(readonly workflow: string, message: string) {
    super(message);
  }
}

const PLACES = [
  { folder: 'workflows', ending: '.yaml' },
  { folder: 'commands', ending: '.md' },
] as const;

/** A file of a repo's approved `.archon/` content, named from the root of the repo. */
export interface RepoFile {
  name: string;
  bytes: Buffer;
}

/**
 * Writes the folder for a run at `folder`: the factory's own workflows and commands (built into its program), then the developer's, which
 * replace them by name, then those of the repo's approved `.archon/` content, which replace both. Returns what was left out, one line
 * each. Throws a `WorkflowRefused` for a link.
 */
export function writeSource(layout: Pick<Layout, 'workflows' | 'commands'>, folder: string, builtIn = BUILT_IN, repo: readonly RepoFile[] = []): string[] {
  const left: string[] = [];
  const archon = join(folder, '.archon');
  for (const { folder: place, ending } of PLACES) {
    const files = new Map<string, Buffer>(Object.entries(builtIn[place]).map(([name, text]) => [name, Buffer.from(text)]));
    const own = layout[place];
    if (existsSync(own)) {
      for (const entry of readdirSync(own, { withFileTypes: true })) {
        const path = join(own, entry.name);
        if (entry.isSymbolicLink()) throw new WorkflowRefused('', `${visibleName(path)} is a link. Runs take no links from your ${place}. Nothing was started.`);
        if (!entry.isFile() || !entry.name.endsWith(ending) || !NAME.test(entry.name.slice(0, -ending.length))) {
          if (entry.name !== '.DS_Store') left.push(`${visibleName(path)} is not used: only ${ending} files with a plain name directly in ${own} are.`);
          continue;
        }
        files.set(entry.name, readFileSync(path));
      }
    }
    // Only files directly in the folder, with a plain name: Archon reads no others, and the guard checked them all.
    const prefix = `.archon/${place}/`;
    for (const { name, bytes } of repo) {
      const file = name.startsWith(prefix) ? name.slice(prefix.length) : '';
      if (file.endsWith(ending) && NAME.test(file.slice(0, -ending.length))) files.set(file, bytes);
    }
    mkdirSync(join(archon, place), { recursive: true, mode: 0o700 });
    for (const [name, content] of files) writeFileSync(join(archon, place, name), content, { mode: 0o600 });
  }
  writeFileSync(join(archon, 'config.yaml'), SOURCE_SETTINGS, { mode: 0o600 });
  return left;
}

/** The agents that a run of a workflow starts, its child workflows included. */
export interface WorkflowAgents {
  agents: ReadonlySet<Agent>;
  /** The first step for Codex, for a message: `the step review of the workflow story-build`. */
  codexStep?: string;
  /** The first agent step whose `model` Archon looks up in its settings, for a message. */
  lookedUp?: string;
}

/**
 * An alias or a level of Archon's settings, as a `model` or in a list of them, of which Archon takes the first alias it knows. It
 * can stand for a model of the other agent, and wins over `provider`.
 */
const isLookedUp = (model: unknown): boolean => Array.isArray(model) ? model.some(isLookedUp) : typeof model === 'string' && /^\s*(?:@.*|small|medium|large)\s*$/i.test(model);

/**
 * The agent for which Archon's settings name a default model of that kind, as `assistants.claude.model: '@review'`. It counts for
 * each step without a `model`, and `checkWorkflow` does not see it.
 */
export function lookedUpDefault(settings: string): string | undefined {
  const { assistants } = (Bun.YAML.parse(settings) ?? {}) as { assistants?: Record<string, { model?: unknown } | null> | null };
  return Object.entries(assistants ?? {}).find(([, its]) => isLookedUp(its?.model))?.[0];
}

interface Step {
  id: string;
  kind: Kind;
  /** Only for an agent step. */
  agent: Agent | undefined;
  model: unknown;
  value: unknown;
  after: string[];
  triggerRule: unknown;
}

/**
 * Checks the workflow `name` in the folder of a run, and every child workflow it can start, against the list above
 * and the rules of requirements section 10. Throws a `WorkflowRefused` that names the workflow, the step and the rule.
 * Returns the agents they name. A `model` that Archon looks up in its settings can choose the other one, so it is
 * refused beside a step for Codex: docs/workflows.md.
 */
export function checkWorkflow(source: string, name: string): WorkflowAgents {
  checkNames(source);
  const found = checkOne(source, name, []);
  if (found.codexStep !== undefined && found.lookedUp !== undefined) {
    throw new WorkflowRefused(name, `The workflow ${visibleName(name)} cannot run: it has a step for Codex, and ${found.lookedUp} names a \`model\` that Archon looks up in its settings, where it can stand for the other agent. Name the model itself. Nothing was started.`);
  }
  return found;
}

/** Archon finds a workflow by the `name` in its file, and takes the first: every file in the folder has to name itself. */
function checkNames(source: string): void {
  const folder = join(source, '.archon', 'workflows');
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (!entry.name.endsWith('.yaml')) continue;
    const name = entry.name.slice(0, -'.yaml'.length);
    const refuse = (what: string): never => {
      throw new WorkflowRefused(name, `The workflow file ${visibleName(entry.name)} keeps every run from starting: ${what}. Nothing was started.`);
    };
    if (!entry.isFile()) refuse('it is not a plain file');
    if (lstatSync(join(folder, entry.name)).size > FILE_LIMIT) refuse(`it is larger than ${FILE_LIMIT} bytes`);
    let content: unknown;
    try {
      content = Bun.YAML.parse(readFileSync(join(folder, entry.name), 'utf8').replaceAll('\r\n', '\n'));
    } catch (error) {
      refuse(`it cannot be read as YAML (${visibleName((error as Error).message)}), so the factory cannot tell which workflow Archon would find in it`);
    }
    const named = objectOf(content)?.name;
    if (named !== name) refuse(`it names its workflow ${typeof named === 'string' ? visibleName(named) : 'nothing'}, and Archon finds a workflow by that name. Name the file after the workflow`);
  }
}

/** A reference to the output of a step, which Archon puts into the text of a host step's script. */
const OUTPUT_REFERENCE = /\$(?:LOOP_PREV\.)?[a-zA-Z_][a-zA-Z0-9_-]*\.output/;

/** Checks one workflow and its child workflows, which `path` started. Returns the agents of their steps. */
function checkOne(source: string, name: string, path: readonly string[]): WorkflowAgents {
  const shown = `${visibleName(name)}${path.length > 0 ? ` (started by ${path.map(visibleName).join(' → ')})` : ''}`;
  const refuse = (what: string): never => {
    throw new WorkflowRefused(name, `The workflow ${shown} cannot run: ${what}. Nothing was started.`);
  };
  if (path.includes(name)) refuse('it starts itself through its child workflows');
  if (!NAME.test(name)) refuse('its name is not a plain name');
  const file = join(source, '.archon', 'workflows', `${name}.yaml`);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat === undefined) refuse('it is not among the workflows of the factory and of your workflows folder');
  if (!stat!.isFile()) refuse('its file is not a plain file');
  if (stat!.size > FILE_LIMIT) refuse(`its file is larger than ${FILE_LIMIT} bytes`);
  let content: unknown;
  try {
    // As Archon reads it.
    content = Bun.YAML.parse(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'));
  } catch (error) {
    refuse(`its file cannot be read as YAML (${visibleName((error as Error).message)})`);
  }
  const workflow = objectOf(content) ?? refuse('its file does not hold a workflow');
  for (const key of Object.keys(workflow)) {
    if (!ALLOWED_WORKFLOW_KEYS.includes(key)) refuse(`it has ${keyText(key)} at the top, which ${whyNot(key)}`);
  }
  if (workflow.name !== name) refuse(`its file names it ${typeof workflow.name === 'string' ? visibleName(workflow.name) : 'nothing'}. Name the file after the workflow`);
  if (!Array.isArray(workflow.nodes) || workflow.nodes.length === 0) refuse('it has no list of steps (`nodes`)');
  // Archon runs a workflow whose own `provider` is no text as if it named none.
  const agentOf = (from: Record<string, unknown>, at: string): Agent | undefined =>
    !Object.hasOwn(from, 'provider') ? undefined : AGENTS.find(agent => agent === from.provider) ?? refuse(`${at} has a \`provider\` that a workflow of the factory may not use. Only \`claude\` and \`codex\` are allowed`);
  const usual = agentOf(workflow, 'it') ?? 'claude';

  const steps = new Map<string, Step>();
  for (const [index, node] of (workflow.nodes as unknown[]).entries()) {
    const step = objectOf(node) ?? refuse(`its step ${index + 1} is not a step`);
    const id = typeof step.id === 'string' && step.id !== '' ? step.id : refuse(`its step ${index + 1} has no id`);
    const at = `the step ${visibleName(id)}`;
    if (steps.has(id)) refuse(`two steps are called ${visibleName(id)}`);
    const kinds = Object.keys(step).filter((key): key is Kind => Object.hasOwn(ALLOWED_KINDS, key));
    for (const key of Object.keys(step)) {
      if (ALLOWED_STEP_KEYS.includes(key) || Object.hasOwn(ALLOWED_KINDS, key)) continue;
      if (kinds.some(kind => ALLOWED_KINDS[kind].includes(key))) continue;
      refuse(`${at} has ${keyText(key)}, which ${whyNot(key)}`);
    }
    if (kinds.length !== 1) refuse(`${at} has to be exactly one of ${Object.keys(ALLOWED_KINDS).map(kind => `\`${kind}\``).join(', ')}`);
    const kind = kinds[0]!;
    const after = step.depends_on ?? [];
    if (!Array.isArray(after) || !after.every(dependency => typeof dependency === 'string')) refuse(`${at} has a \`depends_on\` that is not a list of ids`);
    const triggerRule = step.trigger_rule;
    if (triggerRule !== undefined && !(TRIGGER_RULES as readonly unknown[]).includes(triggerRule)) refuse(`${at} has a \`trigger_rule\` that Archon does not know`);
    const named = agentOf(step, at);
    // Archon ignores the `provider` of any other step, and a child workflow does not get that of its parent.
    const agent = AGENT.includes(kind) ? named ?? usual : undefined;
    if (agent === 'codex') {
      if ((path[0] ?? name) === TRIAGE_WORKFLOW) refuse(`${at} is for Codex, and triage runs on Claude Code only`);
      const ignored = IGNORED_BY_CODEX.find(key => Object.hasOwn(step, key));
      if (ignored !== undefined) refuse(`${at} is for Codex and has \`${ignored}\`, which Codex would not follow. Remove it, or let Claude Code run the step`);
    }
    steps.set(id, { id, kind, agent, model: step.model ?? workflow.model, value: step[kind], after: after as string[], triggerRule });
  }

  const before = ancestors(steps, refuse);
  const ordered = (one: string, other: string) => before.get(one)!.has(other) || before.get(other)!.has(one);
  /** The steps that run an agent: agent steps, and child workflows with one. */
  const agentSteps = new Set<string>();
  const agents = new Set<Agent>();
  let codexStep: string | undefined;
  let lookedUp: string | undefined;
  for (const step of steps.values()) {
    const at = `the step ${visibleName(step.id)}`;
    if (step.agent !== undefined) {
      agentSteps.add(step.id);
      agents.add(step.agent);
      if (step.agent === 'codex') codexStep ??= `${at} of the workflow ${shown}`;
      if (isLookedUp(step.model)) lookedUp ??= `${at} of the workflow ${shown}`;
    }
    if (step.kind === 'bash' && typeof step.value === 'string' && OUTPUT_REFERENCE.test(step.value)) {
      refuse(`the host step ${visibleName(step.id)} puts the output of a step into its script, where an agent's text could run as a command on your machine. Let the agent write a file in .wozka/out/ and read that`);
    }
    if (step.kind === 'command') {
      const command = typeof step.value === 'string' && NAME.test(step.value) ? step.value : refuse(`${at} names a command that is not a plain name`);
      if (!existsSync(join(source, '.archon', 'commands', `${command}.md`))) refuse(`${at} names the command ${visibleName(command)}, which is not among the commands of the factory and of your commands folder`);
    }
    if (step.kind === 'workflow') {
      if (step.triggerRule !== undefined && step.triggerRule !== DEFAULT_TRIGGER_RULE) {
        refuse(`${at} starts a child workflow with \`trigger_rule: ${String(step.triggerRule)}\`, so it could run after a step that failed its check. Only ${DEFAULT_TRIGGER_RULE} is allowed`);
      }
      // A step before it that runs whatever came before that step passes a failure on as a success.
      const lenient = [...before.get(step.id)!].find(id => { const rule = steps.get(id)!.triggerRule; return rule !== undefined && rule !== DEFAULT_TRIGGER_RULE; });
      if (lenient !== undefined) {
        refuse(`${at} starts a child workflow after the step ${visibleName(lenient)}, which has \`trigger_rule: ${String(steps.get(lenient)!.triggerRule)}\`, so it could run after a step that failed its check. Only ${DEFAULT_TRIGGER_RULE} is allowed before a child workflow`);
      }
      const child = typeof step.value === 'string' ? step.value : refuse(`${at} names no child workflow`);
      const inside = checkOne(source, child, [...path, name]);
      if (inside.agents.size > 0) agentSteps.add(step.id);
      for (const agent of inside.agents) agents.add(agent);
      codexStep ??= inside.codexStep;
      lookedUp ??= inside.lookedUp;
    }
  }
  for (const agent of agentSteps) {
    const agentText = steps.get(agent)!.kind === 'workflow' ? `the child workflow ${visibleName(agent)}, which has an agent step,` : `the agent step ${visibleName(agent)}`;
    for (const other of [...steps.values()].filter(step => BESIDE.includes(step.kind) && step.id !== agent)) {
      if (!ordered(agent, other.id)) {
        const what = other.kind === 'bash' ? 'host step' : 'child workflow';
        refuse(`the ${what} ${visibleName(other.id)} can run at the same time as ${agentText}. Let one depend on the other`);
      }
    }
  }
  return { agents, ...(codexStep !== undefined && { codexStep }), ...(lookedUp !== undefined && { lookedUp }) };
}

/** For each step, every step that has ended before it can start. Refuses an unknown id and a cycle. */
function ancestors(steps: ReadonlyMap<string, Step>, refuse: (what: string) => never): Map<string, Set<string>> {
  const done = new Map<string, Set<string>>();
  const visit = (id: string, trail: readonly string[]): Set<string> => {
    const known = done.get(id);
    if (known !== undefined) return known;
    if (trail.includes(id)) refuse(`its steps depend on each other in a circle, through ${visibleName(id)}`);
    const all = new Set<string>();
    for (const dependency of steps.get(id)!.after) {
      if (!steps.has(dependency)) refuse(`the step ${visibleName(id)} depends on ${visibleName(dependency)}, which is no step of it`);
      all.add(dependency);
      for (const earlier of visit(dependency, [...trail, id])) all.add(earlier);
    }
    done.set(id, all);
    return all;
  };
  for (const id of steps.keys()) visit(id, []);
  return done;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

const keyText = (key: string): string => `\`${visibleName(key)}\``;

function whyNot(key: string): string {
  const known = [ARCHON_STEP_KINDS, ARCHON_STEP_KEYS, ARCHON_KIND_KEYS, ARCHON_WORKFLOW_KEYS].some(list => (list as readonly string[]).includes(key));
  return known ? 'a workflow of the factory may not use' : 'the factory does not know, so it cannot check it';
}
