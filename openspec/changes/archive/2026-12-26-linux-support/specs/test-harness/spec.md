# Spec Delta

## MODIFIED Requirements

### Requirement: The sandbox suite never passes without running
The sandbox suite SHALL fail when it cannot run, and SHALL say what is missing.

#### Scenario: Not ready
- **WHEN** the suite is started while sbx is missing, its service is not running, or nobody is signed in
- **THEN** it fails, names which of these it is, and reports no test as passed

#### Scenario: Ordinary CI
- **WHEN** a pull request is built and its unit tests run
- **THEN** the sandbox suite is not started by that workflow, which holds no token for it

## ADDED Requirements

### Requirement: The sandbox suite runs in CI on Linux
CI SHALL run the sandbox suite on Linux for each change of `main`, on x64, and on arm64 where CI has a machine that can start a sandbox, with a made-up credential for Claude and a token for Docker that can only read. A file of the suite that did not run to its end SHALL count as failed.

#### Scenario: A change on main
- **WHEN** a commit is pushed to `main`
- **THEN** the suite runs without anybody starting it, and the run fails when a test fails

#### Scenario: A file ends without a result
- **WHEN** a test file crashes before it reports how many tests passed
- **THEN** the run fails

#### Scenario: Nothing stays signed in
- **WHEN** the run has ended, also after a failure
- **THEN** sbx on the runner is signed out

### Requirement: A pull request gets the token after an approval
For a pull request from a branch of this repo the suite SHALL wait until the maintainer approved that run, whoever opened the pull request. A pull request from a fork SHALL NOT start it. No branch or tag SHALL get the token of `main`.

#### Scenario: A pull request of the factory
- **WHEN** the factory opens a pull request under the maintainer's account
- **THEN** no code of it runs with the token before the maintainer approved the run

#### Scenario: Another commit
- **WHEN** a commit is added to a pull request whose run was approved
- **THEN** its new run waits again

#### Scenario: Escape: a changed workflow
- **WHEN** a pull request changes the workflow so that it asks for the environment of `main`
- **THEN** GitHub refuses that job, and it gets no token
- **AND** control: a run of `main` gets it

### Requirement: The public log shows numbers only
The public log of the sandbox suite in CI SHALL show for each test file how many tests passed, failed and were skipped, and nothing else of what the tests printed. The whole output SHALL be kept encrypted, so that only the maintainer can read it.

#### Scenario: Escape: an escape test fails
- **WHEN** a test shows a way out of the sandbox
- **THEN** neither the public log, its annotations nor a readable file of the run names the test or shows its output
- **AND** control: the maintainer finds both in the decrypted output

#### Scenario: The output cannot be encrypted
- **WHEN** encrypting fails
- **THEN** the run fails, and the output is not kept

### Requirement: Tests that need the real sign-in to Claude can be left out
A test that needs a real sign-in to Claude, without using a model, SHALL run unless the caller says that there is none. It SHALL then be reported as skipped. What the same test shows without that sign-in SHALL be a test of its own.

#### Scenario: On a developer's machine
- **WHEN** the suite runs as usual and nobody is signed in to Claude
- **THEN** these tests fail

#### Scenario: In CI
- **WHEN** the suite runs in CI with a made-up credential
- **THEN** these tests are reported as skipped, and the test that a triage cannot write to its copy runs

### Requirement: The stand-ins for the keyring are held against the real one
What the stand-ins for the keyring's programs imitate SHALL be described by one set of tests that runs against the stand-ins and, in CI on Linux, against the real programs with a keyring made for the test and made-up values. It SHALL NOT use the keyring of the person who runs the tests.

#### Scenario: The real programs behave differently
- **WHEN** a new version answers one of the imitated calls in another way
- **THEN** the tests against the real programs fail and name the call

#### Scenario: A developer runs the unit tests
- **WHEN** a developer runs the unit tests on Linux with an open keyring
- **THEN** no item in it is read, changed or removed

### Requirement: The unit tests run on each supported platform
CI SHALL run the unit tests and the end-to-end tests on each platform that a release supports, for each pull request.

#### Scenario: A failure on one platform
- **WHEN** a unit test passes on macOS and fails on Linux
- **THEN** the build of the pull request fails
