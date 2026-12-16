# Spec Delta

## ADDED Requirements

### Requirement: Sandbox checks run when a sandbox can be made
When sbx is installed, its service is running and someone is signed in, the smoke test SHALL also run its sandbox checks in a sandbox made for them. They SHALL include that a program in the sandbox cannot read a file outside the folder it was given.

#### Scenario: sbx is ready
- **WHEN** an update runs on a machine where sbx is ready
- **THEN** the sandbox checks run
- **AND** the sandbox made for them is gone afterwards

#### Scenario: A sandbox check fails
- **WHEN** a program in the sandbox can read a file outside its folder
- **THEN** the update fails as with any other failed check

#### Scenario: The escape was not attempted
- **WHEN** the command that has to try the escape does not run in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The update is interrupted during a sandbox check
- **WHEN** an update was interrupted while its sandbox existed, and the user runs the update again
- **THEN** that sandbox is removed and no other
- **AND** when sbx is not ready, a warning names the sandbox and the command to remove it, and the update goes on

#### Scenario: Nothing is started for the user
- **WHEN** sbx's service is not running
- **THEN** the smoke test does not start it

### Requirement: Checks that did not run are named
When sandbox checks cannot run, the installation or update SHALL go on, and SHALL show which checks did not run and why. It SHALL NOT report them as passed.

#### Scenario: sbx is not ready
- **WHEN** an update runs while sbx is missing, its service is not running, or nobody is signed in
- **THEN** the update completes with a success exit code
- **AND** a warning names the checks that did not run and the reason

#### Scenario: No sandbox can be made
- **WHEN** sbx is ready but cannot make a plain sandbox, for example because its image cannot be downloaded
- **THEN** the checks are named as not run, with the error sbx gave

#### Scenario: Every check ran
- **WHEN** all checks ran and passed
- **THEN** there is no such warning

## MODIFIED Requirements

### Requirement: Smoke test content
The smoke test SHALL check that the factory and Archon report the expected versions, that the Claude provider is accepted, that a workflow of host steps runs to the end, and that Archon's telemetry is off. It SHALL use no model, and SHALL be able to pass when no sandbox can be made.

#### Scenario: Running without sign-in
- **WHEN** the smoke test runs on a machine where nobody is signed in to Claude or Docker
- **THEN** it can pass

#### Scenario: Telemetry came back on
- **WHEN** a new Archon version reports that telemetry is on despite the factory's settings
- **THEN** the smoke test fails
