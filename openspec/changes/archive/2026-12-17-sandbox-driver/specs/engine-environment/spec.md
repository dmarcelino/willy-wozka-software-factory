# Spec Delta

## ADDED Requirements

### Requirement: Archon gets the factory's Claude Code
The factory SHALL start Archon so that every Claude Code it starts is the program of the active release that runs it in a sandbox. Archon SHALL NOT find or use a Claude Code installed on the host.

#### Scenario: Claude Code is installed on the host
- **WHEN** the developer has Claude Code installed, and a workflow with an agent step runs
- **THEN** the developer's program is not started

#### Scenario: Archon's settings file names another
- **WHEN** the `.env` file in the factory's Archon data names another program for Claude Code
- **THEN** the factory does not start Archon, and names the file and the variable

#### Scenario: After an update
- **WHEN** the factory has been updated
- **THEN** the next agent step uses the program of the new release
