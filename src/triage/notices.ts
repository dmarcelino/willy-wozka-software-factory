import type { RuleKind } from '../config/machine.ts';
import type { RoutedBy } from '../state/runs.ts';

// The comments triage posts on a ticket: docs/triage.md. Fixed texts; an agent's text is only ever inside the
// questions and the reason, and every comment goes through the rules for outgoing text when it is posted.

export function questionsComment(questions: string): string {
  return `Before the factory starts on this ticket, it needs answers to these questions:\n\n${questions.trim()}\n\nAnswer in a comment here. The factory reads the ticket again then.`;
}

/** What a rule looks at, in the words of a comment. */
const PROPERTIES: Record<RuleKind, string> = { label: 'label', jira_type: 'issue type', component: 'component' };

/**
 * `label` is the name of what chose it, and `property` which property of the ticket that is: a label when left out. `repo`
 * is the repo the work is in, when the ticket's project has several.
 */
export function chosenComment(
  workflow: string, by: RoutedBy, { label, property = 'label', why, repo }: { label?: string | undefined; property?: RuleKind | undefined; why?: string | undefined; repo?: string | undefined }
): string {
  const head = `The factory starts on this ticket with the workflow \`${workflow}\`${repo === undefined ? '' : ` in \`${repo}\``}`;
  if (by === 'label') return `${head}, because the label \`${label}\` asks for it.`;
  if (by === 'rule') return `${head}, because the project's rule for the ${PROPERTIES[property]} \`${label}\` chooses it.`;
  if (by === 'triage') return `${head}. Why it fits:\n\n${(why ?? '').trim()}`;
  return `${head}, the project's default, because no workflow fitted.${why?.trim() ? `\n\n${why.trim()}` : ''}`;
}

/**
 * What made a triage fail, as far as the ticket is told. Other reasons go to `wozka watch` only. `workflow` is left
 * out when the agent named it: its text is never repeated outside the reason.
 */
export type FailureShown = { labels: string[] } | { workflow?: string | undefined; listed: string[] } | undefined;

export function failedComment(shown: FailureShown): string {
  const lines = ['Triage of this ticket did not finish, so no work starts yet. A comment from someone who can start work on it tries again.'];
  if (shown !== undefined && 'labels' in shown) {
    lines.push(`These labels each ask for a workflow: ${names(shown.labels)}. Keep one of them.`);
  } else if (shown !== undefined) {
    const which = shown.workflow === undefined ? 'The workflow that triage picked' : `The workflow \`${shown.workflow}\``;
    lines.push(`${which} cannot be chosen. ${shown.listed.length === 0 ? 'None can be.' : `Those that can: ${names(shown.listed)}.`}`);
  }
  return lines.join('\n\n');
}

export const NOT_APPROVED_COMMENT =
  "The factory waits for the developer to approve this repo's files on their machine. Once they are approved, a comment from someone who can start work on this ticket starts it again.";

/** The same on an issue in Jira, which is in no repo: it names those that wait. */
export const notApprovedComment = (repos: readonly string[]): string => NOT_APPROVED_COMMENT.replace("this repo's files", `the files of ${names(repos)}`);

export const HELD_BACK_COMMENT = 'Text from people who cannot start work on this ticket is held back, and the factory does not read it, until someone who can start work comments.';

const textChanged = (what: string): string =>
  `The title or the text of this ticket was changed after it was handed to the factory, ${what}. Nothing starts until someone who can start work has read it as it is now and comments here.`;

export const TEXT_CHANGED_COMMENT = textChanged('and not only by people who can start work here');

/** When GitHub did not show who changed what: a new label counts as a change then too. */
export const PERHAPS_CHANGED_COMMENT = textChanged('or something else on it was, which the factory cannot tell apart');

/** On a pull request a comment that is exactly `approved` is an approval, and confirms no text. */
export const APPROVED_IS_NO_CONFIRMATION = 'On a pull request, a comment that says only "approved" does not count for this.';

/** `shown`: GitHub showed who changed it. */
export const textChangedComment = ({ shown, pullRequest }: { shown: boolean; pullRequest: boolean }): string =>
  `${shown ? TEXT_CHANGED_COMMENT : PERHAPS_CHANGED_COMMENT}${pullRequest ? ` ${APPROVED_IS_NO_CONFIRMATION}` : ''}`;

const names = (all: readonly string[]): string => all.map(name => `\`${name}\``).join(', ');
