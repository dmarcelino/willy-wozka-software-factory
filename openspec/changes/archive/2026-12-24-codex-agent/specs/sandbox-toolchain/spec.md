# Spec Delta

## ADDED Requirements

### Requirement: Codex only where a workflow uses it
A ticket's work sandbox SHALL have Codex when the workflow of a run, or a child workflow of it, has a step for Codex. A sandbox that has it SHALL keep it for the later runs of the ticket. Every other sandbox, and that of a triage, SHALL NOT get it.

#### Scenario: The first run with Codex
- **WHEN** ticket 12 has a sandbox without Codex, and a run starts whose workflow has a step for it
- **THEN** the ticket gets a new sandbox with Codex before Archon starts, and its worktree is unchanged

#### Scenario: A later run without Codex
- **WHEN** the next run of the ticket has no step for Codex
- **THEN** the sandbox is kept

#### Scenario: Nobody uses it
- **WHEN** no workflow has a step for Codex
- **THEN** no sandbox gets Codex, and sandboxes made before the update that brought Codex are kept

### Requirement: Codex in the version of the release
The Codex in a sandbox SHALL be the version that the factory's release names, downloaded from the npm registry for reading and compared with a checksum in the release, before any agent runs. A download that differs SHALL NOT be used. When the release names another version, the next run with a step for Codex SHALL get a new sandbox.

#### Scenario: Installed
- **WHEN** a sandbox with Codex is made
- **THEN** Codex in it reports the version of the release, and the registry is closed again unless the repo's stack opened it

#### Scenario: Another file
- **WHEN** the download does not have the checksum of the release
- **THEN** no agent runs, the sandbox is removed, and the message names Codex and both checksums

#### Scenario: An update
- **WHEN** the factory is updated to a release with another version of Codex
- **THEN** a ticket's next run with a step for Codex gets a new sandbox with that version
