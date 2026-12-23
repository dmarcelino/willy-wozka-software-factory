# Spec Delta

## ADDED Requirements

### Requirement: A step that met a limit is not reported to Archon
When a step stops at a limit of the Claude plan, or because of the budget, the factory SHALL record until when the run waits, end everything in the sandbox and check its `.git` file, and only then let the run end. Archon SHALL get neither the message about the limit nor a result of that step.

#### Scenario: The limit is reached
- **WHEN** Claude Code reports that the five-hour limit is reached
- **THEN** nothing in the sandbox runs any more, Archon starts the step no second time, and the tokens the step reported are recorded

#### Scenario: Another failure
- **WHEN** Claude Code ends a step because its sign-in expired
- **THEN** Archon gets that message, and the run fails as before

### Requirement: Asking for the figures gives the sandbox nothing new
Reading the plan's use SHALL open no other site for the sandbox, pass in no credential, load no connector, and run outside the worktree, so that no setting of the repo takes part.

#### Scenario: Escape: a hook of the repo
- **WHEN** the worktree's `.claude/settings.json` names a command to run at the start of a session
- **THEN** reading the figures does not run it
- **AND** control: started in the worktree, Claude Code runs it

## MODIFIED Requirements

### Requirement: Tokens are recorded
The factory SHALL record the tokens each agent step reports, per ticket, run and model, also for a step that failed after it reported them.

#### Scenario: After a step
- **WHEN** an agent step has ended
- **THEN** the ticket's usage has grown by what Claude Code reported

#### Scenario: Triage
- **WHEN** a triage has ended
- **THEN** its tokens are recorded for the ticket it was about

#### Scenario: Two runs of a ticket
- **WHEN** a triage and then a `bugfix` run of ticket 12 have ended
- **THEN** the tokens of each run can be told apart, and the ticket's usage is their sum
