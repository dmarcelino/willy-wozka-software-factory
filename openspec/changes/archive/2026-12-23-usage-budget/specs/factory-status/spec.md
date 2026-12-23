# Spec Delta

## ADDED Requirements

### Requirement: The use of the plan is shown
`wozka status` SHALL show how much of the five-hour and the weekly limit was used when last read, when each resets, the budget for each, and how many runs of the last 24 hours count for the cap. A figure whose limit has reset since SHALL NOT be shown as current. When runs are held it SHALL say for what and until when. `--json` SHALL give the same.

#### Scenario: Held
- **WHEN** 83% of the five-hour limit is used, the budget is 80, and it resets at 15:00
- **THEN** the status says so, and that no run starts before 15:00

#### Scenario: Not known
- **WHEN** no figure was ever read
- **THEN** the status says that the use of the plan is not known yet, and makes no call to find out

### Requirement: A ticket that waits for a limit says so
A ticket whose run waits for a limit, or whose next run is held by the budget, SHALL be shown as waiting for that, with until when. `wozka status <ticket>` SHALL show the tokens of each run.

#### Scenario: A run that met the limit
- **WHEN** the `bugfix` run of ticket 12 waits for the five-hour limit until 15:00
- **THEN** ticket 12 is shown as waiting for the plan's five-hour limit until 15:00, not as failed or waiting for a comment

#### Scenario: Tokens of a run
- **WHEN** ticket 12 had a triage and a `bugfix` run
- **THEN** the tokens are shown for each, and in total per model
