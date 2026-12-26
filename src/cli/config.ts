import { parseArgs } from 'node:util';
import { SETTINGS } from '../config/keys.ts';
import { ACTIONS, applyPlan, type ConfigAction, differenceOf, lookAtCi, type LookUpOptions, lookUpPeople, type Plan, planChange } from '../control/config-change.ts';
import { shownConfig, type ShownSetting } from '../control/settings.ts';
import { TERMINAL } from '../control/source.ts';
import { countsLine, watchRuns } from '../control/watching.ts';
import type { Layout } from '../layout.ts';
import { visibleName } from '../visible.ts';
import { factoryIn } from './approvals.ts';
import { atTerminal, margin, saysYes } from './ask.ts';
import { type CliContext, type Command, type Description, UsageError } from './command.ts';

// `wozka config`: docs/configuration.md. What a change is, and whether it needs the developer's `yes`, is decided in
// src/control/config-change.ts, for the MCP server as well.

const NAME = 'config';

const keys = (ofProject: boolean) => SETTINGS.filter(setting => (setting.ofProject ?? false) === ofProject).map(({ key }) => key).join(', ');

const DESCRIPTION: Description = {
  name: NAME,
  summary: 'Show the machine configuration, or change one setting of it',
  details:
    'Actions:\n' +
    '  show                  Show every setting with its value, and which are defaults\n' +
    '  set <key> <value>     Give a setting a value\n' +
    '  add <key> <value>     Add one value to a setting that holds a list, such as people\n' +
    '  remove <key> [value]  Remove one value of a list: a person by login, a project by its repo, a rule by its position. Without a value, the whole setting, which then has its default\n\n' +
    `Settings: ${keys(false)}.\n` +
    `Settings of a project, with --project when there is more than one: ${keys(true)}.\n\n` +
    'A list or a map is written in YAML, such as "{ repo: github.com/acme/webshop }". Every change is checked first and shown as the difference it makes to config.yaml. ' +
    'Every setting but interval and status protects the factory: a change of it needs a terminal and your answer, and no option skips the question. More: docs/configuration.md.',
  arguments: [
    { name: 'action', help: 'show, set, add or remove' },
    { name: 'arguments', help: 'Those of the action, as above', optional: true },
  ],
  options: {
    project: { type: 'string', value: 'name', help: 'The project of the setting: one of its repos, such as github.com/acme/webshop, or the key of its Jira project' },
    json: { type: 'boolean', help: 'For show: answer in JSON' },
  },
};

/** Only tests look people up elsewhere. */
export const configCommand = (elsewhere: Omit<LookUpOptions, 'layout'> = {}): Command => ({
  ...DESCRIPTION,
  async run(argv, context) {
    let parsed;
    try {
      parsed = parseArgs({ args: [...argv], options: { json: { type: 'boolean' }, project: { type: 'string' } }, strict: true, allowPositionals: true });
    } catch (error) {
      throw new UsageError((error as Error).message, NAME);
    }
    const [action, key, value, ...more] = parsed.positionals;
    const { json, project } = parsed.values;
    if (action === undefined) throw new UsageError('Missing argument <action>: show, set, add or remove', NAME);
    if (action !== 'show' && !(ACTIONS as readonly string[]).includes(action)) throw new UsageError(`There is no action '${visibleName(action)}'. The actions are show, set, add and remove`, NAME);
    const extra = action === 'show' ? key : more[0];
    if (extra !== undefined) throw new UsageError(`Unexpected argument '${visibleName(extra)}'. A value with spaces needs quotes`, NAME);
    const layout = factoryIn(context.env);
    if (action === 'show') {
      if (project !== undefined) throw new UsageError('--project is for a change', NAME);
      return show(layout, context, json === true);
    }
    if (json === true) throw new UsageError('--json is for show', NAME);
    if (key === undefined) throw new UsageError(`Missing argument <key> of ${action}`, NAME);
    if (value === undefined && action !== 'remove') throw new UsageError(`Missing argument <value> of ${action}`, NAME);
    const plan = planChange(layout.config, { action: action as ConfigAction, key, value, project });
    if (plan === undefined) {
      context.out(`Nothing to change: ${action === 'remove' ? 'that is not in the file' : `${visibleName(key)} is like that already`}.`);
      return 0;
    }
    if (plan.security && !atTerminal()) throw new Error(`Changing ${visibleName(key)} needs a terminal, and this was started without one. Nothing was changed`);
    await showPlan(plan, { ...elsewhere, layout }, context);
    if (plan.security && !(await saysYes('Do you want this change?'))) throw new Error('Nothing was changed');
    await applyPlan(plan, { layout, source: TERMINAL });
    context.out(`Changed. ${countsLine(plan.setting.counts, watchRuns(layout))}`);
    return 0;
  },
});

export const config = configCommand();

/** Shows the difference to the file and whom it adds. Also before a request is confirmed. */
export async function showPlan(plan: Plan, options: LookUpOptions, { out }: Pick<CliContext, 'out'>, file = 'config.yaml'): Promise<void> {
  const found = await lookUpPeople(plan, options);
  const ci = await lookAtCi(plan, options);
  const columns = process.stdout.columns || 80;
  out(`${plan.before === undefined ? 'This makes the file' : 'This changes'} ${file}:\n`);
  for (const line of differenceOf(plan)) out(margin('│ ', line, columns).join('\n'));
  if (ci.length > 0) out(`\nIts CI and secrets:\n${ci.flatMap(line => margin('  ', line, columns)).join('\n')}`);
  if (found.length > 0) out(`\nWho can then start work there:\n${found.flatMap(line => margin('  ', line, columns)).join('\n')}`);
}

function show(layout: Layout, { out }: CliContext, json: boolean): number {
  const shown = shownConfig(layout.config);
  if (json) {
    out(JSON.stringify(shown, null, 2));
    return 0;
  }
  const lines = (settings: readonly ShownSetting[]) =>
    settings.map(({ key, value, default: isDefault }) => `  ${visibleName(key)}: ${value === null ? 'none' : visibleName(typeof value === 'string' ? value : JSON.stringify(value))}${isDefault ? ' (default)' : ''}`).join('\n');
  out(`${shown.file}\n${lines(shown.settings)}`);
  for (const { repos, settings } of shown.projects) out(`\nProject ${repos[0]}\n${lines(settings)}`);
  return 0;
}
