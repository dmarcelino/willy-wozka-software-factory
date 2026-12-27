# Spec Delta

## MODIFIED Requirements

### Requirement: The state of a commit's CI
The factory SHALL read the check runs, the latest per check, and the commit statuses of a commit. Its CI SHALL be red when a check run concluded `failure`, `timed_out` or `startup_failure`, or a status is `failure` or `error`. It SHALL wait while one is `queued`, `in_progress`, `waiting`, `requested`, `pending` or `action_required`. Otherwise it SHALL be green, also with none, unless a workflow run failed without a failed job.

#### Scenario: Failed and running
- **WHEN** one check concluded `failure` and another is `in_progress`
- **THEN** the CI waits

#### Scenario: A re-run that passed
- **WHEN** a check failed and its re-run succeeded
- **THEN** the latest run counts, and the CI is green

#### Scenario: Cancelled
- **WHEN** the only failed-looking check was `cancelled`, and the others succeeded
- **THEN** the CI is green

#### Scenario: A commit status
- **WHEN** every check run succeeded and a commit status of another service is `error`
- **THEN** the CI is red

## ADDED Requirements

### Requirement: A workflow run that failed without a failed job
The factory SHALL find each workflow run of the commit, the latest per workflow and event, that concluded `failure`, `timed_out` or `startup_failure` and of which GitHub shows no failed job or check run. With such a run and nothing red, the CI SHALL be neither green nor red, but have a state of its own. When something else is red, the CI SHALL be red.

#### Scenario: An invalid workflow file
- **WHEN** a workflow run concluded `failure` an hour ago and has no job, and every check run succeeded
- **THEN** the CI is not green, and the run is named as failed without a failed job

#### Scenario: Something else is red
- **WHEN** a workflow run failed without a job, and a check of another workflow concluded `failure`
- **THEN** the CI is red

#### Scenario: A failed job is there
- **WHEN** a workflow run concluded `failure`, and one of its jobs did too
- **THEN** the CI is red, and the run is not named as failed without a failed job

#### Scenario: A later run of the workflow
- **WHEN** a workflow run failed without a job, and a later run of the same workflow for the same event and commit succeeded
- **THEN** the CI is green

#### Scenario: A run that did not fail
- **WHEN** a workflow run was skipped or cancelled, or succeeded, and GitHub lists no job of it
- **THEN** the CI is green

### Requirement: Jobs that GitHub lists late
For two minutes after a workflow run ended, a failed run without a failed job SHALL make the CI wait, because GitHub can list its jobs later. When GitHub does not say when the run ended, the CI SHALL NOT wait for it.

#### Scenario: The job comes some seconds later
- **WHEN** the pull request is read 3 seconds after its workflow run failed, and GitHub lists no job yet
- **THEN** the CI waits, and nothing starts
- **AND** once GitHub lists the failed job, the CI is red

#### Scenario: No job after two minutes
- **WHEN** the same run still has no job two minutes after it ended
- **THEN** the CI no longer waits, and the run counts as failed without a failed job

### Requirement: The agent sees a workflow that failed without a failed job
`ci.json` SHALL list each workflow run that failed without a failed job, with its name, its conclusion and a kind of its own, and its `state` SHALL NOT be `green` then.

#### Scenario: In ci.json
- **WHEN** a run starts for a commit whose workflow failed without a job, and every check run succeeded
- **THEN** `ci.json` lists the checks that succeeded and the failed workflow, and its `state` is not `green`
