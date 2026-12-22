# Spec Delta

## MODIFIED Requirements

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
