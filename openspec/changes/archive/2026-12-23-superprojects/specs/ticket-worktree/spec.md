# Spec Delta

## MODIFIED Requirements

### Requirement: One worktree per ticket
A ticket SHALL have at most one worktree of each of its repos, the first in a folder that follows from its tracker and key and those of a superproject's submodules inside it, each with a branch of its own that is checked out in no other worktree. Asking again SHALL return the same worktree with everything in it.

#### Scenario: Asked for again
- **WHEN** a worktree is asked for a ticket that has one, with changes that are not committed
- **THEN** the same folder and branch are returned and the changes are still there

#### Scenario: Two processes ask at the same moment
- **WHEN** two processes ask for the worktree of the same ticket at the same moment
- **THEN** both get the same one

#### Scenario: The same number in two repos
- **WHEN** ticket 12 of two repos is worked on
- **THEN** each has its own folder

#### Scenario: A name that would leave the folder
- **WHEN** a repo, tracker or key holds `..` or another part that is not a plain name
- **THEN** the call is refused and nothing is made

#### Scenario: A superproject
- **WHEN** a worktree is asked for ticket 12 of a superproject with two listed submodules
- **THEN** one folder is returned, with the superproject's worktree and the two others in the submodules' folders
