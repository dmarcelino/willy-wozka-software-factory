# Spec Delta

## ADDED Requirements

### Requirement: A ticket can have several worktrees
The state SHALL record for each worktree of a ticket its repo, its folder within the ticket's, its branch and base branch, how far its making, updating or removing got, and whether it is only for reading. A worktree recorded by the previous version SHALL count as the ticket's first.

#### Scenario: Brought up to date
- **WHEN** a state store of the previous version with a ticket in `review` is brought up to date
- **THEN** the ticket has its one worktree, with the same folder and branch, and its work goes on

#### Scenario: A branch in use
- **WHEN** a second ticket asks for a branch that a submodule's worktree of another ticket is on
- **THEN** it is refused, and names the other ticket

### Requirement: How a pull request ended is kept
The state SHALL record of each pull request of a ticket whether it is open, was merged, or was closed without a merge. One that is opened again SHALL count as open.

#### Scenario: Merged and closed
- **WHEN** one pull request of ticket 12 was merged and another closed, and the factory is started again
- **THEN** it still knows which was which

#### Scenario: From before
- **WHEN** a store of the previous version holds a pull request that is not open any more
- **THEN** how it ended is unknown, and nothing takes it for merged
