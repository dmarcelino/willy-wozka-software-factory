import { readFileSync } from 'node:fs';
import { type Content, isMap } from '../config/edit.ts';
import { type MachineConfig, parseConfig, type Project, readMachineConfig } from '../config/machine.ts';

// Every setting with its value, for `wozka config show` and the MCP server: docs/configuration.md.

/** A setting as it counts now, named as in the file. */
export interface ShownSetting {
  key: string;
  /** Null when there is none and the setting has no default. */
  value: unknown;
  /** The file does not name it. */
  default: boolean;
}

export interface ShownProject {
  /** Its repos. The first is what `--project` can name. */
  repos: string[];
  settings: ShownSetting[];
}

export interface ShownConfig {
  file: string;
  settings: ShownSetting[];
  projects: ShownProject[];
}

/** Reads the file as `wozka watch` does, and fails as it does. */
export function shownConfig(path: string): ShownConfig {
  const config = readMachineConfig(path);
  const content = parseConfig(readFileSync(path, 'utf8'), path) as Content & { projects: Content[] };
  return { file: path, settings: rows(topOf(config), content), projects: config.projects.map((project, index) => ({ repos: project.repos, settings: rows(projectOf(project), content.projects[index] ?? {}) })) };
}

const rows = (values: readonly (readonly [string, unknown])[], content: Content): ShownSetting[] => values.map(([key, value]) => ({ key, value: value ?? null, default: !isNamed(content, key) }));

function isNamed(content: Content, key: string): boolean {
  // The name of a site holds dots, and an entry of `jira` or `apps` is there only when the file has it.
  if (key.startsWith('jira.') || key.startsWith('apps.')) return true;
  let at: unknown = content;
  for (const part of key.split('.')) {
    if (!isMap(at) || !Object.hasOwn(at, part)) return false;
    at = at[part];
  }
  return true;
}

function topOf({ interval, trigger, labels, limits, parallel, budget, codex, author, jira, apps }: MachineConfig): [string, unknown][] {
  return [
    ['interval', interval],
    ['trigger.label', trigger.label],
    ['trigger.mode', trigger.mode],
    ['labels.approved', labels.approved],
    ['limits.runs.hour', limits.runs.hour],
    ['limits.runs.day', limits.runs.day],
    ['limits.comments.hour', limits.comments.hour],
    ['limits.comments.day', limits.comments.day],
    ['parallel', parallel],
    ['budget.five_hour', budget.fiveHour],
    ['budget.weekly', budget.weekly],
    ['budget.runs', budget.runs],
    ['codex', codex],
    ['author.name', author?.name],
    ['author.email', author?.email],
    ...Object.entries(jira).map(([site, { email }]): [string, unknown] => [`jira.${site}`, email]),
    ...Object.entries(apps).map(([owner, { id, specPullRequests }]): [string, unknown] => [`apps.${owner}`, { id, spec_pull_requests: specPullRequests }]),
  ];
}

function projectOf({ repos, submodules, tracker, people, inform, tickets, status, triage, ciSecrets, ciRights, ciRunners }: Project): [string, unknown][] {
  return [
    [tracker === undefined || repos.length === 1 ? 'repo' : 'repos', repos.length === 1 ? repos[0] : repos],
    ...(submodules === undefined ? [] : ([['submodules', submodules]] as [string, unknown][])),
    ...(tracker === undefined ? [] : ([['tracker.jira', tracker.site], ['tracker.project', tracker.project]] as [string, unknown][])),
    ['people', people.map(({ github, email, jira }) => (email === undefined && jira === undefined ? github : { github, ...(email !== undefined ? { email } : { jira }) }))],
    ...(tracker === undefined ? [] : ([['inform', inform]] as [string, unknown][])),
    ...(tickets === undefined
      ? []
      : ([['tickets.required', tickets.required], ['tickets.type', tickets.type], ['tickets.components', tickets.components], ...Object.entries(tickets.fields).map(([id, value]) => [`tickets.fields.${id}`, value])] as [string, unknown][])),
    ['status.started', status.started],
    ['status.review', status.review],
    ['triage.rules', triage.rules.map(({ label, jiraType, component, workflow, repo }) => ({ when: { ...(label !== undefined && { label }), ...(jiraType !== undefined && { jira_type: jiraType }), ...(component !== undefined && { component }) }, ...(workflow !== undefined && { workflow }), ...(repo !== undefined && { repo }) }))],
    ['triage.default', triage.default],
    ['ci_secrets', ciSecrets ?? null],
    ['ci_rights', ciRights ?? null],
    ['ci_runners', ciRunners ?? null],
  ];
}
