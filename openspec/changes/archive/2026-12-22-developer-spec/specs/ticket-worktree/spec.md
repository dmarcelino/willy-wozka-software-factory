# Spec Delta

## ADDED Requirements

### Requirement: A new branch from a developer's spec
When the caller names the commit of a developer's spec and where it was fetched from, the worktree SHALL start from that exact commit, on a new branch of the factory's own named as for a worktree from the base branch, and SHALL record that branch as the factory's. The spec's own branch SHALL NOT be checked out, changed or pushed.

#### Scenario: A spec pull request of the repo
- **WHEN** a worktree is made for spec pull request 57 "Export orders", whose branch `ana/export-orders` is at commit `a1`
- **THEN** its worktree is on `wozka/57-export-orders` at `a1`, and `ana/export-orders` is unchanged

#### Scenario: Escape: a spec pull request from a fork named like a branch of the repo
- **WHEN** spec pull request 58 comes from a fork's branch `main-docs`, and the repo has a branch `main-docs` too
- **THEN** the worktree holds the fork's commit, on `wozka/58-<title>`, and the repo's `main-docs` is unchanged
- **AND** control: the worktree of a spec pull request from the repo's own branch also starts on a new branch of the factory's

#### Scenario: The commit is not the one fetched
- **WHEN** the ref fetched for the spec no longer holds the named commit, and the commit is not in the clone
- **THEN** the call fails and names the commit, and no worktree is made

### Requirement: The worktree of a terminal spec
A terminal spec's worktree SHALL start from the latest commit of the base branch on the branch `wozka/spec-<name>`, as for any ticket whose key is `spec-<name>` and whose title is empty.

#### Scenario: Started
- **WHEN** `wozka spec start github.com/acme/webshop export-orders` runs
- **THEN** the worktree is on `wozka/spec-export-orders` at the latest base branch, recorded as the factory's branch
