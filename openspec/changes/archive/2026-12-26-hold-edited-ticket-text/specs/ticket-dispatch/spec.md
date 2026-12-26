# Spec Delta

## ADDED Requirements

### Requirement: A ticket with an unconfirmed text starts nothing
While the record of a ticket waits for a confirmation of its text, the factory SHALL start no run for it, triage included, and SHALL read no CI for it. Its events SHALL stay new. A close or a merge SHALL still end the ticket.

#### Scenario: Escape: an issue rewritten over the weekend
- **WHEN** the developer labels an outsider's issue and assigns it, the outsider rewrites its text while `wozka watch` is not running, and `wozka watch` is started two days later
- **THEN** no run starts, and no input for an agent holds the rewritten text
- **AND** control: when nobody edited the issue in between, triage starts

#### Scenario: The developer confirms
- **WHEN** the developer then reads the issue and comments on it
- **THEN** triage starts, with the text as it stands and the comment

#### Scenario: Closed while it waits
- **WHEN** the issue is closed while the ticket waits
- **THEN** the ticket ends

### Requirement: An unconfirmed text is told once
For each record that waits for a confirmation the factory SHALL post one comment on the ticket. It SHALL say that the title or text changed after the ticket was handed over, that nothing starts, and that a comment of someone who can start work confirms it as it stands. It SHALL quote nothing and name nobody. The notice of held-back text SHALL NOT be posted beside it. `wozka watch` SHALL name the ticket once.

#### Scenario: Two passes
- **WHEN** a ticket waits for a confirmation during several passes
- **THEN** the ticket has one comment about it, and `wozka watch` printed one line

#### Scenario: The comment could not be posted
- **WHEN** GitHub gives no answer to the comment
- **THEN** no run starts, and the comment is tried again at a later pass

#### Scenario: Edited again after the confirmation
- **WHEN** the outsider edits the issue after the developer's confirming comment and before the poller reads it
- **THEN** the ticket waits again, and gets one more comment
