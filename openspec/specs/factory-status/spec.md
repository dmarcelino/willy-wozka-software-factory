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
