# Spec Delta

## MODIFIED Requirements

### Requirement: The poller is the only source of events
Every event that can make the factory work SHALL come from the factory's poller, or from the developer's own machine: a start of work or a spec handed over, from the terminal or through the MCP server. Archon's own triggers and waits SHALL NOT be used. The poller SHALL only read from GitHub and Jira and SHALL NOT post, label or change anything there.

#### Scenario: A pass with news
- **WHEN** the poller reads a repo in which a ticket was labelled and commented on
- **THEN** it records events in the state store and makes no call that writes to GitHub

#### Scenario: A start from the developer's machine
- **WHEN** the developer runs `wozka start` for an issue that has no label
- **THEN** a trigger is recorded without the poller having read one, and nothing is written to GitHub

### Requirement: A ticket is triggered once
A ticket or pull request that is already recorded SHALL NOT be triggered again, also when it has ended, and also when its first trigger came from the developer's machine. Removing the trigger label SHALL NOT be an event.

#### Scenario: Label removed and added again
- **WHEN** the developer removes the trigger label from a ticket in the stage `build` and adds it again
- **THEN** no event is recorded

#### Scenario: An ended ticket
- **WHEN** the developer adds the trigger label again to an issue whose ticket has ended
- **THEN** no event is recorded, and the poller logs that the ticket has ended

#### Scenario: Labelled after a start from the machine
- **WHEN** the developer started an issue with `wozka start`, and then labels it and assigns it to themself
- **THEN** no event is recorded

### Requirement: An event says what caused it
Each event SHALL record how it came: a label, an assignment, a comment, a review, a merge, a close, a pull request marked ready, the developer's terminal or the MCP server. An event that a comment caused SHALL record that comment's id, and a review event that review's id, in the form the factory knows its own comments and reviews by. Code that acts on events SHALL be able to tell an approval by label from one by comment without reading the event's key.

#### Scenario: Two approvals
- **WHEN** the developer adds the approval label to a ticket's pull request and later comments `approved` there
- **THEN** two approval events are recorded, one that came by a label and one that came by a comment, and the second names the comment

#### Scenario: A trigger
- **WHEN** a ticket is triggered by the developer assigning it to themself after the label was added
- **THEN** the trigger event records that it came by an assignment

#### Scenario: A review
- **WHEN** a colleague with write access submits a review
- **THEN** the review event records that it came by a review, and names that review

#### Scenario: Through the MCP server
- **WHEN** a session starts work or hands over a spec through the MCP server
- **THEN** the event records that it came through the MCP server, and not from the terminal
