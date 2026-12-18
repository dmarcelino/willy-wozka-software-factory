# Spec Delta

## MODIFIED Requirements

### Requirement: An event is recorded once
The state SHALL record each event of the poller with its tracker, its key, its kind, its ticket, its thread, the id of whose action it was, when it happened, how it came, where there is one a commit, and where a comment caused it that comment's id. A second event with the same tracker and key SHALL be refused without an error, and the caller SHALL be told that it was known.

#### Scenario: The same event twice
- **WHEN** two processes record an event with the same key at the same moment
- **THEN** there is one event, and one of them is told that it was known

#### Scenario: Events from before this version
- **WHEN** a state store of the previous version is brought up to date
- **THEN** its comment events and its approvals by comment name the comment that caused them, every event but a trigger says how it came, and a trigger says that this is not known

#### Scenario: Which comment
- **WHEN** an event is recorded with a comment's id in another form than the factory's own comments have
- **THEN** it is refused, and nothing is recorded

### Requirement: An event is handed out until it is done
Events SHALL be handed out oldest first, and an event SHALL stay new until a caller marks it done or sets it aside. Marking it done or setting it aside SHALL be possible together with other records in one transaction. An event that is set aside SHALL NOT be handed out again and SHALL NOT be marked done.

#### Scenario: Killed before it was done
- **WHEN** a process takes an event and is killed before marking it done
- **THEN** the event is handed out again

#### Scenario: Done once
- **WHEN** two processes mark the same event done
- **THEN** one of them is told that it was done already

#### Scenario: Set aside
- **WHEN** an event is set aside
- **THEN** it is no longer handed out, and it is still listed among the events of its ticket as set aside

### Requirement: Threads belong to their ticket
The state SHALL record which issues and pull requests belong to which ticket, each once per tracker, and when each was recorded. A thread SHALL belong to one ticket only. Recording a thread again SHALL NOT change when it was recorded.

#### Scenario: A pull request recorded twice
- **WHEN** the same pull request is recorded for the same ticket again
- **THEN** nothing changes

#### Scenario: Another ticket
- **WHEN** a pull request of one ticket is recorded for another ticket
- **THEN** it is refused, and nothing changes

#### Scenario: Threads from before this version
- **WHEN** a state store of the previous version is brought up to date
- **THEN** its threads count from their ticket's trigger, as before

## ADDED Requirements

### Requirement: Runs, comments and pauses are kept per ticket
The state SHALL keep, per ticket, when each run was admitted and when each comment was recorded before posting, whether the ticket is paused, since when, for runs or for comments, and when its last pause ended. A pause and its end SHALL each be recorded in one transaction with what caused them. The state SHALL hold no text for these.

#### Scenario: Paused while another process posts
- **WHEN** one process pauses a ticket while another is about to record a comment on it
- **THEN** the comment is either recorded and counted before the pause, or refused because of it

#### Scenario: After a restart
- **WHEN** the factory is restarted while a ticket is paused
- **THEN** the ticket is still paused, and the counts are as they were
