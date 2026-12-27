// The fixed texts of pull request tickets: docs/pull-requests.md, design decision 9 of existing-pull-requests. Nothing of
// an agent or of GitHub is in them, apart from the path of a workflow file that has only plain characters.

/** The verdicts an agent may choose in `verdict.json`, and the line the factory writes for each. */
export const VERDICTS = {
  ready: '🟢 **Ready to merge**',
  'after-points': '🟠 **Merge after the points below**',
  'do-not-merge': '🔴 **Do not merge**',
} as const;

export type Verdict = keyof typeof VERDICTS;

export const isVerdict = (value: unknown): value is Verdict => typeof value === 'string' && Object.hasOwn(VERDICTS, value);

/** The rights a token needs to read the CI of a private repo. */
export const CI_RIGHTS = ['Commit statuses: Read', 'Actions: Read'] as const;

/** On a pull request whose CI the token may not read. */
export const CI_UNREADABLE_COMMENT =
  'The factory cannot read this pull request\'s CI: its token for this repo needs the rights to read commit statuses and Actions. Nothing was started.';

/** On a fork's pull request: after a verdict on red CI, and in answer to a comment that asks for a change. */
export const FORK_COMMENT = 'This pull request comes from a fork, and the factory cannot push to a fork, so it changed nothing.';

/** On a superproject's pull request: it is worked on in the one worktree of its branch. */
export const SUBMODULES_COMMENT = "The code of this repo's submodules was not there: the factory looked at this pull request alone.";

/** A path of a workflow file that can mislead nobody: no Markdown, no mention, no line break. */
const PLAIN_WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const PLAIN_WORKFLOW_CHARS = 200;
const NAMED_WORKFLOWS = 5;

/**
 * In the comment with the verdict: which workflows failed without a failed job, by their files. At most five are named, and
 * one whose path is not plain is only counted. Design decisions 4 and 5 of read-failed-runs-without-jobs. Undefined for none.
 */
export function failedWorkflowsText(runs: readonly { path: string }[]): string | undefined {
  // One workflow can fail for two events of the same commit.
  const paths = [...new Set(runs.map(({ path }) => path))];
  if (paths.length === 0) return undefined;
  const named = paths.filter(path => path.length <= PLAIN_WORKFLOW_CHARS && PLAIN_WORKFLOW.test(path)).slice(0, NAMED_WORKFLOWS).map(path => `\`${path}\``);
  const more = paths.length - named.length;
  const parts = more > 0 ? [...named, `${more} more`] : named;
  const which = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  if (paths.length === 1) return `${named.length === 1 ? `The workflow ${which}` : 'A workflow'} failed, and GitHub shows no failed job of it. That often means that the workflow could not start. Look at it on GitHub before you merge.`;
  return `${named.length === 0 ? `${more} workflows` : `The workflows ${which}`} failed, and GitHub shows no failed job of them. That often means that a workflow could not start. Look at them on GitHub before you merge.`;
}

/** What the workflows for pull requests are called. Neither is tagged for triage: only the dispatcher starts them. */
export const PR_FIX_WORKFLOW = 'pr-fix';
export const PR_CHECK_WORKFLOW = 'pr-check';
