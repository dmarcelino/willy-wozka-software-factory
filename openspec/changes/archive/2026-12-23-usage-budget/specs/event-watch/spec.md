# Spec Delta

## ADDED Requirements

### Requirement: Held runs are named
`wozka watch` SHALL say on standard error, once for each hold while it runs, that no run starts, for what and until when, and on standard output when runs start again. When a run ends at a limit, its line SHALL say that it is continued by itself and from when.

#### Scenario: Held during a pass
- **WHEN** the weekly share is reached while `wozka watch` runs
- **THEN** one line says that no run starts until the reset, with the time and `budget.weekly`, and later passes do not repeat it

#### Scenario: A run at a limit
- **WHEN** a `bugfix` run of ticket 12 meets the five-hour limit
- **THEN** a line names ticket 12, `bugfix`, the limit and from when it goes on, and does not say that it failed
