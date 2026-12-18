# Spec Delta

## MODIFIED Requirements

### Requirement: An event starts at most one run
Admitting an event for a run SHALL, in one transaction, check the event, count the run for the circuit breaker, record the run with its workflow as running, and mark the event done. An event that is done or set aside SHALL NOT be admitted.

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

### Requirement: The parallel limit is part of the admission
The admission SHALL refuse an event when the runs recorded as running on the machine already reach the parallel limit it is given. Such an event SHALL stay new, and nothing SHALL be counted for the circuit breaker.

#### Scenario: Full
- **WHEN** the limit is 1, one run is recorded as running, and an event of another ticket is asked for
- **THEN** it is not admitted, the caller is told that the limit is reached, the event is still new, and no run is counted for that ticket
