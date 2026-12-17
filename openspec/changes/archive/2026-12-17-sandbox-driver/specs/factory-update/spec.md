# Spec Delta

## ADDED Requirements

### Requirement: The ticket sandbox is tested
When a sandbox can be made, the smoke test SHALL also make one in the way a ticket gets it. It SHALL check that a program in it cannot change the host's git data unnoticed, that Claude's address cannot be reached past sbx's proxy, that a registry on its list accepts no sending, and that Archon's way to start Claude Code ends up in that sandbox. It SHALL use no model.

#### Scenario: The `.git` file can be changed unnoticed
- **WHEN** a program with root in the sandbox changes the worktree's `.git` file on the host and the new version does not restore it
- **THEN** the update fails as with any other failed check

#### Scenario: Claude Code starts on the host
- **WHEN** the program Archon starts in the place of Claude Code does not answer from the sandbox
- **THEN** the update fails

#### Scenario: The attempt was not made
- **WHEN** a check cannot show that its attempt was made in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The image cannot be downloaded
- **WHEN** the image with Claude Code cannot be downloaded
- **THEN** these checks are named as not run, with the reason, and the update goes on

#### Scenario: Interrupted during these checks
- **WHEN** an update was interrupted while this sandbox existed, and the user runs the update again
- **THEN** that sandbox is removed and no other
