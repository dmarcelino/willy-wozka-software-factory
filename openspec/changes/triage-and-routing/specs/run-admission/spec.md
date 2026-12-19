# Spec Delta

## MODIFIED Requirements

### Requirement: An event starts at most one run
Admitting an event for a run SHALL, in one transaction, check the event, count the run for the circuit breaker, record the run with its workflow as running, and mark the event done. An event that is done or set aside SHALL NOT be admitted, except to continue a run as "A run is continued at most once" says.

#### Scenario: Two processes, one run
- **WHEN** two processes ask at the same moment to admit the same new event
- **THEN** exactly one of them is admitted, and the other is told that the event was handled already

#### Scenario: Admitted once
- **WHEN** an event was admitted and the same event is asked for again
- **THEN** it is refused as handled already

#### Scenario: Killed right after the admission
- **WHEN** the process is killed just after an event was admitted, before Archon was started
- **THEN** the state holds the run of that event, and the next start records it as interrupted

## ADDED Requirements

### Requirement: A run is continued at most once
A done event SHALL be admitted again for the run that continues its latest run, and each run SHALL be continued at most once: for the workflow that a triage run routed the ticket to, or for the same workflow when the run ended because the factory stopped, was killed, or an update began. The admission SHALL check and count as any admission does, in one transaction.

#### Scenario: The routed workflow
- **WHEN** triage of a trigger event routed the ticket to `bugfix`
- **THEN** the event is admitted again for `bugfix`, and asking once more is refused as handled already

#### Scenario: Another workflow than the routed one
- **WHEN** triage routed the event to `bugfix`, and an admission asks for `story`
- **THEN** it is refused as handled already

#### Scenario: After Ctrl-C
- **WHEN** a triage run was cancelled because `wozka watch` was stopped
- **THEN** at the next start its event is admitted again for `triage`

#### Scenario: A run that ended otherwise
- **WHEN** the latest run of an event failed, or succeeded without routing
- **THEN** the event is refused as handled already

#### Scenario: Counted again
- **WHEN** continuing would take the ticket over its limits
- **THEN** it is not admitted, and the ticket is paused

### Requirement: One admission covers earlier waiting comments
An admission SHALL be able to name earlier new comment events of the same ticket that it covers. In the same transaction, each that is new SHALL be marked done, or set aside when its comment is known as the factory's own. One that is not new SHALL be left as it is.

#### Scenario: Two answers
- **WHEN** comment events 41 and 42 of a ticket are new, and 42 is admitted covering 41
- **THEN** both are done, and one run is counted

#### Scenario: A covered comment that is the factory's own
- **WHEN** 41 is known as the factory's own when 42 is admitted covering it
- **THEN** 41 is set aside, not done
