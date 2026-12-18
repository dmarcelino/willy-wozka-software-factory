# Spec Delta

## ADDED Requirements

### Requirement: Runs are recorded
The state SHALL keep one record per run: its ticket, the event that started it, the name of its workflow, the engine's id of it once known, when it began and ended, its outcome, a reason from a fixed list, and whether a cancel was asked for it. The outcome SHALL be one of running, succeeded, failed, cancelled, refused and interrupted, and SHALL change only from running. The record SHALL hold no other text.

#### Scenario: A run that ended
- **WHEN** a run is recorded as running and then as succeeded
- **THEN** the record holds both times, and the outcome succeeded

#### Scenario: Ended twice
- **WHEN** a run was recorded as cancelled and another process then records it as failed
- **THEN** the record stays cancelled, and the second process is told that the run had already ended

#### Scenario: A cancel asked by another process
- **WHEN** one process asks to cancel a run that another process holds
- **THEN** the record says that a cancel was asked, and the process that holds the run can read it

#### Scenario: A reason that is not on the list
- **WHEN** a caller records a run as refused with a message as its reason
- **THEN** it is refused, and nothing is recorded

### Requirement: The active runs of the machine
The state SHALL give the runs recorded as running, of every ticket, and of one ticket its latest run. Counting the running runs and recording a new one SHALL be possible in one transaction, so that two processes cannot both take the last free place.

#### Scenario: The last free place
- **WHEN** one place under the parallel limit is free, and two processes at the same moment admit an event of different tickets
- **THEN** exactly one of them records a run, and the other is told that the limit is reached
