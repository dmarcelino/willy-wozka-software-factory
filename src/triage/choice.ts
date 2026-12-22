import type { RuleKind, TriageRule, TriageSettings } from '../config/machine.ts';
import type { RecordedLabel } from '../poller/thread.ts';
import type { RoutedBy } from '../state/runs.ts';

// Which workflow a triaged ticket gets, on plain data: docs/triage.md. A forcing label, then the project's rules, then
// triage's pick, then the default. Only labels that someone who can start work added count. The issue type and the
// components of a Jira ticket count as the vouched record holds them, so a change by someone else does not.

/** What rules look at, all of it from the vouched record. */
export interface TicketProperties {
  /** Each with whether someone who can start work added it last. */
  labels: readonly RecordedLabel[];
  /** The issue type of a Jira ticket. A ticket on GitHub has none, so no rule on one applies to it. */
  type?: string | undefined;
  /** The components of a Jira ticket. */
  components?: readonly string[] | undefined;
}

export interface ChoiceInput extends TicketProperties {
  /** The trigger label of the machine configuration. A forcing label is `<trigger>:<workflow>`. */
  trigger: string;
  rules: TriageSettings['rules'];
  /** The workflows that can be chosen: tagged `ticket`, with a description. */
  listed: readonly string[];
  /** What triage picked: a name, null when it said that nothing fits, or undefined before it answered. */
  picked?: string | null | undefined;
  /** The project's default. */
  fallback: string;
}

export type Choice =
  /** `label` is the forcing label, or the name in the rule that chose it. `property`, for a rule: what that is the name of. */
  | { workflow: string; by: RoutedBy; label?: string | undefined; property?: RuleKind | undefined }
  /** Two or more forcing labels, named. */
  | { failed: 'labels'; labels: string[] }
  /** The workflow chosen is not one that can be chosen. `by`, `label` and `property` say what chose it. */
  | { failed: 'not-listed'; workflow: string; by: RoutedBy; label?: string | undefined; property?: RuleKind | undefined; listed: string[] };

export const isFailed = (choice: Choice): choice is Extract<Choice, { failed: string }> => 'failed' in choice;

/** The layers in order. A label or a rule wins over triage's pick. */
export function choose(input: ChoiceInput): Choice {
  const decided = decide(input);
  if (decided !== undefined) return decided;
  if (typeof input.picked === 'string') return listedOr(input, { workflow: input.picked, by: 'triage' });
  return listedOr(input, { workflow: input.fallback, by: 'default' });
}

/**
 * What a label or a rule decides, before triage runs: so the input can say so, and the agent judges only whether the
 * ticket is complete. Undefined when neither decides.
 */
export function decide({ labels, type, components, trigger, rules, listed }: Omit<ChoiceInput, 'picked' | 'fallback'>): Choice | undefined {
  const counted = countedOf(labels);
  const prefix = `${trigger.toLowerCase()}:`;
  const forcing = counted.filter(name => name.toLowerCase().startsWith(prefix) && name.length > prefix.length);
  if (forcing.length > 1) return { failed: 'labels', labels: forcing };
  if (forcing.length === 1) return listedOr({ listed }, { workflow: forcing[0]!.slice(prefix.length), by: 'label', label: forcing[0]! });
  // A rule that names only a repo says nothing about the workflow: a later one can.
  for (const rule of rules) {
    if (rule.workflow === undefined || !applies(rule, { labels, type, components })) continue;
    return listedOr({ listed }, { workflow: rule.workflow, by: 'rule', ...namedBy(rule) });
  }
  return undefined;
}

/** The repo of the first rule that names one and applies. Undefined when none does: then triage chooses among the project's. */
export function repoOfRules({ rules, ...ticket }: TicketProperties & Pick<ChoiceInput, 'rules'>): string | undefined {
  return rules.find(rule => rule.repo !== undefined && applies(rule, ticket))?.repo;
}

const countedOf = (labels: TicketProperties['labels']): string[] => labels.filter(({ byStarter }) => byStarter).map(({ name }) => name);

/** The one property a rule looks at, and the name it asks for. */
function namedBy({ label, jiraType, component }: TriageRule): { label: string; property: RuleKind } {
  if (label !== undefined) return { label, property: 'label' };
  if (jiraType !== undefined) return { label: jiraType, property: 'jira_type' };
  if (component !== undefined) return { label: component, property: 'component' };
  throw new Error('A rule names no label, issue type or component'); // The machine configuration refuses such a rule.
}

function applies(rule: TriageRule, { labels, type, components }: TicketProperties): boolean {
  const { label, property } = namedBy(rule);
  const held = { label: countedOf(labels), jira_type: type === undefined ? [] : [type], component: components ?? [] }[property];
  return held.some(name => name.toLowerCase() === label.toLowerCase());
}

function listedOr({ listed }: Pick<ChoiceInput, 'listed'>, chosen: { workflow: string; by: RoutedBy; label?: string; property?: RuleKind }): Choice {
  if (listed.includes(chosen.workflow)) return chosen;
  return { failed: 'not-listed', ...chosen, listed: [...listed] };
}
