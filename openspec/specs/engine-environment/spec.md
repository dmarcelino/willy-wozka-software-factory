# engine-environment Specification

## Purpose

Defines the environment in which the factory starts Archon, so that neither the developer's own settings nor files an agent can write decide how Archon behaves.

## Requirements

### Requirement: The factory's own Archon
The factory SHALL start only the Archon of its active release, by its full path, with its data in the factory's folder.

#### Scenario: Another Archon on the PATH
- **WHEN** another `archon` comes first on the user's `PATH`
- **THEN** the factory still starts its own

#### Scenario: Archon data
- **WHEN** the factory starts Archon for the first time
- **THEN** Archon's data is created in the factory's folder and nothing is created in `~/.archon`

### Requirement: A clean environment
The factory SHALL start Archon with an environment it builds itself, holding only the variables it names. Variables from the user's shell are not passed on unless the factory names them.

#### Scenario: Shell settings that would redirect Archon
- **WHEN** the user's shell sets `DATABASE_URL`, `ARCHON_HOME` or `CLAUDE_BIN_PATH`
- **THEN** the Archon started by the factory does not see those values

#### Scenario: Credentials in the shell
- **WHEN** the user's shell holds an API key or a GitHub token
- **THEN** the Archon started by the factory does not receive it

### Requirement: Telemetry off
Every Archon process the factory starts SHALL have Archon's telemetry switched off.

#### Scenario: Checking telemetry
- **WHEN** the factory's Archon is asked for its telemetry status
- **THEN** it reports that telemetry is off

### Requirement: Start from a folder the factory owns
The factory SHALL start Archon with a working folder that belongs to the factory and that no sandbox can write to. It SHALL NOT use the folder the user is in or a ticket's worktree as Archon's working folder.

#### Scenario: Planted .env names Archon's settings
- **WHEN** the user runs a factory command from a folder whose `.env` names `ARCHON_HOME` and `CLAUDE_BIN_PATH`
- **THEN** Archon still uses the factory's data folder and the values the factory set

#### Scenario: Planted .archon folder
- **WHEN** the user runs `wozka install` or `wozka update` from a folder that holds an `.archon/` folder with its own configuration
- **THEN** Archon does not read it

### Requirement: Archon listens on this machine only
Every Archon process the factory starts SHALL be told to accept connections from this machine only.

#### Scenario: Archon's server is started
- **WHEN** Archon's server is started with the environment the factory gives it
- **THEN** it accepts connections on the loopback address
- **AND** it does not accept them on the machine's other addresses

#### Scenario: The shell asks for another address
- **WHEN** the user's shell sets `HOST` to an address that is open to the network
- **THEN** the Archon started by the factory does not see that value

### Requirement: Archon's own settings file cannot override the factory
The factory SHALL NOT start Archon while a settings file in Archon's data folder sets a variable that the factory sets itself.

#### Scenario: The file opens the API
- **WHEN** the `.env` file in the factory's Archon data sets `HOST`
- **THEN** the factory does not start Archon, and names the file and the variable without showing its value

#### Scenario: The file is there when an update starts
- **WHEN** an update is asked for while that file sets a variable of the factory
- **THEN** the update stops before it changes or downloads anything, and names the file and the variable

#### Scenario: The file sets something else
- **WHEN** that file sets only variables the factory does not set
- **THEN** Archon starts

### Requirement: Git started by Archon follows the factory's settings
The factory SHALL start Archon so that every git it starts ignores the git settings of the user and of the machine, and runs no hooks and no file-system monitor.

#### Scenario: The user has a hooks folder
- **WHEN** the user's git settings name a hooks folder, and a step of a workflow makes a commit
- **THEN** no hook runs

#### Scenario: The repo names a monitor
- **WHEN** the configuration of the repo a run works in names a file-system monitor
- **THEN** git started by that run does not start it

### Requirement: Archon gets the factory's Claude Code
The factory SHALL start Archon so that every Claude Code it starts is the program of the active release that runs it in a sandbox. Archon SHALL NOT find or use a Claude Code installed on the host.

#### Scenario: Claude Code is installed on the host
- **WHEN** the developer has Claude Code installed, and a workflow with an agent step runs
- **THEN** the developer's program is not started

#### Scenario: Archon's settings file names another
- **WHEN** the `.env` file in the factory's Archon data names another program for Claude Code
- **THEN** the factory does not start Archon, and names the file and the variable

#### Scenario: After an update
- **WHEN** the factory has been updated
- **THEN** the next agent step uses the program of the new release

### Requirement: Archon gets the factory's Codex
The factory SHALL start Archon so that every Codex it starts is the program of the active release that runs it in a sandbox. Archon SHALL NOT find or use a Codex installed on the host, or the developer's sign-in to it.

#### Scenario: Escape: Codex is installed on the host
- **WHEN** a Codex is in a place where Archon looks for one, and a workflow with a step for Codex runs
- **THEN** that program is not started
- **AND** control: Archon started without the factory's setting starts it

#### Scenario: Archon's settings file names another
- **WHEN** the `.env` file in the factory's Archon data names another program for Codex
- **THEN** the factory does not start Archon, and names the file and the variable

#### Scenario: After an update
- **WHEN** the factory has been updated
- **THEN** the next step of Codex uses the program of the new release

### Requirement: The user's session is found from a run
On Linux the factory SHALL give Archon, by name and only when the user's session sets them, the variables that say where the session's bus is and where the user's programs keep their settings and state. A step of a run SHALL find the same keyring and the same sbx, with its sign-in, as `wozka watch` does. A value that is not an absolute path, or for the bus not an address, SHALL NOT be passed on.

#### Scenario: Settings in another folder
- **WHEN** the user's session sets `XDG_CONFIG_HOME` and `XDG_STATE_HOME`, and sbx was signed in there
- **THEN** an agent step of a run uses that sbx and its sign-in

#### Scenario: A token in the keyring
- **WHEN** a token is in the open keyring and a run reaches the step that pushes
- **THEN** that step reads the token

#### Scenario: Escape: other variables of the session
- **WHEN** the user's session holds a GitHub token and `ARCHON_HOME` next to these variables
- **THEN** Archon receives neither
- **AND** control: the variable for the session's bus is there

#### Scenario: macOS
- **WHEN** the factory runs on macOS and the shell sets `XDG_CONFIG_HOME`
- **THEN** Archon does not receive it
