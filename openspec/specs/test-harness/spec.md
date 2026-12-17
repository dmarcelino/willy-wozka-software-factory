# test-harness Specification

## Purpose

Defines what contributors can rely on from the factory's own tests: which ones run anywhere, which ones need a real sandbox, and how the fakes used in the first are kept true to the programs they stand in for.

## Requirements

### Requirement: Unit tests run anywhere
The unit tests SHALL pass on a supported machine without sbx or Archon installed and with nobody signed in to Docker, Claude or GitHub. They SHALL use stand-ins for these programs.

#### Scenario: Ordinary CI
- **WHEN** the unit tests run on a CI machine without sbx
- **THEN** they can pass

#### Scenario: sbx is installed and running
- **WHEN** the unit tests run on a machine where the developer uses sbx
- **THEN** no sandbox is created, changed or removed in it

### Requirement: A stand-in refuses what it does not know
A stand-in SHALL fail, with a message that names the call, when it is called in a way it does not imitate.

#### Scenario: Unknown call
- **WHEN** a test calls the stand-in for sbx with an option it does not imitate
- **THEN** the call fails and names that option

### Requirement: The stand-in for sbx is held against the real one
What the stand-in for sbx imitates SHALL be described by one set of tests that runs against the stand-in and against the real sbx.

#### Scenario: The real sbx behaves differently
- **WHEN** a new sbx version answers one of the imitated calls in another way
- **THEN** the sandbox suite fails and names the call

### Requirement: The sandbox suite never passes without running
The sandbox suite SHALL fail when it cannot run, and SHALL say what is missing.

#### Scenario: Not ready
- **WHEN** the suite is started while sbx is missing, its service is not running, or nobody is signed in
- **THEN** it fails, names which of these it is, and reports no test as passed

#### Scenario: Ordinary CI
- **WHEN** a pull request is built
- **THEN** the sandbox suite is not started

### Requirement: Only the tests' own sandboxes are touched
Tests and checks on a real sbx SHALL create sandboxes under names of their own, SHALL remove only those, and SHALL NOT change sbx's settings, policies, secrets or sign-in.

#### Scenario: The developer has sandboxes
- **WHEN** the sandbox suite runs on a machine with other sandboxes
- **THEN** those are unchanged afterwards

#### Scenario: A test fails halfway
- **WHEN** a test fails after it created a sandbox
- **THEN** that sandbox is removed

#### Scenario: Removing does not work
- **WHEN** a sandbox of the tests cannot be removed
- **THEN** the error names it and the command that removes it

### Requirement: No conclusion about isolation from a stand-in
Whether something inside a sandbox can reach something outside it SHALL be tested on a real sandbox. The stand-in for sbx SHALL say in its source that it isolates nothing.

#### Scenario: Escape test
- **WHEN** an escape test is part of the factory's tests
- **THEN** it runs on a real sandbox, in the sandbox suite or in the smoke test

### Requirement: No model without asking
A test that uses a model SHALL run only when the developer asks for it, because it uses their Claude plan. Otherwise it SHALL be reported as skipped.

#### Scenario: The sandbox suite runs as usual
- **WHEN** the sandbox suite runs and the developer did not ask for the tests with a model
- **THEN** no request for a model is made, and those tests are reported as skipped

#### Scenario: The developer asks for them
- **WHEN** the developer asks for the tests with a model and nobody is signed in to Claude in sbx
- **THEN** they fail and say so
