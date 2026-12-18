# run-admission Specification

## Purpose

The one check an event passes before a run may start for it: the event is new, a comment in it is not the factory's own or one it may have written, and the ticket is neither paused nor over its limits. The check and the record of the run are one step, so nothing is handled twice.

## Requirements

### Requirement: An event starts at most one run
Admitting an event for a run SHALL, in one transaction, check the event, count the run for the circuit breaker, and mark the event done. An event that is done or set aside SHALL NOT be admitted.

#### Scenario: Two processes, one run
- **WHEN** two processes ask at the same moment to admit the same new event
- **THEN** exactly one of them is admitted, and the other is told that the event was handled already

#### Scenario: Admitted once
- **WHEN** an event was admitted and the same event is asked for again
- **THEN** it is refused as handled already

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
