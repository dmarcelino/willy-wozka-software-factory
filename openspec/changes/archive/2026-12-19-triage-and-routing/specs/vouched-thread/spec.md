# Spec Delta

## ADDED Requirements

### Requirement: The record holds the issue's labels and who added them
The record SHALL say whether the ticket is a pull request, and SHALL hold the labels on the issue when it is taken, each with whether its latest addition was by someone who can start work, decided by GitHub's numeric user id from the issue's events. A label whose adder GitHub does not tell SHALL count as added by someone who cannot start work.

#### Scenario: Labels at the trigger
- **WHEN** the developer triggers issue 12, which carries `bug` added by the developer and `ui` added by someone else
- **THEN** the record holds `bug` as added by someone who can start work, and `ui` as added by someone who cannot

#### Scenario: Removed and added again
- **WHEN** the developer added `wozka:bugfix`, someone else removed it and added it again, and the developer comments
- **THEN** the record holds `wozka:bugfix` as added by someone who cannot start work

#### Scenario: Adder not told
- **WHEN** GitHub's events do not name who added a label
- **THEN** the record holds it as added by someone who cannot start work

#### Scenario: A pull request
- **WHEN** the developer triggers pull request 31
- **THEN** the record says that the ticket is a pull request
