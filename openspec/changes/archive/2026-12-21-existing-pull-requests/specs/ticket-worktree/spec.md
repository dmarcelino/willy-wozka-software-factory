# Spec Delta

## MODIFIED Requirements

### Requirement: Starting from an existing branch
When the caller names a branch of the repo, the worktree SHALL start from the latest commit of that branch and SHALL be on a branch of that name. When the caller names a pull request whose branch is in another repo, the worktree SHALL start from the pull request's head as the repo itself offers it, on a local branch the factory names for the pull request, and nothing of it SHALL be pushed.

#### Scenario: An existing pull request
- **WHEN** a ticket is a pull request whose branch is `deps/update-lodash`
- **THEN** its worktree holds the latest commit of `deps/update-lodash` and is on a branch of that name

#### Scenario: The branch is the base branch
- **WHEN** the named branch is the base branch itself
- **THEN** the call is refused

#### Scenario: Another ticket has the branch
- **WHEN** the worktree of another ticket is on that branch
- **THEN** the call fails and names the other ticket

#### Scenario: A pull request from a fork
- **WHEN** a ticket is pull request 52, whose branch `patch-1` is in a fork
- **THEN** its worktree holds the head commit of pull request 52, on the branch `wozka/pr-52`, and the repo's own branches are not touched

#### Scenario: Escape: a fork's branch named like one of the repo
- **WHEN** a fork's pull request has the branch `release`, and the repo has a branch `release` too
- **THEN** the worktree holds the fork's head commit, and a push for that ticket is refused
- **AND** control: a pull request from the repo's own branch `release` is pushed to `release`

## ADDED Requirements

### Requirement: A pull request's branch is followed
Before each run of a pull request ticket, the worktree SHALL be brought to the latest commit of the pull request's branch on GitHub: commits of the worktree that GitHub does not have SHALL be dropped, and files that are not committed SHALL be removed.

#### Scenario: Rebased by its author
- **WHEN** the branch on GitHub was rebased since the last run
- **THEN** the worktree holds the new commit, with no merge of the old one

#### Scenario: Leftovers of a check
- **WHEN** a `pr-check` run left build output in the worktree
- **THEN** the next run starts without it
