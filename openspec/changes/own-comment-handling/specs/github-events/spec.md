# Spec Delta

## MODIFIED Requirements

### Requirement: The factory's own comments start nothing
A comment that the state store knows as the factory's own SHALL NOT be an event and SHALL NOT be held back. A comment whose author GitHub marks as a bot SHALL NOT be an event. When the factory confirms a comment as its own after the poller recorded an event that the comment caused, whatever its kind, that event SHALL be set aside in the same transaction.

#### Scenario: The factory's question
- **WHEN** the poller reads a comment the factory posted under the developer's account
- **THEN** no event is recorded for it

#### Scenario: A bot comments
- **WHEN** a bot comments on a ticket's pull request
- **THEN** no event is recorded

#### Scenario: Recognised after the poller saw it
- **WHEN** GitHub gives a comment of the factory back with a changed text, the poller records an event of it as the developer's, and then the host step that posted it records its id
- **THEN** the event is set aside, and starts nothing

## ADDED Requirements

### Requirement: An event says what caused it
Each event SHALL record how it came: a label, an assignment, a comment, a review, a merge or a close. An event that a comment caused SHALL record that comment's id, in the form the factory knows its own comments by. Code that acts on events SHALL be able to tell an approval by label from one by comment without reading the event's key.

#### Scenario: Two approvals
- **WHEN** the developer adds the approval label to a ticket's pull request and later comments `approved` there
- **THEN** two approval events are recorded, one that came by a label and one that came by a comment, and the second names the comment

#### Scenario: A trigger
- **WHEN** a ticket is triggered by the developer assigning it to themself after the label was added
- **THEN** the trigger event records that it came by an assignment

### Requirement: When unsure whose a comment is, it is ignored
A comment from the developer's account that is not known as the factory's own SHALL be ignored when it was created from 1 minute before to 5 minutes after the factory recorded a comment for the same thread whose posting has neither been confirmed nor withdrawn. It SHALL NOT be an event and SHALL NOT be held back, and the poller SHALL say on standard error, without its text, that it ignored it.

#### Scenario: Escape: the factory's comment changed by GitHub
- **WHEN** the factory is killed while posting a comment that GitHub stores with a changed text, and the poller then reads it
- **THEN** no event is recorded for it, and a line names the comment as ignored because it may be the factory's

#### Scenario: Control: the developer comments later
- **WHEN** the developer comments in that thread 10 minutes after that announcement
- **THEN** an event is recorded

#### Scenario: Someone else in that time
- **WHEN** a person on the project's list, who is not the developer, comments within that time
- **THEN** an event is recorded, because the factory posts only as the developer

### Requirement: A thread counts from when it was recorded
On an issue or pull request recorded for a ticket after the ticket's trigger, comments created and reviews submitted before it was recorded SHALL NOT be events. A comment created before it was recorded and edited afterwards by someone who cannot start work SHALL be held back, as on the ticket's own issue.

#### Scenario: A pull request found already open
- **WHEN** a host step finds a pull request already open from the ticket's branch, with a comment of the developer from before, and records it for the ticket
- **THEN** no event is recorded for that comment, and the developer's next comment there is an event

#### Scenario: A pull request the factory opens
- **WHEN** the factory opens a ticket's pull request and the developer comments on it a minute later
- **THEN** an event is recorded
