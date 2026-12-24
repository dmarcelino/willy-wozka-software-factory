# Spec Delta

## ADDED Requirements

### Requirement: Archon gets the factory's Codex
The factory SHALL start Archon so that every Codex it starts is the program of the active release that runs it in a sandbox. Archon SHALL NOT find or use a Codex installed on the host, or the developer's sign-in to it.

#### Scenario: Escape: Codex is installed on the host
- **WHEN** a Codex is in a place where Archon looks for one, and a workflow with a step for Codex runs
- **THEN** that program is not started
- **AND** control: Archon started without the factory's setting starts it

#### Scenario: Archon's settings file names another
- **WHEN** the `.env` file in the factory's Archon data names another program for Codex
- **THEN** the factory does not start Archon, and names the file and the variable

#### Scenario: After an update
- **WHEN** the factory has been updated
- **THEN** the next step of Codex uses the program of the new release
