# Spec Delta

## ADDED Requirements

### Requirement: What is known of the plan is kept
The state SHALL keep, for the five-hour and the weekly limit, how much is used, when it resets and when that was read, and for a run that met a limit until when it waits. It SHALL keep with each measurement of tokens the run it belongs to. It SHALL hold nothing else of the account: no plan, no name, no amount of money.

#### Scenario: After a restart
- **WHEN** the factory is restarted while runs are held until 15:00
- **THEN** they are still held until 15:00

#### Scenario: Usage from before
- **WHEN** a store of an earlier version is opened, with usage that names no run
- **THEN** the ticket's total is as it was, and no run is said to have used it

### Requirement: A run can end at a limit
The fixed list of reasons for the end of a run SHALL hold `usage-limit`, only for a run recorded as interrupted and together with until when it waits.

#### Scenario: Recorded
- **WHEN** a run ended at a limit that resets at 15:00
- **THEN** its record says interrupted, `usage-limit` and 15:00
