# Spec Delta

## MODIFIED Requirements

### Requirement: Git on this machine is tested
The smoke test SHALL check, with the git of the machine, that creating, updating, committing in and removing a worktree runs none of the programs an agent planted in it. The check SHALL fail when it cannot show that the planted programs would have run without the factory's protection.

#### Scenario: Git follows something new
- **WHEN** a planted program runs during the check, for example after a change in git
- **THEN** the installation or update fails as with any other failed check

#### Scenario: The trap does not work
- **WHEN** plain git does not run the planted programs either
- **THEN** the check fails and does not count as passed

#### Scenario: No connection needed
- **WHEN** the smoke test runs without a connection to the internet
- **THEN** this check can pass

### Requirement: Git LFS on this machine is tested
When the machine has `git-lfs`, the smoke test SHALL check that a worktree gets the real content of an LFS file, that a new one is uploaded, and that a program or address planted in the repo is used for neither. Without `git-lfs` the check SHALL be left out without a warning.

#### Scenario: git-lfs is installed
- **WHEN** an update runs on a machine with `git-lfs`
- **THEN** the check runs, without a connection to the internet

#### Scenario: git-lfs is not installed
- **WHEN** an update runs on a machine without `git-lfs`
- **THEN** the update goes on, and nothing is said about LFS
