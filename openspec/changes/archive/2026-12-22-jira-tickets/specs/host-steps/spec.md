# Spec Delta

## ADDED Requirements

### Requirement: Comments on a Jira issue
A comment of the factory for a ticket that is a Jira issue SHALL go on that issue, by the rules for every comment: counted before it is sent, recorded before and after, posted once when a step is repeated, and withdrawn only when Jira clearly refused it. It SHALL go on no other issue. Comments on the ticket's pull requests SHALL stay on GitHub.

#### Scenario: Posted
- **WHEN** a workflow asks for a comment on the issue of `PLAT-7`
- **THEN** the comment is on `PLAT-7`, and the factory recognises it as its own by its id

#### Scenario: A repeated step posts once
- **WHEN** the factory is killed after Jira took a comment and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, and the step returns the id of the first

#### Scenario: A paused ticket
- **WHEN** the circuit breaker pauses `PLAT-7`
- **THEN** the notice of the pause is on `PLAT-7`

#### Scenario: A failed run
- **WHEN** a run of `bugfix` for `PLAT-7` fails
- **THEN** `PLAT-7` gets one comment that the work did not finish and how to start it again

### Requirement: A pull request is linked on the Jira issue
When the factory opened or found a pull request for a ticket with a Jira issue, it SHALL add it to the issue as a link, once per pull request. When Jira refuses the link, the step SHALL succeed and its result SHALL say so.

#### Scenario: Opened
- **WHEN** the code pull request of `PLAT-7` is opened
- **THEN** `PLAT-7` shows one link to it, also when the step is repeated

#### Scenario: Links switched off
- **WHEN** links between issues are switched off in Jira
- **THEN** the pull request is open and recorded, the step succeeds, and its result says that Jira did not take the link

### Requirement: The commits of a Jira ticket name it
Each commit the factory makes for a ticket with a Jira issue SHALL name the issue's key on a line of its own at the end of the message. Text of an agent SHALL NOT be able to leave it out.

#### Scenario: A commit
- **WHEN** the factory commits the work on `PLAT-7`
- **THEN** the last line of the message is `Ticket: PLAT-7`

#### Scenario: A GitHub issue
- **WHEN** the factory commits the work on issue 12
- **THEN** the message has no such line
