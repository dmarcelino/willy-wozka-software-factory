# factory-update Specification

## Purpose

Covers moving an installed factory and its Archon to a newer release together, testing that release first, and keeping the working version when something goes wrong.

## Requirements

### Requirement: One command updates the factory and Archon
`wozka update` SHALL move the factory and its Archon together to the latest published release.

#### Scenario: Newer release available
- **WHEN** a newer release is published and the user runs `wozka update`
- **THEN** the factory and its Archon are those of the new release
- **AND** the command shows the old and the new version of both

#### Scenario: Already up to date
- **WHEN** the installed version is the latest published release
- **THEN** the command says so and changes nothing

#### Scenario: Updates are never automatic
- **WHEN** the user runs any command other than `wozka update`
- **THEN** no new version is downloaded or installed

### Requirement: Never to an older version
The update SHALL refuse to install a release older than the installed one, because Archon cannot read data that a newer version has changed.

#### Scenario: Older release requested
- **WHEN** the user asks for a release older than the installed one
- **THEN** the command refuses, gives the reason and changes nothing

### Requirement: No update during a run
The update SHALL NOT start while a ticket is in the middle of a run, and no run SHALL start while the update is in progress.

#### Scenario: A run is active
- **WHEN** a run is running or about to start
- **THEN** the command refuses, lists the active runs and changes nothing

#### Scenario: Tickets that are waiting
- **WHEN** tickets are open but none has an active run
- **THEN** the update goes ahead

#### Scenario: Activity cannot be determined
- **WHEN** the factory cannot find out whether a run is active
- **THEN** the command refuses and says why

#### Scenario: A run is requested during the update
- **WHEN** something asks Archon to start a run while the update is in progress
- **THEN** the run does not start until the update has ended

### Requirement: The new version is tested before it is used
The update SHALL run the smoke test of the new release, including opening a copy of the factory's existing Archon data, before that release becomes active.

#### Scenario: Smoke test passes
- **WHEN** every check passes
- **THEN** the new release becomes active

#### Scenario: Smoke test fails
- **WHEN** any check fails
- **THEN** the previous version stays active with its data unchanged
- **AND** the command names the failed check, shows its output and exits with an error

### Requirement: Smoke test content
The smoke test SHALL check that the factory and Archon report the expected versions, that the Claude provider is accepted, that a workflow of host steps runs to the end, and that Archon's telemetry is off. It SHALL use no model and need no sandbox.

#### Scenario: Running without sign-in
- **WHEN** the smoke test runs on a machine where nobody is signed in to Claude or Docker
- **THEN** it can pass

#### Scenario: Telemetry came back on
- **WHEN** a new Archon version reports that telemetry is on despite the factory's settings
- **THEN** the smoke test fails

### Requirement: Return to the previous version after a failed switch
If the new release fails after it became active but before the update ends, the update SHALL restore the previous version together with the Archon data it had.

#### Scenario: New Archon cannot open the real data
- **WHEN** the new release is active and its Archon fails to open the factory's data
- **THEN** the previous version is active again with its data as it was before the update
- **AND** the command reports what happened and exits with an error

### Requirement: An interrupted update leaves a working factory
If the update is interrupted at any point, the installed factory SHALL be either the complete previous version or the complete new one, and the next `wozka update` SHALL finish or undo what was left.

#### Scenario: Interrupted before the switch
- **WHEN** the update is killed before the new release became active
- **THEN** the previous version works
- **AND** the next `wozka update` removes the leftovers and allows runs to start again

#### Scenario: Interrupted after the switch
- **WHEN** the update is killed after the new release became active
- **THEN** the next `wozka update` completes the remaining checks, or restores the previous version if they fail

### Requirement: One update at a time
Only one installation or update SHALL run at a time in a factory folder.

#### Scenario: Second update started
- **WHEN** `wozka update` is started while another one is running
- **THEN** the second refuses and changes nothing

#### Scenario: Lock left by a crashed update
- **WHEN** the process that held the lock no longer exists
- **THEN** a new update can start

### Requirement: The previous version is kept
After a successful update the factory SHALL keep the previous release and the copy of its Archon data, and SHALL remove older ones.

#### Scenario: Two updates in a row
- **WHEN** the factory has been updated from A to B and then from B to C
- **THEN** the files of B and the data copy made before the update to C are kept
- **AND** the files and data copy belonging to A are gone
