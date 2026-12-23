# Spec Delta

## MODIFIED Requirements

### Requirement: The stage moves to review with the pull request
Opening the ticket's pull request, or finding the one that is open for its branch, SHALL move the ticket from `build` to `review` in the same transaction that records the pull request, unless the pull request is a draft. For a ticket with several repos, the last pull request of the step SHALL move it.

#### Scenario: Ready for review
- **WHEN** a `bugfix` run opens its pull request
- **THEN** the ticket is in `review`, and the pull request is recorded as a thread of the ticket

#### Scenario: A draft
- **WHEN** a workflow opens the ticket's pull request as a draft
- **THEN** the ticket stays in `build`

#### Scenario: Several pull requests
- **WHEN** a `bugfix` run changed two repos, and the second pull request cannot be opened
- **THEN** the step fails, the first is recorded, and the ticket stays in `build`
- **AND** a comment from the developer starts the work again, which finds the first and opens the second
