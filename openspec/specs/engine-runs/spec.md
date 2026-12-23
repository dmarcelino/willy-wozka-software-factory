# engine-runs Specification

## Purpose

Defines how the factory starts, cancels and reads the runs of a ticket through one narrow interface to the engine, so that every run keeps the checks and rules of the earlier pieces, ends with the factory, and stays within the machine's limits.

## Requirements

### Requirement: One interface to the engine
The factory SHALL start, cancel and read the runs of tickets only through one interface to the engine, with the calls start, cancel and status. Only the implementation of that interface SHALL call Archon's commands for workflow runs. It SHALL reach Archon through its command line only, and SHALL NOT start Archon's server.

#### Scenario: Another part of the factory
- **WHEN** a source file outside the engine's implementation, the smoke test and the tests calls Archon's commands for workflow runs
- **THEN** a test of the factory fails and names the file

#### Scenario: Nothing listens during a run
- **WHEN** a run of a ticket is active
- **THEN** no process that the factory started listens on a network port

### Requirement: A run starts only for an admitted event
Every start SHALL name a recorded event of the ticket. A run SHALL start only after the event was admitted by the check before a run. An event that is refused as handled or as the factory's own SHALL start nothing.

#### Scenario: An own comment
- **WHEN** a start is asked for an event that a comment of the factory's own caused
- **THEN** no run starts, and the event is set aside

#### Scenario: The same event twice
- **WHEN** a start is asked twice for the same new event, by two processes at the same moment
- **THEN** exactly one run starts

### Requirement: A paused ticket is told
When the admission of an event pauses its ticket, the factory SHALL post the notice of the pause on the ticket as the circuit breaker requires, and start no run. The event SHALL stay new.

#### Scenario: Over the limit
- **WHEN** a ticket had 5 runs within the last hour under the default limits, and a start is asked for a sixth event
- **THEN** no run starts, the ticket is paused, one notice is posted, and the event is still new

### Requirement: Checks before the admission
Before it admits an event, the factory SHALL check that no installation or update is in progress, that the repo's token works, and for a superproject the token of each submodule that is not only for reading, that the app configured for the owner of each of those repos can be used there, that the ticket's submodules are still listed and may be used together, that a place under the parallel limit is free, that the ticket has no active run, and that the workflow is allowed. When one fails, nothing SHALL be admitted or counted, the event SHALL stay new, and the caller SHALL be told which check failed.

#### Scenario: During an update
- **WHEN** a start is asked while `wozka update` holds the factory's lock or Archon's hold of the update is set
- **THEN** no run starts, nothing is counted, and the event is still new

#### Scenario: No token
- **WHEN** the keychain holds no token for the ticket's repo
- **THEN** no run starts, the message says how to add the token, and the event is still new

#### Scenario: A run of the ticket is active
- **WHEN** a start is asked for a ticket that has an active run
- **THEN** no second run starts, and the event is still new

#### Scenario: A submodule's token was refused
- **WHEN** the keychain holds a token for `github.com/acme/platform-api` that GitHub does not take any more
- **THEN** no run starts, and the message names that repo and how to replace the token

#### Scenario: A submodule without a token
- **WHEN** the keychain holds none for a listed public submodule
- **THEN** the run starts, and that submodule is only for reading

#### Scenario: A private submodule without a token
- **WHEN** the keychain holds none for a listed submodule that is not public
- **THEN** no run starts, and the message says how to add the token

#### Scenario: The app is not installed
- **WHEN** an app is configured for `acme` and is not installed on the ticket's repo
- **THEN** no run starts, the message says to install it there, and the event is still new

### Requirement: A run is held by the factory
A run SHALL hold its ticket for its whole time, so that no other run and no shell of that ticket can start meanwhile. It SHALL be started in the ticket's worktree, in place, from the factory's own launch folder, with the workflows the factory names, and SHALL NOT be started in the background.

#### Scenario: A shell during a run
- **WHEN** the developer runs `wozka shell` for a ticket while a run of it is active
- **THEN** no shell opens, and the message says that a run is active

#### Scenario: An `.env` in the worktree
- **WHEN** the worktree of a ticket holds an `.env` that names Archon's settings, and a run of it is started
- **THEN** Archon uses the factory's settings
- **AND** the same file takes effect in a control run that Archon starts in the background

### Requirement: Unapproved content starts nothing
When the repo has `.archon/` content or a `.wozka/sandbox.yaml` that the developer has not approved, on the base branch or in the worktree, no workflow step SHALL run. The run SHALL be recorded as refused with the reason `not-approved`, and the caller SHALL get the refusal with the command that shows and approves the content.

#### Scenario: A planted configuration
- **WHEN** an agent left an `.archon/config.yaml` with a command in the worktree, and a run of that ticket is started
- **THEN** the command does not run, the run is recorded as refused, and the refusal names the file and `wozka approve` for the ticket

### Requirement: What every run gets
Every run SHALL get the author of the machine configuration, the developer's `git-lfs` and `sbx`, and nothing else of the developer's environment. Without an author, a run SHALL start, and every step that commits SHALL fail with a message that names the key `author`.

#### Scenario: With an author
- **WHEN** `config.yaml` names `author` as Ana with `ana@acme.example`, and a run commits
- **THEN** the commit has that name and email as author and committer

#### Scenario: Without an author
- **WHEN** `config.yaml` names no author and a step of a run commits
- **THEN** that step fails, the run ends as failed, and the message names `author` in `config.yaml`

### Requirement: A run ends with the factory
When the process that holds a run is asked to stop, the factory SHALL cancel its runs and wait until Archon has ended them. A run left behind by a process that was killed SHALL be cancelled before the next run starts, and SHALL be recorded as interrupted.

