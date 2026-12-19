# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
