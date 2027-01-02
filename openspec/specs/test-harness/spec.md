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
- **WHEN** a pull request is built and its unit tests run
- **THEN** the sandbox suite is not started by that workflow, which holds no token for it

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
A test that uses a model SHALL run only when the developer asks for it, because it uses their Claude plan or their ChatGPT plan, or costs money on their OpenAI account. The developer SHALL be able to ask for each of the two alone. Otherwise it SHALL be reported as skipped.

#### Scenario: The sandbox suite runs as usual
- **WHEN** the sandbox suite runs and the developer did not ask for the tests with a model
- **THEN** no request for a model is made, and those tests are reported as skipped

#### Scenario: The developer asks for them
- **WHEN** the developer asks for the tests with a model and nobody is signed in to Claude in sbx
- **THEN** they fail and say so

#### Scenario: Only those of Codex
- **WHEN** the developer asks for the tests with a model of OpenAI and sbx has no OpenAI credential
- **THEN** they fail and say so, and the tests with Claude's model are reported as skipped

### Requirement: GitHub is not called without asking
The tests SHALL use a stand-in for GitHub on the same machine. A test that uses the real GitHub SHALL run only when the developer asks for it and names a repo made for tests. Otherwise it SHALL be reported as skipped.

#### Scenario: The tests run as usual
- **WHEN** any of the suites runs and the developer did not ask for the tests with GitHub
- **THEN** no request with a token is made, and those tests are reported as skipped

#### Scenario: The developer asks for them
- **WHEN** the developer asks for them and the keychain has no token for the repo they named
- **THEN** they fail and say so

#### Scenario: Nothing is left
- **WHEN** those tests have ended, also after a failure
- **THEN** the branches they made are gone and their pull requests are closed, or the error names what is left

### Requirement: The stand-in for GitHub is held against the real one
What the stand-in for GitHub imitates SHALL be described by one set of tests that runs against the stand-in and, on request, against the real GitHub.

#### Scenario: GitHub behaves differently
- **WHEN** GitHub answers one of the imitated calls in another way
- **THEN** the tests with the real GitHub fail and name the call

### Requirement: No conclusion about GitHub's pages from a stand-in
Whether GitHub loads an image, notifies somebody or closes an issue for a text SHALL be tested on the real GitHub. The stand-in SHALL say in its source that it does none of this.

#### Scenario: A rule for text is added
- **WHEN** a rule of the cleaning relies on how GitHub reads a text
- **THEN** the tests with the real GitHub have a text for it

### Requirement: Rules about other people are tried with a second account
The tests of who counts SHALL run against the stand-in for GitHub with made-up people. On request, and only when the developer names a second GitHub account with its own token for the test repo, the same tests SHALL run against the real GitHub. Without that account they SHALL be reported as skipped, and SHALL name what they would have shown.

#### Scenario: No second account
- **WHEN** the developer asks for the tests with GitHub and names no second account
- **THEN** the tests about other people are reported as skipped, and the rest run

#### Scenario: A label by the second account
- **WHEN** the tests run with a second account, which adds the trigger label to an issue assigned to the developer
- **THEN** the poller records no event, on the real GitHub as on the stand-in

### Requirement: The stand-in imitates the events
The stand-in for GitHub SHALL serve the lists the poller reads, with people other than the developer, ids that only grow, conditional answers and pages. A test SHALL be able to add a label, an assignment, a comment, an edit, a review, a merge or a close as a given person.

#### Scenario: A test adds a label as a colleague
- **WHEN** a test adds the trigger label as a made-up colleague
- **THEN** the stand-in's list of events names that colleague as the actor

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

### Requirement: Jira is not called without asking
The tests SHALL use a stand-in for Jira on the same machine. A test that uses the real Jira SHALL run only when the developer asks for it and names a Jira project made for tests. Otherwise it SHALL be reported as skipped.

#### Scenario: The tests run as usual
- **WHEN** any of the suites runs and the developer did not ask for the tests with Jira
- **THEN** no request goes to Atlassian, and those tests are reported as skipped

#### Scenario: No token
- **WHEN** the developer asks for them and the keychain has no token for the site
- **THEN** they fail and say so

#### Scenario: What is left
- **WHEN** those tests have ended, also after a failure
- **THEN** the issues they made are deleted, or are named when the account may not delete issues

