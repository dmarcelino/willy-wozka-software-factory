# Spec Delta

## ADDED Requirements

### Requirement: A pull request is recorded for its ticket
When the factory opens a pull request for a ticket, or finds the one that is open for its branch, it SHALL record it as a thread of that ticket before it returns, so that the poller follows its comments, reviews, merge and close.

#### Scenario: Opened
- **WHEN** a pull request is opened for issue 12
- **THEN** the state store has it as a thread of the ticket for issue 12

#### Scenario: Killed after opening
- **WHEN** the factory was killed after GitHub opened the pull request and before it was recorded, and the step is repeated
- **THEN** the open pull request is found and recorded, and no second one is opened
