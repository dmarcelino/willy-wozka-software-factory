# Spec Delta

## MODIFIED Requirements

### Requirement: Comments are recorded before they are posted
On request the factory SHALL post a comment on the ticket's issue or pull request. It SHALL record the comment's fingerprint before and its id after posting, and SHALL withdraw the record only when GitHub clearly refused the comment. When a record with the same fingerprint for the same thread has neither been confirmed nor withdrawn, the factory SHALL first look in that thread for a comment from the developer's account with that fingerprint, created after that record, and SHALL take the one it finds as its own instead of posting again.

#### Scenario: Posted
- **WHEN** a comment was posted
- **THEN** the factory recognises it as its own by its id

#### Scenario: No answer
- **WHEN** the connection ends before GitHub has answered
- **THEN** the step fails, and the comment is still recognised by its fingerprint if it did arrive

#### Scenario: Refused
- **WHEN** GitHub answers that the comment is not allowed
- **THEN** the step fails with that reason, and a later comment with that text is not taken for the factory's

#### Scenario: A thread of something else
- **WHEN** a comment is asked for on another issue than the ticket or its pull request
- **THEN** it is refused

#### Scenario: A repeated step posts once
- **WHEN** the factory is killed after GitHub took a comment and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, the step returns the id of the first, and the agent's file is removed

#### Scenario: Repeated after the comment did not arrive
- **WHEN** the connection ended before GitHub took a comment, and the step is repeated
- **THEN** the comment is posted once

## ADDED Requirements

### Requirement: No comment that reads as an approval
The factory SHALL refuse to post a comment whose text, as it would be posted, is exactly `approved` apart from white space at its start and end, on an issue or on a pull request. Nothing SHALL be recorded or posted then.

#### Scenario: Escape: an agent writes approved
- **WHEN** an agent's file for a comment on the ticket's draft pull request holds `approved` and a line break
- **THEN** nothing is posted, the step fails and says why, and no approval event is recorded

#### Scenario: Control: the word in a sentence
- **WHEN** an agent's file holds "The spec is ready to be approved."
- **THEN** the comment is posted
