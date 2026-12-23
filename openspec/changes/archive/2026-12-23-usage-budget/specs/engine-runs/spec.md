# Spec Delta

## ADDED Requirements

### Requirement: A run that met a limit of the plan
A run that stopped at a limit of the Claude plan or because of the budget SHALL be ended by the factory, as a cancelled run is, and be recorded as interrupted with the reason `usage-limit` and with until when it waits. A run of Archon's SHALL NOT be left waiting. A cancel, a stop of the factory or the time limit that came first SHALL keep its own outcome.

#### Scenario: The limit is reached
- **WHEN** a step of a run meets the five-hour limit
- **THEN** within a minute Archon's run has ended, the place under `parallel` is free, and the run is recorded as interrupted with `usage-limit`

#### Scenario: Another run of the ticket afterwards
- **WHEN** that run is continued after the reset
- **THEN** Archon starts it in the same worktree without waiting for the earlier one

#### Scenario: The holder is killed
- **WHEN** the process that holds the run is killed right after the step met the limit
- **THEN** the next start records the run as left behind, and it is not continued before the reset
