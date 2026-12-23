# Spec Delta

## ADDED Requirements

### Requirement: The budget is part of the admission
The admission SHALL refuse a run while the budget holds runs, for a share of the plan or for the cap on runs, and say for what and until when. The event SHALL stay as it was, and nothing SHALL be counted for the circuit breaker. The check and the record of the run SHALL be one transaction, so that two processes cannot both take the last run under the cap.

#### Scenario: Held
- **WHEN** the weekly share is reached and an event is asked for
- **THEN** it is not admitted, the caller is told the weekly limit and its reset, the event is still new, and no run is counted for that ticket

#### Scenario: The last run under the cap
- **WHEN** 99 of 100 runs were admitted in 24 hours, and two processes ask at the same moment for events of different tickets
- **THEN** exactly one is admitted

## MODIFIED Requirements

### Requirement: A run is continued at most once
A done event SHALL be admitted again for the run that continues its latest run, and each run SHALL be continued at most once: for the workflow that a triage run routed the ticket to, or for the same workflow when the run ended because the factory stopped, was killed, an update began, or it met a limit of the Claude plan and its wait is over. The admission SHALL check and count as any admission does, in one transaction.

#### Scenario: The routed workflow
- **WHEN** triage of a trigger event routed the ticket to `bugfix`
- **THEN** the event is admitted again for `bugfix`, and asking once more is refused as handled already

#### Scenario: Another workflow than the routed one
- **WHEN** triage routed the event to `bugfix`, and an admission asks for `story`
- **THEN** it is refused as handled already

#### Scenario: After Ctrl-C
- **WHEN** a triage run was cancelled because `wozka watch` was stopped
- **THEN** at the next start its event is admitted again for `triage`

#### Scenario: After a limit
- **WHEN** a `bugfix` run ended at a limit of the plan and waits until 15:00
- **THEN** before 15:00 its event is not admitted, and after it is admitted again for `bugfix`, once

#### Scenario: A run that ended otherwise
- **WHEN** the latest run of an event failed, or succeeded without routing
- **THEN** the event is refused as handled already

#### Scenario: Counted again
- **WHEN** continuing would take the ticket over its limits
- **THEN** it is not admitted, and the ticket is paused
