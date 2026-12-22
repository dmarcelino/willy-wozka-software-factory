# Spec Delta

## ADDED Requirements

### Requirement: A developer's spec moves its spec pull request
For a developer's spec on GitHub, the step SHALL move the Project items whose content is the spec pull request, at `started` and at `review`, as for a pull request that is a ticket. It SHALL NOT move the items of the code pull request or of an issue the spec names.

#### Scenario: Started
- **WHEN** spec pull request 57 is on a Project with a Status field, and `story-build` moves the status at `started`
- **THEN** the item of pull request 57 moves to "In Progress"

#### Scenario: Escape: an issue named in the spec
- **WHEN** the description of spec pull request 57 says `Closes #13`, and issue 13 is on the same Project
- **THEN** issue 13's item is not changed
- **AND** control: the item of pull request 57 is changed

### Requirement: A terminal spec has no status to move
For a terminal spec, the step SHALL succeed, send nothing to GitHub, and say that the ticket has no issue. `status --to review` SHALL still move the ticket from `build` to `review`.

#### Scenario: From the terminal
- **WHEN** `story-build` of `spec-export-orders` moves the status at `started`
- **THEN** nothing is sent, the step succeeds, and its result says that the ticket has no issue
