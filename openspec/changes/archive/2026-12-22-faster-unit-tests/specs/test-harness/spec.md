# Spec Delta

## ADDED Requirements

### Requirement: Eight test files at a time locally, four in CI
`bun run test` SHALL run 8 unit test files at a time, each in a process of its own. CI SHALL run the same tests 4 files at a time, through a script of its own. A test SHALL NOT depend on the number of files that run beside it.

#### Scenario: A developer runs the unit tests
- **WHEN** a developer runs `bun run test`
- **THEN** 8 test files run at a time

#### Scenario: CI runs the unit tests
- **WHEN** the release workflow runs the unit tests
- **THEN** it runs `bun run test:ci`, and 4 test files run at a time

#### Scenario: A test that depends on timing
- **WHEN** a test passes at 4 files at a time and fails at 8
- **THEN** the test is fixed so that it does not depend on the load, and the number of files at a time stays 8

### Requirement: The slowest test files start first
The repo SHALL hold the duration of each unit test file from a recent local run. Both `bun run test` and `bun run test:ci` SHALL read it, so that the files that took longest start first. A test file that the durations do not name SHALL still run.

#### Scenario: A full run
- **WHEN** `bun run test` starts
- **THEN** the files with the longest recorded durations are among the first to start

#### Scenario: A new test file
- **WHEN** a test file was added after the durations were last recorded
- **THEN** it runs, in the same run as the others

### Requirement: No test file takes longer than four minutes
In a full local run at 8 files at a time, no unit test file SHALL take longer than 4 minutes. `bun run test:timings` SHALL run the unit tests that way, record each file's duration in the repo, and fail, naming each file over the limit and its duration. CI SHALL NOT check this limit.

#### Scenario: All files within the limit
- **WHEN** a developer runs `bun run test:timings`, and each file took at most 4 minutes
- **THEN** the durations in the repo are updated and the command passes

#### Scenario: A file over the limit
- **WHEN** a test file took 4 minutes and 10 seconds in that run
- **THEN** the command fails and names the file with its duration, and the durations are still updated

#### Scenario: CI
- **WHEN** CI runs the unit tests on its slower machine
- **THEN** no file fails for its duration
