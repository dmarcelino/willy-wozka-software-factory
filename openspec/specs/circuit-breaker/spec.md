# circuit-breaker Specification

## Purpose

A hard stop per ticket: when the factory starts too many runs or posts too many comments on one ticket, it pauses that ticket until the developer lets it go on, so that a loop cannot use up the developer's subscription.

## Requirements

### Requirement: Limits per ticket
The factory SHALL count, per ticket, the runs it starts and the comments it is about to post. A ticket SHALL be paused when a run or a comment would make more runs or comments within any hour, or within any 24 hours, than the limits of the machine configuration allow. The run or comment that would go over SHALL NOT happen.

#### Scenario: Comments in a loop
- **WHEN** the limits are the defaults, and the factory has posted 10 comments on a ticket within the last hour and is asked for another
- **THEN** that comment is not posted, the ticket is paused, and the step fails and says why

#### Scenario: A slow loop
- **WHEN** the limits are the defaults, and the factory has started 20 runs on a ticket within the last 24 hours, never more than 5 in one hour, and a 21st is asked for
- **THEN** the run is not started, and the ticket is paused

#### Scenario: Under the limits
- **WHEN** the limits are the defaults, and the factory has posted 9 comments on a ticket within the last hour
- **THEN** a tenth is posted

#### Scenario: Limits set by the developer
- **WHEN** the machine configuration allows 3 comments an hour, and the factory has posted 3 on a ticket within the last hour
- **THEN** a fourth is not posted, and the ticket is paused

#### Scenario: A limit changed while the factory runs
- **WHEN** the developer raises the hourly limit for comments in the machine configuration while a workflow runs
- **THEN** the next comment of that workflow is counted against the new limit

#### Scenario: Another ticket
- **WHEN** one ticket is paused
- **THEN** the counts and the runs of every other ticket are as they were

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

### Requirement: The pause is told once
When a ticket is paused, the factory SHALL post one notice on the ticket's issue that says that the factory stopped, why, and that the developer can let it go on. The notice SHALL be fixed text of the factory with no text of an agent or of GitHub in it, and SHALL be recognised as the factory's own. It SHALL be posted at most once per pause.

#### Scenario: The notice
- **WHEN** a ticket is paused because of too many comments
- **THEN** one comment on its issue says so, and the poller makes no event of it

#### Scenario: Paused again
- **WHEN** the step that paused a ticket is repeated
- **THEN** no second notice is posted

#### Scenario: The notice cannot be posted
- **WHEN** GitHub refuses the notice
- **THEN** the ticket stays paused, and the step's error says that the notice was not posted

### Requirement: Only the developer ends a pause
A pause SHALL end only with `wozka resume <ticket>` on the developer's machine, or with a request for it that the developer confirmed in a terminal. Nothing read from GitHub or Jira SHALL end it. The command SHALL say how many events of the ticket wait. Runs and comments before the end of the pause SHALL no longer count.

#### Scenario: Resumed
- **WHEN** the developer runs `wozka resume 12` for a paused ticket on which three comments came during the pause
- **THEN** the pause ends, the command says that three events wait, and the ticket may again post as many comments within the next hour as its limit allows

#### Scenario: Not paused
- **WHEN** the developer runs `wozka resume 12` for a ticket that is not paused
- **THEN** nothing changes, and the command says so with code 0

#### Scenario: A comment cannot end it
- **WHEN** someone who can start work comments `resume` on a paused ticket
- **THEN** the ticket stays paused

#### Scenario: Two repos with the same number
- **WHEN** two watched repos each have a ticket 12 and the developer runs `wozka resume 12`
- **THEN** it is refused as unclear, nothing changes, and the message shows how to name the ticket with its repo

#### Scenario: Escape: asked for through the MCP server
- **WHEN** a session asks the MCP server to resume a paused ticket
- **THEN** the ticket stays paused, and a request waits
- **AND** control: the developer confirms the request in a terminal, and the pause ends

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
