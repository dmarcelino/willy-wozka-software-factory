# Spec Delta

## ADDED Requirements

### Requirement: The replies of one step count once
The replies and the general answer that one `reply` step posts SHALL count as one comment for the circuit breaker. They SHALL count before the first of them is posted. A step repeated after a kill SHALL NOT count again for replies it was counted for.

#### Scenario: A review with ten comments
- **WHEN** the limits are the defaults, the factory posted 5 comments on a ticket within the last hour, and a fix run replies to ten review comments
- **THEN** all ten replies are posted, and the ticket has 6 comments counted within the hour

#### Scenario: At the limit
- **WHEN** the factory posted 10 comments on a ticket within the last hour, and a fix run's `reply` step starts
- **THEN** no reply is posted, the ticket is paused, and the step fails and says why

#### Scenario: Repeated after a kill
- **WHEN** the factory is killed after the step was counted and two replies were posted, and the step is repeated
- **THEN** the remaining replies are posted, and the count is as before the repeat

## MODIFIED Requirements

### Requirement: A comment counts before it is posted
A comment SHALL count from the moment the factory records it before posting, also when GitHub then refuses it or the factory is killed. The notice of a pause, the comment that closes a ticket's pull request because its issue was closed, and the notice that a ticket's pull request was closed without a merge SHALL NOT count.

#### Scenario: Killed while posting
- **WHEN** the factory is killed after recording a comment and before GitHub answered
- **THEN** that comment counts

#### Scenario: The comments of the close stage
- **WHEN** the factory posted 10 comments on a ticket within the last hour, and its issue is then closed while its pull request is open
- **THEN** the closing comment is posted, and the ticket has 10 comments counted within the hour

### Requirement: A paused ticket is left alone
While a ticket is paused, the factory SHALL start no run for it and post no comment on it, except the notice of the pause, the comment that closes its pull request because its issue was closed, and the notice that its pull request was closed without a merge. Ending a ticket and starting it over are no runs, and SHALL happen while it is paused. Events of the ticket SHALL still be recorded, and SHALL wait.

#### Scenario: The developer comments on a paused ticket
- **WHEN** the developer comments on a paused ticket
- **THEN** an event is recorded, and no run starts for it while the ticket is paused

#### Scenario: A workflow asks for a comment
- **WHEN** a host step is asked to post a comment on a paused ticket
- **THEN** nothing is posted, and the step fails and names the pause and the command that ends it

#### Scenario: The issue closed on a paused ticket
- **WHEN** the issue of a paused ticket is closed while its pull request is open
- **THEN** the pull request gets the closing comment and is closed, and the ticket ends
