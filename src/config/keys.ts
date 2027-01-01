import type { Counts } from '../control/watching.ts';

// The settings that `wozka config` and the MCP server can change: docs/configuration.md. A setting that is not here cannot
// be changed by them, and one that nobody classified needs the developer's confirmation.

/** What a value on the command line is taken for. Whether it fits, `checkConfig` says. */
export type Form =
  | 'text'
  | 'number'
  | 'boolean'
  /** Text as it is, or a list or map in YAML when it begins with `[` or `{`. */
  | 'text-or-yaml'
  | 'yaml';

export interface Setting {
  /** As in the file. `<site>`, `<owner>` and `<id>` stand for a name. */
  key: string;
  /** A key of one entry of `projects`. */
  ofProject?: boolean;
  form: Form;
  /** Holds a list, so `add` and `remove` take one value of it. */
  list?: boolean;
  /** Only `false` when somebody decided that it protects nothing. Without it, a change waits for the developer's `yes`. */
  security?: false;
  /** From when a change counts for a `wozka watch` that runs. */
  counts: Counts;
}

const top = (key: string, form: Form, counts: Counts, more: Partial<Setting> = {}): Setting => ({ key, form, counts, ...more });
const ofProject = (key: string, form: Form, counts: Counts, more: Partial<Setting> = {}): Setting => ({ key, ofProject: true, form, counts, ...more });

export const SETTINGS: readonly Setting[] = [
  top('interval', 'number', 'start', { security: false }),
  top('trigger.label', 'text', 'start'),
  top('trigger.mode', 'text', 'start'),
  top('labels.approved', 'text', 'start'),
  top('limits.runs.hour', 'number', 'use'),
  top('limits.runs.day', 'number', 'use'),
  top('limits.comments.hour', 'number', 'use'),
  top('limits.comments.day', 'number', 'use'),
  top('parallel', 'number', 'use'),
  // They leave room in the plan for the developer's own work.
  top('budget.five_hour', 'number', 'use'),
  top('budget.weekly', 'number', 'use'),
  top('budget.runs', 'number', 'use'),
  // It lets the code of the repos go to OpenAI, and uses the developer's plan or money there.
  top('codex', 'text', 'use'),
  // Both are needed at once.
  top('author', 'yaml', 'use'),
  top('author.name', 'text', 'use'),
  top('author.email', 'text', 'use'),
  // The value is the address: a site holds dots, so `jira.<site>.email` would not be clear.
  top('jira.<site>', 'text', 'start'),
  // Who posts for the factory, and with `spec_pull_requests` whose spec pull requests the developer can approve in a review.
  top('apps.<owner>', 'yaml', 'use'),
  top('projects', 'yaml', 'start', { list: true }),
  ofProject('repo', 'text', 'start'),
  ofProject('repos', 'text-or-yaml', 'start', { list: true }),
  // It decides which code agents read and change.
  ofProject('submodules', 'text-or-yaml', 'start', { list: true }),
  ofProject('tracker', 'yaml', 'start'),
  ofProject('tracker.jira', 'text', 'start'),
  ofProject('tracker.project', 'text', 'start'),
  ofProject('people', 'text-or-yaml', 'start', { list: true }),
  ofProject('inform', 'text-or-yaml', 'start', { list: true }),
  ofProject('tickets', 'yaml', 'use'),
  ofProject('tickets.required', 'boolean', 'use'),
  ofProject('tickets.type', 'text', 'use'),
  ofProject('tickets.components', 'text-or-yaml', 'use', { list: true }),
  ofProject('tickets.fields.<id>', 'yaml', 'use'),
  ofProject('status.started', 'text-or-yaml', 'use', { list: true, security: false }),
  ofProject('status.review', 'text-or-yaml', 'use', { list: true, security: false }),
  ofProject('triage.rules', 'yaml', 'use', { list: true }),
  ofProject('triage.default', 'text', 'use'),
  // It lets code that nobody read run in CI with the secrets of the repo.
  ofProject('ci_secrets', 'text', 'use'),
  // The same with a token that can write to the repo, and on a runner of the repo's own.
  ofProject('ci_rights', 'text', 'use'),
  ofProject('ci_runners', 'text', 'use'),
];

/** Whether a change of it waits for the developer. A new setting does, until somebody decides otherwise. */
export const isSecurity = ({ security }: Setting): boolean => security !== false;

/** The setting that a key names, and where in the file it is. Undefined for a key that is not known. */
export function settingNamed(key: string, settings: readonly Setting[] = SETTINGS): { setting: Setting; path: string[] } | undefined {
  for (const setting of settings) {
    if (setting.key === key) return key.includes('<') ? undefined : { setting, path: key.split('.') };
    const open = setting.key.indexOf('<');
    const front = setting.key.slice(0, open);
    if (open > 0 && key.startsWith(front) && key.length > front.length) return { setting, path: [...front.split('.').slice(0, -1), key.slice(front.length)] };
  }
  return undefined;
}
