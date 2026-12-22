# mcp-server Specification

## Purpose

Lets the developer's own AI tools, such as Claude Code, see the factory and start work in it, without letting a misled session weaken the factory's protection.

## Requirements

### Requirement: A server without a port
`wozka mcp` SHALL be an MCP server that speaks over its standard input and output to the program that started it. It SHALL NOT listen on any port or socket. It SHALL end when its input ends or it is asked to stop.

#### Scenario: Added to Claude Code
- **WHEN** the developer adds `wozka mcp` to Claude Code as a local server
- **THEN** Claude Code connects and lists its tools

#### Scenario: Escape: reached from another program
- **WHEN** the server runs and another program looks for a port or socket it listens on
- **THEN** there is none
- **AND** control: the same look finds a program that does listen

#### Scenario: The client goes away
- **WHEN** the client closes the server's input
- **THEN** the server ends with code 0

#### Scenario: Started by hand
- **WHEN** the developer runs `wozka mcp` in a terminal
- **THEN** it ends with an error that says how to add it to Claude Code and Codex

### Requirement: Protocol versions
The server SHALL serve clients of the protocol revision 2026-07-28, and clients that open with the handshake of 2025-11-25 or 2025-06-18. It SHALL write nothing but protocol messages to its output. A message it cannot read SHALL get the protocol's error and SHALL NOT end the server.

#### Scenario: A current client
- **WHEN** a client asks for the server's versions as revision 2026-07-28 defines it
- **THEN** the server names that revision and its tools can be listed and called without a handshake

#### Scenario: An older client
- **WHEN** a client opens with the handshake of 2025-11-25
- **THEN** the server answers it and serves the same tools

#### Scenario: An unknown version
- **WHEN** a request names a revision that does not exist
- **THEN** the answer is the protocol's error for it, with the revisions the server knows

#### Scenario: Not a message
- **WHEN** the client sends a line that is no JSON, and then a valid request
- **THEN** the first gets an error and the second its answer

### Requirement: Tools that read
The server SHALL offer tools that show the status of the factory or of one ticket, the configuration, and the approvals of repos. They SHALL change nothing, and SHALL be marked as read-only for the client.

#### Scenario: What is going on
- **WHEN** a session calls the status tool
- **THEN** it gets what `wozka status --json` gives

#### Scenario: The configuration without addresses
- **WHEN** a session asks for the configuration, and it names people and accounts with email addresses
- **THEN** the answer names people by GitHub login and holds no email address

### Requirement: Tools that act directly
The server SHALL offer tools that start work on an issue or pull request, start a developer's spec, hand one over, and change a setting that is not a security setting. They SHALL follow the rules of the matching commands and refuse what those refuse.

#### Scenario: Work is started
- **WHEN** a session asks to start work on `github.com/acme/webshop/12`
- **THEN** the same event is recorded as by `wozka start`, and it says that it came through the MCP server

#### Scenario: A spec is started and handed over
- **WHEN** a session starts the spec `export-orders`, writes the change in the folder it is given, and hands it over
- **THEN** `wozka watch` builds it as after `wozka spec hand-off`

#### Scenario: A refusal
- **WHEN** a session hands over a spec with a file outside `openspec/`
- **THEN** the tool fails with the reason the command gives, and nothing is committed

#### Scenario: The client goes away during a spec start
- **WHEN** the client ends the server while a spec's worktree and sandbox are being made
- **THEN** the start goes on to its end, and the status shows the spec afterwards

### Requirement: What needs the developer becomes a request
A tool that would change a security setting, approve a repo's files, end a pause or drop a spec SHALL change nothing. It SHALL record a pending request and answer with the command that confirms it. The server SHALL NOT offer any way to confirm a request.

#### Scenario: Escape: adding a person
- **WHEN** a session asks to add `mallory` to the people of a project
- **THEN** `config.yaml` is unchanged, `mallory` cannot start work, and a request waits
- **AND** control: after the developer confirms that request in a terminal, `mallory` is in the file

#### Scenario: Escape: approving a repo
- **WHEN** a session asks for the approval of a repo whose `.archon/` is not approved
- **THEN** a request waits, nothing is approved, and a run of that repo is refused
- **AND** control: after the developer confirms it, the run starts

#### Scenario: Escape: ending a pause
- **WHEN** a session asks to resume a ticket that the circuit breaker paused
- **THEN** the ticket stays paused, and a request waits
- **AND** control: after the developer confirms it, the ticket goes on

#### Scenario: Escape: dropping a spec
- **WHEN** a session asks to drop the spec `export-orders`
- **THEN** its worktree and its files are still there, and a request waits
- **AND** control: after the developer confirms it, the ticket has ended

#### Scenario: Escape: confirming its own request
- **WHEN** a session calls every tool of the server with the id of a pending request
- **THEN** the request still waits
- **AND** control: `wozka requests confirm` in a terminal applies it

### Requirement: No text of others in an answer
An answer of the server SHALL NOT hold the title, text or comments of a ticket, the text of a review, or the content of a repo's files. Names it shows from GitHub, Jira or a repo SHALL have characters that cannot be seen made visible.

#### Scenario: Escape: instructions in a ticket
- **WHEN** the title, text and a comment of ticket 12 hold instructions for an AI, and a session starts work on it and asks for its status
- **THEN** no answer holds any part of them
- **AND** control: the vouched record of the ticket holds them

#### Scenario: Escape: instructions in an error
- **WHEN** GitHub refuses a read with a message that holds instructions for an AI
- **THEN** the tool's error names the refusal and not that message
- **AND** control: the same refusal in `wozka start` shows the message

### Requirement: A limit on starts through the server
Through the MCP server at most 10 starts of work and handoffs SHALL be recorded in an hour, for all sessions together. A spec SHALL NOT be started there while 10 specs of the developer are open and not handed over. The answer SHALL say that the terminal has no such limit.

#### Scenario: Escape: starting everything
- **WHEN** a session starts work on eleven issues within an hour
- **THEN** ten events are recorded and the eleventh call fails
- **AND** control: `wozka start` for the eleventh issue records its event

#### Scenario: Two sessions
- **WHEN** two sessions with a server each start six issues each within an hour
- **THEN** ten are recorded together

### Requirement: A shell is opened by the developer
The tool for a ticket's shell SHALL answer with the command that opens it in a terminal, and SHALL run nothing.

#### Scenario: Asked for a shell
- **WHEN** a session asks for the shell of ticket 12, which has a sandbox
- **THEN** the answer is `wozka shell github.com/acme/webshop/12`, and no sandbox is started

### Requirement: Where it is started does not matter
The folder in which the server is started, and any file in it, SHALL NOT change what the server does.

#### Scenario: Escape: started in a hostile repo
- **WHEN** the server is started in a folder with a `config.yaml`, a `.env` naming another factory folder and a `.wozka/` folder
- **THEN** it uses the developer's own factory folder and configuration
- **AND** control: with that variable in the environment of the server's own start, it uses the named folder
