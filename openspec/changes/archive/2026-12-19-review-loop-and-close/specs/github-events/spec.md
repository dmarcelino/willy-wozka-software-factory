# Spec Delta

## MODIFIED Requirements

### Requirement: The factory's own comments start nothing
A comment that the state store knows as the factory's own SHALL NOT be an event and SHALL NOT be held back. This holds for replies in the threads of review comments too, and for the review that GitHub records for such a reply. A comment whose author GitHub marks as a bot SHALL NOT be an event. When the factory confirms a comment as its own after the poller recorded an event that the comment or its review caused, whatever its kind, that event SHALL be set aside in the same transaction.

#### Scenario: The factory's question
- **WHEN** the poller reads a comment the factory posted under the developer's account
- **THEN** no event is recorded for it

#### Scenario: A bot comments
- **WHEN** a bot comments on a ticket's pull request
- **THEN** no event is recorded

#### Scenario: Recognised after the poller saw it
- **WHEN** GitHub gives a comment of the factory back with a changed text, the poller records an event of it as the developer's, and then the host step that posted it records its id
- **THEN** the event is set aside, and starts nothing

#### Scenario: Escape: the review of a reply
- **WHEN** the factory replies in the thread of a review comment, and GitHub lists a new review by the developer's account for that reply
- **THEN** no review event is recorded for it, and no fix run starts
- **AND** control: a review that the developer submits on the pull request outside the unsure window is an event

#### Scenario: Escape: recognised after the poller saw the review
- **WHEN** the poller records a review event for the review of a reply before the host step recorded the reply's ids, because the computer's clock is wrong
- **THEN** the step sets that event aside when it records them, and it starts nothing

### Requirement: When unsure whose a comment is, it is ignored
A comment from the developer's account that is not known as the factory's own SHALL be ignored when it was created from 1 minute before to 5 minutes after the factory recorded a comment for the same thread whose posting has neither been confirmed nor withdrawn. The same SHALL hold for a review from the developer's account, by the time it was submitted. It SHALL NOT be an event and SHALL NOT be held back, and the poller SHALL say on standard error, without its text, that it ignored it.

#### Scenario: Escape: the factory's comment changed by GitHub
- **WHEN** the factory is killed while posting a comment that GitHub stores with a changed text, and the poller then reads it
- **THEN** no event is recorded for it, and a line names the comment as ignored because it may be the factory's

#### Scenario: Control: the developer comments later
- **WHEN** the developer comments in that thread 10 minutes after that announcement
- **THEN** an event is recorded

#### Scenario: Someone else in that time
- **WHEN** a person on the project's list, who is not the developer, comments within that time
- **THEN** an event is recorded, because the factory posts only as the developer

#### Scenario: Escape: killed while replying
- **WHEN** the factory is killed after posting a reply in a review comment's thread and before recording its ids, and the poller then reads the review GitHub made of it
- **THEN** no event is recorded for that review, and a line names it as ignored because it may be the factory's

### Requirement: An event says what caused it
Each event SHALL record how it came: a label, an assignment, a comment, a review, a merge, a close or a pull request marked ready. An event that a comment caused SHALL record that comment's id, and a review event that review's id, in the form the factory knows its own comments and reviews by. Code that acts on events SHALL be able to tell an approval by label from one by comment without reading the event's key.

#### Scenario: Two approvals
- **WHEN** the developer adds the approval label to a ticket's pull request and later comments `approved` there
- **THEN** two approval events are recorded, one that came by a label and one that came by a comment, and the second names the comment

#### Scenario: A trigger
- **WHEN** a ticket is triggered by the developer assigning it to themself after the label was added
- **THEN** the trigger event records that it came by an assignment

#### Scenario: A review
- **WHEN** a colleague with write access submits a review
- **THEN** the review event records that it came by a review, and names that review

## ADDED Requirements

### Requirement: A pull request marked ready
The poller SHALL record an event when a pull request of a recorded ticket is marked ready for review, whoever did it. Converting a pull request to a draft SHALL NOT be an event.

#### Scenario: Marked ready
- **WHEN** the developer marks ticket 12's draft pull request ready for review
- **THEN** one event is recorded that the pull request was marked ready

#### Scenario: Back to a draft
- **WHEN** a person converts that pull request to a draft
- **THEN** no event is recorded
