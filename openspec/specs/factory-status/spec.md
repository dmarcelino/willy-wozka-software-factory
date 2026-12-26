# factory-status Specification

## Purpose

Shows the developer what the factory is doing and what it waits for, without opening GitHub or Jira.

## Requirements

### Requirement: The state of the factory at a glance
`wozka status` SHALL say whether `wozka watch` runs, list the tickets that have not ended with their stage, their latest run and what they wait for, and name the open requests. It SHALL change nothing and make no network call.

#### Scenario: Work in progress
- **WHEN** ticket 12 is being built and `PLAT-7` waits for an answer
- **THEN** both are listed, one with its running workflow and one as waiting for answers

#### Scenario: A paused ticket
- **WHEN** the circuit breaker paused ticket 12
- **THEN** the list says so, with the command that ends the pause

#### Scenario: Nothing yet
- **WHEN** the factory has no ticket, or no state yet
- **THEN** the command says so with code 0, and makes no state

### Requirement: One ticket in detail
`wozka status <ticket>` SHALL show a ticket's stage, runs with their outcome, pause, waiting events, usage, and the web addresses of its issue and pull requests.

#### Scenario: A ticket in review
- **WHEN** ticket 12 has an open pull request 40 after two runs
- **THEN** both runs with their outcome, the usage so far and the address of pull request 40 are shown

#### Scenario: Unknown
- **WHEN** the factory has no such ticket
- **THEN** the command fails and says so

### Requirement: For scripts
With `--json` the command SHALL print the same as one JSON document. Neither form SHALL hold the title, text or comments of a ticket.

#### Scenario: Escape: codes in a ticket's title
- **WHEN** the title of ticket 12 holds codes that change what a terminal shows
- **THEN** the status does not hold them
- **AND** control: the vouched record does

### Requirement: The use of the plan is shown
`wozka status` SHALL show how much of the five-hour and the weekly limit was used when last read, when each resets, the budget for each, and how many runs of the last 24 hours count for the cap. A figure whose limit has reset since SHALL NOT be shown as current. When runs are held it SHALL say for what and until when. `--json` SHALL give the same.

#### Scenario: Held
- **WHEN** 83% of the five-hour limit is used, the budget is 80, and it resets at 15:00
- **THEN** the status says so, and that no run starts before 15:00

#### Scenario: Not known
- **WHEN** no figure was ever read
- **THEN** the status says that the use of the plan is not known yet, and makes no call to find out

### Requirement: A ticket that waits for a limit says so
A ticket whose run waits for a limit, or whose next run is held by the budget, SHALL be shown as waiting for that, with until when. `wozka status <ticket>` SHALL show the tokens of each run.

#### Scenario: A run that met the limit
- **WHEN** the `bugfix` run of ticket 12 waits for the five-hour limit until 15:00
- **THEN** ticket 12 is shown as waiting for the plan's five-hour limit until 15:00, not as failed or waiting for a comment

#### Scenario: Tokens of a run
- **WHEN** ticket 12 had a triage and a `bugfix` run
- **THEN** the tokens are shown for each, and in total per model

### Requirement: A ticket that waits for a confirmation says so
A ticket whose text waits for a confirmation SHALL be shown as waiting for a comment of someone who can start work, with the reason that its text changed after it was handed over. `--json` SHALL give the same. Nothing of the text SHALL be shown.

#### Scenario: Held after an edit
- **WHEN** ticket 12 waits for a confirmation, and the developer runs `wozka status`
- **THEN** the line of ticket 12 says that it waits for a comment, because its text was changed after the trigger
- **AND** once the developer commented and the next pass read it, that is no longer said
