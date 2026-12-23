// The fixed texts of pull request tickets: docs/pull-requests.md, design decision 9 of existing-pull-requests. Nothing of
// an agent or of GitHub is in them.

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

/** What the workflows for pull requests are called. Neither is tagged for triage: only the dispatcher starts them. */
export const PR_FIX_WORKFLOW = 'pr-fix';
export const PR_CHECK_WORKFLOW = 'pr-check';
