# Spec Delta

## ADDED Requirements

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
