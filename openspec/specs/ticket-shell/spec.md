# ticket-shell Specification

## Purpose

Gives the developer a safe way to look at, run and test a ticket's code: in the ticket's own sandbox and not on the host.

## Requirements

### Requirement: A shell in the ticket's sandbox
`wozka shell <ticket>` SHALL open a shell in the sandbox of that ticket, in the folder of its worktree, with the same tools, sites and secrets as an agent step. It SHALL start the sandbox when it is stopped.

#### Scenario: Opening a shell
- **WHEN** the developer runs `wozka shell 12` and ticket 12 has a sandbox
- **THEN** a shell opens in the folder with the ticket's files

#### Scenario: Leaving it
- **WHEN** the developer leaves the shell
- **THEN** the sandbox is stopped, and the command ends with the exit code of the shell

#### Scenario: Not in a terminal
- **WHEN** the command is run from a script without a terminal
- **THEN** it fails and says that it needs one

### Requirement: The ticket is named by its key
The ticket SHALL be named by its key, or by its tracker and key. When a key fits more than one ticket, the command SHALL open none.

#### Scenario: The key is used twice
- **WHEN** two repos have a ticket 12 with a sandbox and the developer runs `wozka shell 12`
- **THEN** the command fails and lists both in the form that names one, such as `github.com/acme/webshop/12`

#### Scenario: No sandbox
- **WHEN** the ticket is unknown or has no sandbox
- **THEN** the command fails, says which of these it is, and makes nothing

### Requirement: Ports of the application
With `--port`, the command SHALL make the named ports of the sandbox reachable on the developer's machine, on the loopback address only, until the shell ends.

#### Scenario: Looking at the application
- **WHEN** the developer runs `wozka shell 12 --port 3000` and starts the application on port 3000 in the shell
- **THEN** it answers on `localhost` at the port the command shows
- **AND** it does not answer on the machine's other addresses

#### Scenario: After the shell
- **WHEN** the shell has ended and the next agent step runs
- **THEN** the port is not open

#### Scenario: Not a port
- **WHEN** the value of `--port` is not a port number
- **THEN** the command is refused as wrong usage

### Requirement: A run goes first
While a run of the ticket is active, also between two of its steps, or an agent step runs in the sandbox, the command SHALL refuse to open a shell. When a run or a step starts, the factory SHALL close an open shell, and the command SHALL say why it ended.

#### Scenario: An agent is at work
- **WHEN** the developer runs `wozka shell 12` during an agent step of ticket 12
- **THEN** the command fails and says that an agent is working, and the step goes on

#### Scenario: Between two steps
- **WHEN** the developer runs `wozka shell 12` while a run of ticket 12 is at a step on the host
- **THEN** the command fails and says that a run is active, and the run goes on

#### Scenario: After the run
- **WHEN** the run has ended, for example because it waits for an answer from the developer
- **THEN** a shell opens

#### Scenario: A step starts
- **WHEN** an agent step of the ticket starts while a shell is open
- **THEN** the shell is closed with a message that a run has started
- **AND** files saved in the worktree are still there

#### Scenario: A second shell
- **WHEN** a shell of the ticket is open and the developer opens another
- **THEN** the second is refused