### Requirement: The stand-in for Jira is held against the real one
What the stand-in for Jira imitates SHALL be described by one set of tests that runs against the stand-in and, on request, against the real Jira. It SHALL refuse a call it does not know, and SHALL say in its source what it does not show.

#### Scenario: Jira behaves differently
- **WHEN** Jira answers one of the imitated calls in another way
- **THEN** the tests with the real Jira fail and name the call

#### Scenario: A late search
- **WHEN** a test lets the stand-in's search lag behind
- **THEN** a new label is not in the search until the test lets it catch up, and the issue read by its id shows it

### Requirement: Rules about other people in Jira
The tests of who counts in Jira SHALL run against the stand-in, in which a test can act as a given person, an app or a service desk customer. On request, and only with a second Jira account for the test project, those that a second account can show SHALL run against the real Jira.

#### Scenario: No second account
- **WHEN** the developer asks for the tests with Jira and names no second account
- **THEN** the tests about other people are reported as skipped, and the rest run

### Requirement: A real app is tried only on request
The tests of the app SHALL run against the stand-in for GitHub. The same tests SHALL run against the real GitHub only when the developer names an app that is installed on the repo for tests. Without one they SHALL be reported as skipped.

#### Scenario: No app named
- **WHEN** the developer asks for the tests with GitHub and names no app
- **THEN** the tests of the app are reported as skipped, and the rest run

#### Scenario: An app is named
- **WHEN** the developer names an app whose key is in the keychain
- **THEN** a comment, a reply and a draft pull request of the app's are made in the repo for tests, and removed or closed after it

#### Scenario: GitHub behaves differently
- **WHEN** GitHub answers a call of the app's in another way than the stand-in
- **THEN** the test fails and names the call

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
CI SHALL run the unit tests, the end-to-end tests and the build on each platform that a release supports, every night in which `main` is at a commit that did not pass yet, and for each version tag.

#### Scenario: A failure on one platform
- **WHEN** a unit test passes on macOS and fails on Linux arm64
- **THEN** the checks of the pull request fail

#### Scenario: A failure on macOS only
- **WHEN** a unit test passes on Linux and fails on macOS
- **THEN** the run of the next night fails, and a version tag at that commit gives no draft

### Requirement: One run with every part real
There SHALL be a test that takes one small ticket from its trigger to its end with an installed release, the real Archon, sbx, Claude and GitHub, and no stand-in. It SHALL pass only when triage ran, a pull request of the factory holds the change that the ticket asked for, and the end of the ticket left nothing of it running.

#### Scenario: From the trigger to the end
- **WHEN** the test labels and assigns a new issue that asks for one line in one file
- **THEN** a pull request from a branch of the factory holds that line, and once the issue is closed the pull request is closed and the ticket's branch and sandbox are gone

#### Scenario: A run that fails
- **WHEN** a run of the ticket fails, or no pull request is open within the time limit of the test
- **THEN** the test fails, and names the last run, its result and where its log is

#### Scenario: What it used
- **WHEN** the test has ended
- **THEN** it prints the workflow that triage chose, and the time and tokens of each run

### Requirement: The real run starts only on request
No other suite and no CI job SHALL start the run with every part real. It SHALL start only when the developer names a repo made for tests, a folder with the files of a release, and agrees to the use of a model. When one of these or a part it needs is missing, it SHALL fail before it makes anything, and name all that is missing.

#### Scenario: The other suites
- **WHEN** the unit tests, the sandbox suite or the GitHub suite run
- **THEN** no ticket is made and no model is used for this test

#### Scenario: Nobody is signed in
- **WHEN** the run is asked for, and sbx has no sign-in for Claude and the repo has no token
- **THEN** it fails, names both, and no issue was made

### Requirement: The real run touches only its own
The run SHALL use a factory folder of its own and SHALL leave the developer's configuration, tickets and sandboxes as they were. It SHALL refuse a repo that the developer's own factory is configured to watch. What it made on GitHub and on the machine SHALL be gone afterwards, also after a failure, or the error SHALL name what is left. The closed issue and pull request stay.

#### Scenario: The developer's factory watches the repo
- **WHEN** the developer's machine configuration names the repo for tests
- **THEN** the run fails and says so, and no issue was made

#### Scenario: Stopped in the middle
- **WHEN** the test fails while a run is active
- **THEN** the run is ended, the issue and the pull request are closed, and the branch and the sandbox are gone, or the error names them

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
