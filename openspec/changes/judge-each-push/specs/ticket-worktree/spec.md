# Spec Delta

## MODIFIED Requirements

### Requirement: A pull request's branch is followed
Before each run of a pull request ticket, the worktree SHALL be brought to the latest commit of the pull request's branch on GitHub, or, when the caller names a fix branch of the factory's that GitHub has and that holds that commit, to the latest commit of the fix branch: commits of the worktree that GitHub does not have SHALL be dropped, and files that are not committed SHALL be removed.

#### Scenario: Rebased by its author
- **WHEN** the branch on GitHub was rebased since the last run
- **THEN** the worktree holds the new commit, with no merge of the old one

#### Scenario: Leftovers of a check
- **WHEN** a `pr-check` run left build output in the worktree
- **THEN** the next run starts without it

#### Scenario: A fix that waits beside the branch
- **WHEN** the branch of pull request 51 is at commit `d1`, and `wozka/pr-51-fix` on GitHub is at `f1`, a commit on top of `d1`
- **THEN** the worktree holds `f1`, and nothing is said to be dropped

#### Scenario: Escape: a fix branch that does not hold the head
- **WHEN** the branch of pull request 51 moved to `d2`, which `wozka/pr-51-fix` does not hold
- **THEN** the worktree holds `d2`, with nothing of the fix branch
- **AND** control: when the fix branch holds `d2`, the worktree holds the fix branch's commit

#### Scenario: The fix branch is gone
- **WHEN** GitHub deleted `wozka/pr-51-fix` after its merge
- **THEN** the worktree holds the latest commit of the pull request's branch
