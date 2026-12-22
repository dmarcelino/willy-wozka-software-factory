# Spec Delta

## MODIFIED Requirements

### Requirement: The thread is recorded at each authorized action
When the poller records a trigger event, a comment event or a review event, or finds a trigger that the developer's machine recorded, it SHALL record the ticket's title, text and comments, with their authors and times, and the reviews of the ticket's pull requests with their review comments, as it reads them then. The record SHALL say whose action it was and when it happened.

#### Scenario: Triggered
- **WHEN** the developer triggers issue 12, which has a text and two comments
- **THEN** the record of the ticket holds the title, the text and both comments, and names the developer's trigger

#### Scenario: A review
- **WHEN** a colleague with write access submits a review with two comments on ticket 12's pull request
- **THEN** a new record is taken, holds the review and both comments, and names the colleague's review

#### Scenario: Started from the developer's machine
- **WHEN** `wozka start` recorded a trigger for issue 12, and `wozka watch` makes its next pass
- **THEN** the record holds the thread as vouched for at the time of the start, names the developer's trigger, and only then a run starts
