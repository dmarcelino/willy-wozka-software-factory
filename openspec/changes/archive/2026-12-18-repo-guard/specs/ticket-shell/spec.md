# Spec Delta

## MODIFIED Requirements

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
