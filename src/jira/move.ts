import type { Moment, StatusNames } from '../config/machine.ts';
import { visible } from '../visible.ts';
import type { Jira } from './api.ts';
import { CATEGORIES, type JiraStatus, type JiraTransition, type StatusCategory } from './types.ts';

// The status of a Jira issue at one of the factory's moments: docs/jira.md, "Statuses". Jira gives statuses no order but
// that of their three categories, so that is the only order used: never backwards, and never to one that means done.

/** What the step did with the issue. Names are as Jira gave them, made safe to show. */
export interface IssueMove {
  site: string;
  key: string;
  result: 'moved' | 'already' | 'further' | 'no-transition';
  from: string;
  to?: string | undefined;
}

/** What to do with an issue in `current`, given the transitions its workflow offers this account now. */
export type MoveDecision =
  | { result: 'already' | 'further' }
  | { result: 'move'; transition: JiraTransition }
  /** Nothing fits: the transitions that lead to a wanted name and may not be taken, and why. */
  | { result: 'no-transition'; done: string[]; asks: { name: string; fields: string[] }[] };

const same = (one: string, other: string): boolean => one.trim().toLowerCase() === other.trim().toLowerCase();
const rank = (category: StatusCategory): number => CATEGORIES.indexOf(category);
const isOneOf = (name: string, names: readonly string[]): boolean => names.some(wanted => same(wanted, name));

/** Whether an issue in `current` may move at all at this moment. Asked before the transitions are read. */
export function mayMove(current: JiraStatus, moment: Moment, names: StatusNames): 'already' | 'further' | 'yes' {
  if (isOneOf(current.name, names[moment])) return 'already';
  if (current.category === 'new') return 'yes';
  // Between two statuses of one category only this is known to be forwards: from where the factory put it itself.
  return current.category === 'indeterminate' && moment === 'review' && isOneOf(current.name, names.started) ? 'yes' : 'further';
}

/** On plain data. The names are tried in order, and for each the first transition that leads there and may be taken. */
export function decideMove(current: JiraStatus, transitions: readonly JiraTransition[], moment: Moment, names: StatusNames): MoveDecision {
  const may = mayMove(current, moment, names);
  if (may !== 'yes') return { result: may };
  const [done, asks]: [string[], { name: string; fields: string[] }[]] = [[], []];
  const withinCategory = moment === 'review' && isOneOf(current.name, names.started);
  for (const name of names[moment]) {
    for (const transition of transitions.filter(({ to }) => same(to.name, name))) {
      const { to } = transition;
      if (to.category === 'done') done.push(to.name);
      else if (rank(to.category) < rank(current.category) || (to.category === current.category && !withinCategory)) continue;
      else if (transition.asks.length > 0) asks.push({ name: to.name, fields: transition.asks });
      else return { result: 'move', transition };
    }
  }
  return { result: 'no-transition', done: [...new Set(done)], asks };
}

/**
 * Moves an issue by one transition, or says why not. `tell` is the comment for the issue when its workflow offers no way:
 * the caller posts it once per ticket and moment. Throws when Jira refuses a call or gives no answer.
 */
export async function moveIssue(jira: Jira, { site, issueId, key }: { site: string; issueId: string; key: string }, moment: Moment, names: StatusNames): Promise<{ move: IssueMove; tell?: string }> {
  const issue = await jira.issue(issueId);
  if (issue === undefined) throw new Error(`Jira shows no issue ${key} of ${site} to the account of the token, so its status was not changed. It may be deleted, or the account may have lost its access.`);
  const move = { site, key, from: visible(issue.status.name) };
  // Without a second call when nothing may move anyway.
  const may = mayMove(issue.status, moment, names);
  if (may !== 'yes') return { move: { ...move, result: may } };
  const decided = decideMove(issue.status, await jira.transitions(issueId), moment, names);
  if (decided.result === 'move') {
    await jira.transition(issueId, decided.transition.id);
    return { move: { ...move, result: 'moved', to: visible(decided.transition.to.name) } };
  }
  if (decided.result !== 'no-transition') return { move: { ...move, result: decided.result } };
  return { move: { ...move, result: 'no-transition' }, tell: noTransitionComment(names[moment], decided) };
}

const quoted = (names: readonly string[]): string => {
  const all = names.map(name => `"${visible(name)}"`);
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} or ${all.at(-1)}`;
};

/** The comment on an issue whose workflow offers no way: the names looked for, and what stood in the way. */
export function noTransitionComment(names: readonly string[], { done, asks }: { done: readonly string[]; asks: readonly { name: string; fields: readonly string[] }[] }): string {
  const why = [
    ...(done.length > 0 ? [`${quoted(done)} counts as done here, and the factory does not move a ticket to done.`] : []),
    ...asks.map(({ name, fields }) => `The transition to "${visible(name)}" asks for ${fields.length === 1 ? 'the field' : 'the fields'} ${fields.map(field => `"${visible(field)}"`).join(', ')}, which the factory does not fill in.`),
  ];
  return (
    `The Willy Wozka software factory did not change the status of this issue: it looked for a transition to ${quoted(names)}, and there is none it can take from the present status.` +
    `${why.length > 0 ? ` ${why.join(' ')}` : ''} Its work goes on. Move the issue by hand, or name another status under \`status\` in the machine configuration.`
  );
}
