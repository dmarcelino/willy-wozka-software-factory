# Spec Delta

## MODIFIED Requirements

### Requirement: Label plus assignee triggers
In the mode label plus assignee, a ticket or pull request of a repo that is no submodule in the machine configuration SHALL be triggered when it carries the trigger label and is assigned to the developer, and both the label and that assignment were set by someone who can start work. The event SHALL be recorded when the later of the two is seen.

#### Scenario: Labelled and assigned by the developer
- **WHEN** the developer adds the trigger label to issue 12 and assigns it to themselves
- **THEN** one trigger event is recorded for issue 12, and the ticket is recorded in the stage `triage`

#### Scenario: Labelled by someone else
- **WHEN** a person who is not on the list adds the trigger label to an issue assigned to the developer
- **THEN** no event is recorded, and the poller logs that it ignored the label and whose it was

#### Scenario: Assigned by someone else
- **WHEN** the developer adds the trigger label and a person who is not on the list assigns the issue to the developer
- **THEN** no event is recorded

#### Scenario: Assigned to another person
- **WHEN** the developer adds the trigger label to an issue assigned only to a colleague
- **THEN** no event is recorded

#### Scenario: A pull request
- **WHEN** the developer adds the trigger label to a pull request the factory did not open, and assigns it to themselves
- **THEN** one trigger event is recorded for that pull request

### Requirement: Label only triggers
In the mode label only, a ticket or pull request of a repo that is no submodule in the machine configuration SHALL be triggered when someone who can start work adds the trigger label. The assignee SHALL NOT matter.

#### Scenario: Labelled by a person on the list
- **WHEN** a person on the project's list adds the trigger label to an issue assigned to nobody
- **THEN** one trigger event is recorded

## ADDED Requirements

### Requirement: Nothing is triggered in a submodule's repo
In a repo that the machine configuration lists as a submodule, the factory SHALL record events only for the pull requests of its tickets. An issue or pull request there that carries the trigger SHALL NOT become a ticket, and `wozka watch` SHALL say so once and name the superproject. A submodule that is only for reading SHALL NOT be watched.

#### Scenario: Escape: an issue in a submodule's repo
- **WHEN** the developer adds the trigger label to an issue of `github.com/acme/platform-api`, a submodule of `github.com/acme/platform`, and assigns it to themselves
- **THEN** no event is recorded, and `wozka watch` says once that tickets for it belong in `github.com/acme/platform`
- **AND** control: the same on an issue of `github.com/acme/platform` triggers it

#### Scenario: A review there
- **WHEN** a colleague with write access to `github.com/acme/platform-api` reviews the pull request that ticket 12 of `github.com/acme/platform` has there
- **THEN** a review event of ticket 12 is recorded

### Requirement: Who can act on a submodule's pull request
On a pull request in a submodule's repo, who can start work SHALL be decided by the people of the superproject's project, and who can review by the rights in the repo of that pull request.

#### Scenario: Escape: write access to the superproject only
- **WHEN** a person who can write to `github.com/acme/platform` but not to `github.com/acme/platform-api` reviews the pull request in `platform-api`
- **THEN** the review does not count
- **AND** control: the same person's review of the superproject's pull request counts
