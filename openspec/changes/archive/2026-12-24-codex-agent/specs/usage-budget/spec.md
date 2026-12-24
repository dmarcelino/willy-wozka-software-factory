# Spec Delta

## ADDED Requirements

### Requirement: Codex is outside the Claude plan
Before a step of Codex the factory SHALL NOT ask how much of the Claude plan is used, and a limit of that plan SHALL NOT stop the step. New runs SHALL be held by the budget all the same, whichever agents their workflows use, and a run with steps of Codex SHALL count for the cap on runs.

#### Scenario: The plan is used up during a run
- **WHEN** 100% of the five-hour limit is used, and the next step of a run is for Codex
- **THEN** the step runs, and a step of Claude Code after it waits for the reset

#### Scenario: A new run
- **WHEN** runs are held at 83% with a budget of 80, and an event would start a workflow that has only steps of Codex
- **THEN** it does not start before the reset
