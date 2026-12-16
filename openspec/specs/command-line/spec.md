# command-line Specification

## Purpose

Defines how the `wozka` command behaves whichever command is used: how it explains itself, how it refuses wrong usage, and what people and scripts can rely on in its output and exit codes.

## Requirements

### Requirement: The command lists what it can do
`wozka help` SHALL list every command meant for users, each with a one-line summary. Commands that only the factory itself uses SHALL NOT be in the list.

#### Scenario: Asking for the list
- **WHEN** the user runs `wozka help`, `wozka --help` or `wozka -h`
- **THEN** the list is shown and the exit code is 0

#### Scenario: Internal command
- **WHEN** the user runs `wozka help`
- **THEN** `smoke-test` is not in the list

### Requirement: Every command explains itself
`wozka help <command>` and `wozka <command> --help` SHALL show what the command does, how it is written, and every argument and option it accepts.

#### Scenario: Help for one command
- **WHEN** the user runs `wozka help update` or `wozka update --help`
- **THEN** both show the same text, which includes the option `--from`
- **AND** the exit code is 0

#### Scenario: Help for an unknown command
- **WHEN** the user runs `wozka help frobnicate`
- **THEN** it is refused as wrong usage, and the error names `frobnicate`

### Requirement: Asking for help never runs the command
When help is asked for, the command SHALL show the help and do nothing else, whatever other arguments are given. Help SHALL NOT need an installed factory or a network connection.

#### Scenario: Help next to other arguments
- **WHEN** the user runs `wozka update --from <place> --help`
- **THEN** the help is shown and no update is started

#### Scenario: Help before other arguments
- **WHEN** the user runs `wozka --help --json` or `wozka help update --nope`
- **THEN** the list of commands, or the help of `update`, is shown and the exit code is 0

#### Scenario: No factory installed
- **WHEN** the user asks for help with `WOZKA_HOME` naming a folder that does not exist
- **THEN** the help is shown and the folder is not created

### Requirement: Wrong usage is refused before anything happens
A command that is written wrongly SHALL be refused before it does anything. The error SHALL name what is wrong and how to get help.

#### Scenario: Unknown command
- **WHEN** the user runs `wozka frobnicate`
- **THEN** the error names `frobnicate` and points to `wozka help`

#### Scenario: Unknown option
- **WHEN** the user runs `wozka update --nope`
- **THEN** the error names `--nope` and points to `wozka help update`
- **AND** no update is started

#### Scenario: Argument that is not expected
- **WHEN** the user runs `wozka update 1.2.0`
- **THEN** the error names `1.2.0` and no update is started

#### Scenario: No command
- **WHEN** the user runs `wozka` alone
- **THEN** the list of commands is shown on standard error, as wrong usage

### Requirement: Exit codes
`wozka` SHALL exit with 0 when the command succeeded, 1 when it failed, and 2 when it was written wrongly.

#### Scenario: Success with a warning
- **WHEN** a command succeeds and shows a warning
- **THEN** the exit code is 0

#### Scenario: Failure
- **WHEN** a command cannot do what was asked
- **THEN** the exit code is 1

#### Scenario: Wrong usage
- **WHEN** a command is refused as wrong usage
- **THEN** the exit code is 2

### Requirement: Results and messages are kept apart
Results SHALL go to standard output. Warnings and errors SHALL go to standard error.

#### Scenario: Failed command
- **WHEN** a command fails
- **THEN** the error is on standard error

#### Scenario: Warning
- **WHEN** an installation warns about the sbx version
- **THEN** the warning is on standard error

### Requirement: Output for scripts
When a command offers `--json` and is run with it, standard output SHALL hold exactly one JSON document if the command succeeds, and nothing if it fails.

#### Scenario: Success
- **WHEN** a script runs `wozka version --json`
- **THEN** all of standard output can be read as one JSON document

#### Scenario: Failure
- **WHEN** a command run with `--json` fails
- **THEN** standard output is empty and the error is on standard error

### Requirement: Version as an option
`wozka --version` SHALL do the same as `wozka version`.

#### Scenario: Asking with the option
- **WHEN** the user runs `wozka --version`
- **THEN** the output and the exit code are those of `wozka version`
