# ticket-dispatch Specification

## Purpose
Turns the events the poller recorded into runs: which event of which ticket starts which run, in which order, and what happens to events that no piece acts on yet.

## Requirements

### Requirement: Which events start runs
The factory SHALL start a run only for these: a trigger event of a ticket in `triage`; a comment event of a ticket in `triage` or `questions`; the chosen workflow of a ticket in `spec` whose event was routed and not yet run. A close of the issue of a ticket in `triage` or `questions` SHALL end the ticket. Every other event SHALL stay new and start nothing.

#### Scenario: A review before any pull request exists
- **WHEN** a ticket in `questions` gets an approval or review event
- **THEN** nothing starts, and the event stays new

#### Scenario: A comment after routing
- **WHEN** the developer comments on a ticket in `spec`
- **THEN** no triage starts, and the event stays new for the review loop

### Requirement: Tickets that are pull requests wait
A ticket whose trigger was on a pull request SHALL NOT be triaged. Its events SHALL stay new, and `wozka watch` SHALL say once per ticket that pull requests are not worked on yet.

#### Scenario: A Dependabot pull request
- **WHEN** the developer labels and assigns a pull request
- **THEN** no run starts, and `wozka watch` says once that it is left for later

### Requirement: Order and fairness
Events SHALL be taken per ticket, oldest ticket first. A ticket SHALL have at most one run at a time. When the engine answers that the machine is full or the ticket is paused, the event SHALL stay new and be tried at a later pass.

#### Scenario: More tickets than places
- **WHEN** `parallel` is 2 and three tickets are triggered in one pass
- **THEN** the two oldest start, and the third starts at a pass after one of them ended

#### Scenario: A paused ticket
- **WHEN** a ticket is paused by the circuit breaker
- **THEN** its events stay new, and start once `wozka resume` ended the pause

### Requirement: Refusals before the admission are said and tried again
When the engine refuses a start before the admission, the event SHALL stay new, `wozka watch` SHALL name the ticket and the message once per message, and the start SHALL be tried again at a later pass.

#### Scenario: A token that expired
- **WHEN** the repo's token is refused at the start of a triage
- **THEN** `wozka watch` says so once with what to do, and the triage starts at a pass after the token works
