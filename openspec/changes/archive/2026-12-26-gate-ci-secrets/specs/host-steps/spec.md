# Spec Delta

## MODIFIED Requirements

### Requirement: Some changes are never committed
The factory SHALL refuse a commit, change nothing and name the files when the worktree has a change in `.github/workflows/` or `.github/actions/`, a change to a file by which another CI system that the factory knows decides what it runs, a changed or deleted submodule that has no worktree of the ticket's, a changed `.gitmodules` file in a repo with submodules, a git repo in one of its folders that is no worktree of the ticket's own, or a Git LFS pointer to a file that is not there.

#### Scenario: A workflow of CI
- **WHEN** an agent changed `.github/workflows/test.yml` and other files
- **THEN** nothing is committed, and the refusal names that file

#### Scenario: Escape: an action of the repo
- **WHEN** an agent changed `.github/actions/setup/action.yml`, which a workflow with secrets uses
- **THEN** nothing is committed, and the refusal names that file
- **AND** control: a change to `scripts/setup.sh` is committed

#### Scenario: Escape: another CI system
- **WHEN** an agent added `.gitlab-ci.yml`, or changed `.CircleCI/config.yml` in another spelling
- **THEN** nothing is committed, and the refusal names that file
- **AND** control: `docs/gitlab-ci.yml` is committed

#### Scenario: A repo inside the worktree
- **WHEN** an agent left a cloned repo in the folder `vendor/tool`
- **THEN** nothing is committed, and the refusal names that folder

#### Scenario: Another address for a submodule
- **WHEN** a repo has a submodule and an agent changed its address in `.gitmodules`
- **THEN** nothing is committed, and the refusal names `.gitmodules`

#### Scenario: A pointer written by hand
- **WHEN** an agent wrote a pointer to a file that does not exist, under a name that the repo keeps in LFS
- **THEN** nothing is committed, and the refusal names that file

#### Scenario: A file that only looks like a pointer
- **WHEN** an agent wrote the same text under a name that the repo does not keep in LFS
- **THEN** it is committed as an ordinary file

#### Scenario: The base branch changed a workflow
- **WHEN** the base branch was merged into the ticket's branch and brought a changed workflow file along
- **THEN** later commits of the ticket are not refused for that file

#### Scenario: A submodule without a worktree
- **WHEN** a superproject has a submodule that is not listed, and an agent put files into its folder
- **THEN** nothing is committed, and the refusal names that folder
