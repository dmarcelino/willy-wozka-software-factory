# Spec Delta

## MODIFIED Requirements

### Requirement: Brought up to date by a merge
On request the factory SHALL merge the latest commit of the base branch into the ticket's branch, and SHALL tell the caller whether anything changed. Existing commits SHALL stay as they are. The caller names the author of the merge commit.

#### Scenario: The base branch has moved
- **WHEN** the base branch has new commits that do not conflict
- **THEN** the worktree holds both the ticket's changes and those commits
- **AND** every commit the ticket's branch had is still in it, so that it can be pushed without force

#### Scenario: Nothing new
- **WHEN** the ticket's branch holds the latest commit of the base branch already
- **THEN** nothing changes, and the caller is told so

#### Scenario: Changes that are not committed
- **WHEN** the worktree holds changed or new files that are not committed and not ignored
- **THEN** the update is refused and nothing changes

#### Scenario: Text for a host step
- **WHEN** the only files that are not committed are in `.wozka/out/`
- **THEN** the update is made, and those files are unchanged
