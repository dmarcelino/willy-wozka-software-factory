# Spec Delta

## ADDED Requirements

### Requirement: The fix branch of a pull request ticket is kept
The state SHALL record for a pull request ticket its fix branch: the name, whether the factory's first push made it, the last commit the factory pushed to it, and the number of the pull request opened from it. It SHALL hold plain names, a commit and a number, never text. A branch that GitHub had before the factory's first push SHALL never count as made by the factory.

#### Scenario: Across a restart
- **WHEN** the factory pushed a fix to `wozka/pr-51-fix`, opened its pull request, and is started again
- **THEN** it still knows the branch, the commit and the pull request, and that it made the branch

#### Scenario: Recorded before the first push
- **WHEN** the factory is killed between the record and its first push to the fix branch, and GitHub does not have the branch
- **THEN** the repeated step pushes it, and the branch counts as made by the factory

#### Scenario: From before
- **WHEN** a store of the previous version is brought up to date
- **THEN** no ticket has a fix branch, and its pull request tickets are as they were

#### Scenario: An older release
- **WHEN** an older release opens a store that holds this record
- **THEN** it refuses the store, as for any form it does not know
