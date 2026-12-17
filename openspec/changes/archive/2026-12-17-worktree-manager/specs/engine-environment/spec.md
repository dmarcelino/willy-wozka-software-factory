# Spec Delta

## ADDED Requirements

### Requirement: Git started by Archon follows the factory's settings
The factory SHALL start Archon so that every git it starts ignores the git settings of the user and of the machine, and runs no hooks and no file-system monitor.

#### Scenario: The user has a hooks folder
- **WHEN** the user's git settings name a hooks folder, and a step of a workflow makes a commit
- **THEN** no hook runs

#### Scenario: The repo names a monitor
- **WHEN** the configuration of the repo a run works in names a file-system monitor
- **THEN** git started by that run does not start it
