# ticket-dispatch Specification

## Purpose
Turns the events the poller recorded into runs: which event of which ticket starts which run, in which order, and what happens to events that no piece acts on yet.

## Requirements

### Requirement: Which events start runs
The factory SHALL start a run only for these: a trigger event of a ticket in `triage`; a comment event of a ticket in `triage` or `questions`; the chosen workflow of a ticket in `spec` whose event was routed and not yet run; a comment event of a ticket in `spec` or `build` whose latest run for work failed, reached its time limit, or was refused because the repo has files that wait for the developer's approval; a review or comment event of a ticket in `review`. A close of the issue of a ticket in `triage` or `questions` SHALL end the ticket. A merge event, or a close event of the issue, of a ticket in `spec`, `spec-approval`, `build` or `review` SHALL end it, and a close event of its pull request without a merge, of a ticket in `build` or `review`, SHALL start it over, as the close stage says. Every other event SHALL stay new and start nothing.

#### Scenario: A review before any pull request exists
- **WHEN** a ticket in `questions` gets an approval or review event
- **THEN** nothing starts, and the event stays new

#### Scenario: A comment after routing
- **WHEN** the developer comments on a ticket in `spec` whose run has not failed
- **THEN** no triage starts, and the event stays new for the review loop

#### Scenario: A comment after a failed run
- **WHEN** the developer comments on a ticket in `build` whose `bugfix` run failed
- **THEN** a run of `bugfix` starts for that comment

#### Scenario: A comment after the approval
- **WHEN** the developer approves the files that a `bugfix` run of a ticket in `build` was refused for, and then comments
- **THEN** a run of `bugfix` starts for that comment

#### Scenario: A comment during the work
- **WHEN** the developer comments on a ticket in `build` while its run is active
- **THEN** nothing more starts, and the event stays new

#### Scenario: A review in review
- **WHEN** a colleague with write access submits a review on the pull request of a ticket in `review`
- **THEN** a run of `review-fix` starts for that review

#### Scenario: A merge
- **WHEN** the pull request of a ticket in `review` is merged
- **THEN** no run starts, and the ticket ends

#### Scenario: A pull request closed without a merge
- **WHEN** the pull request of a ticket in `review` is closed without a merge
- **THEN** no run starts, and the ticket moves to `questions`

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

### Requirement: A failed run of a routed ticket is said
When a run for work of a routed ticket fails or reaches its time limit, `wozka watch` SHALL print a line with the ticket, the workflow and the first line of the reason, and the factory SHALL tell the ticket as the work rules, or for a fix run the review loop, say. A run that succeeded without the ticket reaching `review` SHALL be said in `wozka watch` too.

#### Scenario: A failure
- **WHEN** a `bugfix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `bugfix` and why

#### Scenario: No pull request
- **WHEN** a workflow of the developer's succeeds without opening a pull request
- **THEN** `wozka watch` says that the ticket did not reach review, and nothing is posted

#### Scenario: A fix run fails
- **WHEN** a `review-fix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `review-fix` and why, and the pull request gets the review loop's notice
