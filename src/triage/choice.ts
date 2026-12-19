import type { TriageSettings } from '../config/machine.ts';
import type { RecordedLabel } from '../poller/thread.ts';
import type { RoutedBy } from '../state/runs.ts';

// Which workflow a triaged ticket gets, on plain data: docs/triage.md. A forcing label, then the project's rules, then
// triage's pick, then the default. Only labels that someone who can start work added count.

export interface ChoiceInput {
  /** The labels of the vouched record, each with whether someone who can start work added it last. */
  labels: readonly RecordedLabel[];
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
  /** `label` is the forcing label or the rule's label that chose it. */
  | { workflow: string; by: RoutedBy; label?: string | undefined }
  /** Two or more forcing labels, named. */
  | { failed: 'labels'; labels: string[] }
  /** The workflow chosen is not one that can be chosen. `by` and `label` say what chose it. */
  | { failed: 'not-listed'; workflow: string; by: RoutedBy; label?: string | undefined; listed: string[] };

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
export function decide({ labels, trigger, rules, listed }: Omit<ChoiceInput, 'picked' | 'fallback'>): Choice | undefined {
  const counted = labels.filter(({ byStarter }) => byStarter).map(({ name }) => name);
  const prefix = `${trigger.toLowerCase()}:`;
  const forcing = counted.filter(name => name.toLowerCase().startsWith(prefix) && name.length > prefix.length);
  if (forcing.length > 1) return { failed: 'labels', labels: forcing };
  if (forcing.length === 1) return listedOr({ listed }, { workflow: forcing[0]!.slice(prefix.length), by: 'label', label: forcing[0]! });
  const carried = new Set(counted.map(name => name.toLowerCase()));
  const rule = rules.find(({ label }) => carried.has(label.toLowerCase()));
  if (rule !== undefined) return listedOr({ listed }, { workflow: rule.workflow, by: 'rule', label: rule.label });
  return undefined;
}

function listedOr({ listed }: Pick<ChoiceInput, 'listed'>, chosen: { workflow: string; by: RoutedBy; label?: string }): Choice {
  if (listed.includes(chosen.workflow)) return chosen;
  return { failed: 'not-listed', ...chosen, listed: [...listed] };
}
