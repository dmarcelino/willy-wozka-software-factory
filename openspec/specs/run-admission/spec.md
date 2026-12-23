# run-admission Specification

## Purpose

The one check an event passes before a run may start for it: the event is new, a comment in it is not the factory's own or one it may have written, and the ticket is neither paused nor over its limits. The check and the record of the run are one step, so nothing is handled twice.

## Requirements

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

### Requirement: Whose a comment is, checked before the run
An event that a comment caused, whatever its kind, SHALL be refused when, at the time of the check, that comment is known as the factory's own. The refusal SHALL set the event aside. Which comment caused an event SHALL be taken from the event's record of it, never from the form of its key.

#### Scenario: Recognised between the poller and the run
- **WHEN** the poller recorded an event of a comment, and before a run is admitted the factory confirms that comment as its own
- **THEN** no run is admitted for it, and the event is set aside

#### Scenario: An approval by comment
- **WHEN** the poller recorded an approval that a comment caused, and that comment is then confirmed as the factory's own
- **THEN** no run is admitted for the approval, and it is set aside

#### Scenario: A comment of the developer
- **WHEN** the event is of a comment the developer wrote, and the ticket is not paused
- **THEN** a run is admitted

### Requirement: A paused ticket admits nothing
An event of a paused ticket SHALL NOT be admitted, and SHALL stay new. An event that would take the ticket over its limits SHALL NOT be admitted, SHALL pause the ticket, and SHALL stay new.

#### Scenario: Over the limit
- **WHEN** the limits are the defaults, a ticket had 5 runs admitted within the last hour, and a sixth event is asked for
- **THEN** it is not admitted, the ticket is paused, and the event is still new after `wozka resume`

### Requirement: The parallel limit is part of the admission
The admission SHALL refuse an event when the runs recorded as running on the machine already reach the parallel limit it is given. Such an event SHALL stay new, and nothing SHALL be counted for the circuit breaker.

#### Scenario: Full
- **WHEN** the limit is 1, one run is recorded as running, and an event of another ticket is asked for
- **THEN** it is not admitted, the caller is told that the limit is reached, the event is still new, and no run is counted for that ticket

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

### Requirement: One admission covers earlier waiting comments
An admission SHALL be able to name earlier new comment events of the same ticket that it covers. In the same transaction, each that is new SHALL be marked done, or set aside when its comment is known as the factory's own. One that is not new SHALL be left as it is.

#### Scenario: Two answers
- **WHEN** comment events 41 and 42 of a ticket are new, and 42 is admitted covering 41
- **THEN** both are done, and one run is counted

#### Scenario: A covered comment that is the factory's own
- **WHEN** 41 is known as the factory's own when 42 is admitted covering it
- **THEN** 41 is set aside, not done

### Requirement: The budget is part of the admission
The admission SHALL refuse a run while the budget holds runs, for a share of the plan or for the cap on runs, and say for what and until when. The event SHALL stay as it was, and nothing SHALL be counted for the circuit breaker. The check and the record of the run SHALL be one transaction, so that two processes cannot both take the last run under the cap.

#### Scenario: Held
- **WHEN** the weekly share is reached and an event is asked for
- **THEN** it is not admitted, the caller is told the weekly limit and its reset, the event is still new, and no run is counted for that ticket

#### Scenario: The last run under the cap
- **WHEN** 99 of 100 runs were admitted in 24 hours, and two processes ask at the same moment for events of different tickets
- **THEN** exactly one is admitted
