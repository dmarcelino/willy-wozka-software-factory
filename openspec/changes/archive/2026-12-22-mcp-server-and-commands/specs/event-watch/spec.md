# Spec Delta

## ADDED Requirements

### Requirement: An open request is named
`wozka watch` SHALL say on standard error, once per request while it runs, that a request waits for the developer, what it asks for and the command that confirms it. It SHALL also say it at its start for requests that wait already.

#### Scenario: Asked during a pass
- **WHEN** a session asks through the MCP server to add `rui-acme` to a project while `wozka watch` runs
- **THEN** one line names the request and `wozka requests confirm` with its id, and later passes do not repeat it

#### Scenario: None open
- **WHEN** no request waits
- **THEN** nothing is said about requests

## MODIFIED Requirements

### Requirement: The interval
The interval SHALL be 30 seconds unless the machine configuration names another of at least 10 seconds and at most one day. When GitHub asks for a longer interval for a list, that list SHALL be read no more often than GitHub asks.

#### Scenario: GitHub asks for more time
- **WHEN** GitHub answers a call with an interval of 60 seconds
- **THEN** that call is made again only after 60 seconds
