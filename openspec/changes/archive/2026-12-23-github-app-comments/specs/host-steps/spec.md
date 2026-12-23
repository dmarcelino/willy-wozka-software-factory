# Spec Delta

## MODIFIED Requirements

### Requirement: Comments are recorded before they are posted
On request the factory SHALL post a comment on the ticket's issue or pull request. It SHALL record the comment's fingerprint before and its id after posting, and SHALL withdraw the record only when GitHub clearly refused the comment. When a record with the same fingerprint for the same thread has neither been confirmed nor withdrawn, the factory SHALL first look in that thread for a comment with that fingerprint from the account that record was made for, the developer's or the app's, created after that record, and SHALL take the one it finds as its own instead of posting again.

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

#### Scenario: Repeated with an app
- **WHEN** the factory is killed after GitHub took a comment of the app's and before its id was recorded, and the step is repeated
- **THEN** no second comment is posted, and the step returns the id of the first

#### Scenario: Escape: somebody else's comment with the same text
- **WHEN** the step is repeated, the app's comment did not arrive, and the developer posted the same text in that thread meanwhile
- **THEN** the developer's comment is not taken for the factory's, and the app posts its own
- **AND** control: the same text by the app's account is taken, and nothing is posted
