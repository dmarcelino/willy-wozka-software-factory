# sandbox-compatibility Specification

## Purpose

Tells the developer whether the installed Docker Sandboxes (sbx) version is one the factory was tested with. The factory does not install or update sbx itself.

## Requirements

### Requirement: Tested versions are stated
Each factory release SHALL state the sbx versions it was tested with.

#### Scenario: Asking for the versions
- **WHEN** the user runs `wozka version`
- **THEN** it shows the installed sbx version and the sbx versions this release was tested with

### Requirement: Warn about an untested version
When the installed sbx version is not one the release was tested with, the factory SHALL warn and carry on.

#### Scenario: Tested version installed
- **WHEN** the installed sbx version is in the list
- **THEN** there is no warning

#### Scenario: Untested version installed
- **WHEN** an installation or update runs with an sbx version that is not in the list
- **THEN** it shows a warning with the installed and the tested versions
- **AND** it completes with a success exit code

### Requirement: Warn when sbx is missing or unreadable
When sbx is not installed, or its version cannot be read, the factory SHALL say so and carry on.

#### Scenario: sbx not installed
- **WHEN** an installation runs on a machine without sbx
- **THEN** it warns that sandboxes will not work until sbx is installed and points to Docker's instructions
- **AND** it completes with a success exit code

#### Scenario: Sandbox service not running
- **WHEN** sbx is installed but its background service is not running
- **THEN** the version is still read and compared

#### Scenario: Unexpected output
- **WHEN** sbx answers in a form the factory does not understand
- **THEN** the factory warns that it could not read the version and does not report it as tested
