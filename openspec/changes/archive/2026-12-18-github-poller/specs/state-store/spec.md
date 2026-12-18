# Spec Delta

## ADDED Requirements

### Requirement: An event is recorded once
The state SHALL record each event of the poller with its tracker, its key, its kind, its ticket, its thread, the id of whose action it was, when it happened and, where there is one, a commit. A second event with the same tracker and key SHALL be refused without an error, and the caller SHALL be told that it was known.

#### Scenario: The same event twice
- **WHEN** two processes record an event with the same key at the same moment
- **THEN** there is one event, and one of them is told that it was known

### Requirement: An event is handed out until it is done
Events SHALL be handed out oldest first, and an event SHALL stay new until a caller marks it done. Marking it done SHALL be possible together with other records in one transaction.

#### Scenario: Killed before it was done
- **WHEN** a process takes an event and is killed before marking it done
- **THEN** the event is handed out again

#### Scenario: Done once
- **WHEN** two processes mark the same event done
- **THEN** one of them is told that it was done already

### Requirement: Where reading stopped is kept
The state SHALL keep, per repo and per list of GitHub, where reading stopped and the tag GitHub gave for a conditional call. It SHALL be changed in the same transaction as the events read up to there.

#### Scenario: Killed between two pages
- **WHEN** the poller is killed after recording the events of one page and before the next
- **THEN** the next start reads on from the end of that page

### Requirement: Threads belong to their ticket
The state SHALL record which issues and pull requests belong to which ticket, each once per tracker. A thread SHALL belong to one ticket only.

#### Scenario: A pull request recorded twice
- **WHEN** the same pull request is recorded for the same ticket again
- **THEN** nothing changes

#### Scenario: Another ticket
- **WHEN** a pull request of one ticket is recorded for another ticket
- **THEN** it is refused, and nothing changes