#### Scenario: Stopped with Ctrl-C
- **WHEN** the process that holds a run gets SIGINT
- **THEN** Archon's run is cancelled, the ticket's sandbox is stopped, the `.git` file is checked, the run is recorded as cancelled, and then the process ends

#### Scenario: Killed
- **WHEN** the process that holds a run is killed with SIGKILL, and later a start is asked for any ticket
- **THEN** the run left behind is cancelled in Archon and recorded as interrupted before the new run starts

### Requirement: A time limit per run
A run that is still active 4 hours after it started SHALL be cancelled and recorded as interrupted, with the reason `time-limit`.

#### Scenario: A run that hangs
- **WHEN** a step of a run does not end, and the time limit passes
- **THEN** the run is cancelled, its sandbox is stopped, and it is recorded as interrupted with the reason `time-limit`

### Requirement: The parallel limit
At most as many runs as the machine configuration's `parallel` SHALL be active at a time on the machine, for all tickets together. A ticket without an active run SHALL NOT count, also when its sandbox and worktree are there.

#### Scenario: The limit is reached
- **WHEN** `parallel` is 2, two runs are active, and a start is asked for a third ticket
- **THEN** no run starts, the caller is told that the limit is reached, and the event is still new

#### Scenario: Tickets that wait
- **WHEN** `parallel` is 2, ten tickets wait for a review with their sandboxes stopped, and no run is active
- **THEN** a start for another ticket is not refused for the limit

### Requirement: Cancelling a run
Cancelling a ticket SHALL end its active run from any process of the factory, stop its sandbox, check its `.git` file, and record the run as cancelled. Cancelling a ticket without an active run SHALL change nothing and say so.

#### Scenario: From another process
- **WHEN** a run of a ticket is active in one process, and another process of the factory cancels that ticket
- **THEN** Archon's run ends, no further step runs, and the run is recorded as cancelled

#### Scenario: Nothing to cancel
- **WHEN** a ticket has no active run and it is cancelled
- **THEN** nothing changes, and the caller is told that no run was active

### Requirement: The status of a ticket's runs
The status of a ticket SHALL give its latest run: its workflow, when it began and ended, Archon's id of it, and its outcome as one of running, succeeded, failed, cancelled, refused or interrupted, with the reason where there is one. A run SHALL count as succeeded only when Archon ended with success and reports the run completed. A status of Archon that the factory does not know SHALL make the run failed with the reason `unknown-status`.

#### Scenario: A run that succeeded
- **WHEN** a run's workflow ended and Archon reports it completed
- **THEN** the status says succeeded, with its times

#### Scenario: A status Archon added
- **WHEN** a run ends and Archon reports a status for it that this version of the factory does not know
- **THEN** the run is recorded as failed with the reason `unknown-status`, also when Archon ended with success

#### Scenario: A ticket without runs
- **WHEN** the status of a ticket is asked that never had a run
- **THEN** the answer says so

### Requirement: A triage run in the triage sandbox
A start for triage SHALL run the workflow in the ticket's triage sandbox, with its copy of the base branch as the folder Archon works in, after the same checks and admission as any run. It SHALL make no worktree and no sandbox for work, and give the run the places of the factory's input and of the agent's answer, and nothing else. Host steps SHALL refuse to act from a triage's copy.

#### Scenario: A triage start
- **WHEN** a triage of issue 12 is started through the engine
- **THEN** Archon works in the copy of the triage sandbox, the run is recorded for the trigger event with the workflow `triage`, and no worktree exists for the ticket

#### Scenario: Escape: a triage that reaches for a host step
- **WHEN** the developer's `triage.yaml` has a step that runs `wozka host-step comment` in the copy
- **THEN** the step fails, because the copy is not the worktree of a ticket, and nothing is posted

#### Scenario: Control: the same step in a worktree
- **WHEN** the same step runs in the worktree of a routed ticket
- **THEN** the comment is posted

### Requirement: Unapproved content is told on the ticket
When a run is refused because the repo has content the developer has not approved, the factory SHALL post one comment on the ticket that it waits for the developer to approve the repo's files on their machine, once per ticket and content, and `wozka watch` SHALL name the command that approves. A comment from someone who can start work SHALL then start the ticket again.

#### Scenario: Not approved at triage
- **WHEN** the base branch holds `.archon/config.yaml` that the developer has not approved, and a ticket is triggered
- **THEN** one comment on the issue says that the factory waits for the developer's approval on their machine, and `wozka watch` names `wozka approve github.com/acme/webshop`

#### Scenario: The same content again
- **WHEN** the developer comments without approving, and the run is refused for the same content
- **THEN** no second comment is posted

#### Scenario: Approved, then a comment
- **WHEN** the developer approves the content and comments on the issue
- **THEN** triage starts

### Requirement: A run that met a limit of the plan
A run that stopped at a limit of the Claude plan or because of the budget SHALL be ended by the factory, as a cancelled run is, and be recorded as interrupted with the reason `usage-limit` and with until when it waits. A run of Archon's SHALL NOT be left waiting. A cancel, a stop of the factory or the time limit that came first SHALL keep its own outcome.

#### Scenario: The limit is reached
- **WHEN** a step of a run meets the five-hour limit
- **THEN** within a minute Archon's run has ended, the place under `parallel` is free, and the run is recorded as interrupted with `usage-limit`

#### Scenario: Another run of the ticket afterwards
- **WHEN** that run is continued after the reset
- **THEN** Archon starts it in the same worktree without waiting for the earlier one

#### Scenario: The holder is killed
- **WHEN** the process that holds the run is killed right after the step met the limit
- **THEN** the next start records the run as left behind, and it is not continued before the reset
