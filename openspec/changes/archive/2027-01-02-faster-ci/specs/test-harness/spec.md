# Spec Delta

## ADDED Requirements

### Requirement: A pull request is checked on Linux alone
For each pull request and each push to `main`, CI SHALL run the type check, all unit tests on Linux arm64, all end-to-end tests on Linux x64, and the tests with the real keyring on Linux x64. None of these jobs SHALL need an approval, a secret or a runner with macOS. CI SHALL end a job that takes longer than 15 minutes, as failed.

#### Scenario: A pull request
- **WHEN** a pull request is opened or gets a commit
- **THEN** these checks start without anybody starting them, and none runs on macOS

#### Scenario: A push to main
- **WHEN** a commit is pushed to `main` without a pull request
- **THEN** the same checks run for it

#### Scenario: A newer push to main
- **WHEN** a second commit reaches `main` while the checks of the first run
- **THEN** the checks of the first end, those of the second run, and the sandbox suite of the first goes on

#### Scenario: A job that hangs
- **WHEN** a test hangs and its job takes longer than 15 minutes
- **THEN** the job ends, and the check fails

### Requirement: The parts of the tests take about the same time
Where CI spreads a suite over several jobs, it SHALL do so by the recorded duration of each test file, and each test file SHALL run in exactly one of them. A file without a recorded duration SHALL still run.

#### Scenario: All parts together
- **WHEN** the unit tests run in 6 parts and the end-to-end tests in 3
- **THEN** each test file of both suites runs once

#### Scenario: A new end-to-end test file
- **WHEN** a file was added to the end-to-end tests and its duration was not recorded
- **THEN** it runs in one of the parts

### Requirement: The night tries a commit once
The run at night SHALL do nothing but say so when the last successful run at night on `main` was for the same commit. Otherwise, also after a night that failed or was ended, it SHALL run everything. A run that the maintainer starts by hand SHALL always run everything.

#### Scenario: Nothing new
- **WHEN** the night before passed for the commit that `main` is still at
- **THEN** no test runs, and the run passes

#### Scenario: A commit since then
- **WHEN** `main` got a commit after the last successful night
- **THEN** everything runs

#### Scenario: The night before failed
- **WHEN** the night before failed, or GitHub had no runner for it, and `main` has no new commit
- **THEN** everything runs again

#### Scenario: GitHub does not answer
- **WHEN** the last successful night cannot be read
- **THEN** the run fails, and does not pass as if there were nothing new

## MODIFIED Requirements

### Requirement: The unit tests run on each supported platform
CI SHALL run the unit tests, the end-to-end tests and the build on each platform that a release supports, every night in which `main` is at a commit that did not pass yet, and for each version tag.

#### Scenario: A failure on one platform
- **WHEN** a unit test passes on macOS and fails on Linux arm64
- **THEN** the checks of the pull request fail

#### Scenario: A failure on macOS only
- **WHEN** a unit test passes on Linux and fails on macOS
- **THEN** the run of the next night fails, and a version tag at that commit gives no draft

### Requirement: A pull request gets the token after an approval
For a pull request from a branch of this repo the suite SHALL start only while the pull request has the label `sandbox`, and SHALL then wait until the maintainer approved that run, whoever opened the pull request or added the label. A pull request from a fork SHALL NOT start it. No branch or tag SHALL get the token of `main`.

#### Scenario: Without the label
- **WHEN** a pull request without the label gets a commit
- **THEN** no job of the suite starts, and none waits for an approval

#### Scenario: The label is added
- **WHEN** somebody adds the label to an open pull request
- **THEN** a run for its latest commit starts and waits for the approval

#### Scenario: Another label
- **WHEN** another label is added while the suite of that pull request runs
- **THEN** that run goes on, and no second one starts

#### Scenario: A pull request of the factory
- **WHEN** the factory opens a pull request under the maintainer's account
- **THEN** no code of it runs with the token before the maintainer approved the run

#### Scenario: Another commit
- **WHEN** a commit is added to a pull request whose run was approved
- **THEN** its new run waits again

#### Scenario: Escape: a label in place of the approval
- **WHEN** the label is added with the token that the factory uses
- **THEN** the run waits for the maintainer, and no code of it gets the token
- **AND** control: after the approval it does

#### Scenario: Escape: a changed workflow
- **WHEN** a pull request changes the workflow so that it asks for the environment of `main`
- **THEN** GitHub refuses that job, and it gets no token
- **AND** control: a run of `main` gets it
