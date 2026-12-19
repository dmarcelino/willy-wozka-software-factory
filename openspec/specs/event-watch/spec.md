# event-watch Specification

## Purpose

Defines `wozka watch`, the command that keeps the factory listening for events while the developer is logged in: what it checks at its start, how often it reads, and how it stops.

## Requirements

### Requirement: Watching runs in the foreground
`wozka watch` SHALL read every project of the machine configuration at a fixed interval until it is stopped, and start runs for the recorded events while it reads. It SHALL NOT start itself again, install a background service or keep running after its terminal session ends. With `--once` it SHALL make one pass, start no run, and end.

#### Scenario: Stopped by the developer
- **WHEN** the developer presses Ctrl-C during a pass
- **THEN** the pass ends after the call in progress, what was read is recorded, and the command ends with code 0

#### Scenario: One pass
- **WHEN** the developer runs `wozka watch --once`
- **THEN** each repo is read once, the events are printed, no run starts, and the command ends

#### Scenario: Reading goes on during a run
- **WHEN** a triage run takes ten minutes
- **THEN** passes go on at the interval meanwhile, and events of other tickets start runs

### Requirement: One watcher per factory folder
Only one `wozka watch` SHALL run for a factory folder. A second SHALL end at once with an error that says one is running, and change nothing.

#### Scenario: Started twice
- **WHEN** `wozka watch` is started while another runs for the same folder
- **THEN** the second ends with code 1 and says so

### Requirement: Checks at the start
At its start `wozka watch` SHALL read the machine configuration, check each repo's token as the host steps do, ask GitHub who owns each token, and resolve each login on the lists to its user id. A repo whose token is missing, refused or owned by another account than the others SHALL NOT be watched, and SHALL be named with what to do. A configuration error or a login that is not found SHALL stop the start.

#### Scenario: A token is missing
- **WHEN** one of two repos has no token in the keychain
- **THEN** the other repo is watched, and the message names the missing token and the command to add it

#### Scenario: A login is not found
- **WHEN** a login on a project's list does not exist on GitHub
- **THEN** `wozka watch` ends with code 1 and names the login and the project, before reading anything

#### Scenario: Tokens of two accounts
- **WHEN** the tokens of two repos belong to different GitHub accounts
- **THEN** only the repos of the first account read are watched, and the others are named

### Requirement: Leftovers are swept at the start
At its start, after the checks, `wozka watch` SHALL run the sweeper of the sandbox driver once, and print what it removed and what it could not.

#### Scenario: A sandbox left behind
- **WHEN** a sandbox of an ended ticket is still there when `wozka watch` starts
- **THEN** it is removed, and the output says so

### Requirement: The interval
The interval SHALL be 30 seconds unless the machine configuration names another of at least 10 seconds. When GitHub asks for a longer interval for a list, that list SHALL be read no more often than GitHub asks.

#### Scenario: GitHub asks for more time
- **WHEN** GitHub answers a call with an interval of 60 seconds
- **THEN** that call is made again only after 60 seconds

### Requirement: A failed pass is not the end
When reading a repo fails, `wozka watch` SHALL say which repo and why, keep what was recorded, and read it again at the next pass. Only a damaged or newer state store, or an update in progress, SHALL end it.

#### Scenario: No answer from GitHub
- **WHEN** GitHub does not answer during a pass
- **THEN** the error names the repo, and the next pass reads it again from where reading stopped

#### Scenario: An update starts
- **WHEN** an update of the factory changes the form of the state store while `wozka watch` runs
- **THEN** `wozka watch` ends with code 1 and says to start it again

### Requirement: What it prints
`wozka watch` SHALL print one line per recorded event on standard output, and one per ignored or held-back action on standard error, naming the repo, the issue or pull request, the kind and whose it was, and never the text of a comment. `--json` SHALL be accepted only with `--once`, and SHALL then print one JSON document with the events of that pass.

#### Scenario: A comment from someone else
- **WHEN** a person who is not on the list comments on a ticket
- **THEN** a line on standard error says that the comment was held back, with its id and author login, without its text

#### Scenario: JSON for a script
- **WHEN** a script runs `wozka watch --once --json`
- **THEN** all of standard output can be read as one JSON document that lists the recorded events

#### Scenario: JSON without once
- **WHEN** the developer runs `wozka watch --json`
- **THEN** it is refused as wrong usage, with code 2

### Requirement: A paused ticket is named
`wozka watch` SHALL say on standard error, once per pause while it runs, which ticket of a watched repo is paused, whether for runs or for comments, and the command that ends the pause. It SHALL say it for a pause that began while it was not running, at its first pass.

#### Scenario: Paused during a pass
- **WHEN** a host step pauses ticket 12 while `wozka watch` runs
- **THEN** within one interval a line on standard error names the repo, ticket 12, that it was paused for comments, and `wozka resume`, and no later pass of that `wozka watch` repeats it

#### Scenario: Paused before the start
- **WHEN** `wozka watch` starts while a ticket is paused
- **THEN** the line is printed at its first pass

### Requirement: Runs end with the watcher
When `wozka watch` is stopped with Ctrl-C, SIGTERM or SIGHUP, it SHALL stop starting runs, cancel the runs it holds through the engine, wait until each has ended, and then end. At its next start, each of those runs SHALL be continued once for the same event.

#### Scenario: Ctrl-C during a triage
- **WHEN** the developer presses Ctrl-C while a triage runs
- **THEN** the run is recorded as cancelled, the watcher ends after it, and at the next start triage begins again for the same event

### Requirement: A line for each run
`wozka watch` SHALL print a line on standard output when it starts a run and when a run ends, naming the repo, the issue, the workflow and the outcome, and on standard error what the engine refused and why. No text of the ticket or of an agent SHALL be in them.

#### Scenario: A triage that asks
- **WHEN** a triage of issue 12 ends with questions
- **THEN** one line says that triage of issue 12 started, and one that it ended with questions posted

#### Scenario: A failed triage
- **WHEN** a triage fails
- **THEN** a line on standard error names the ticket and the reason, without the agent's text
