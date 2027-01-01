# Spec Delta

## ADDED Requirements

### Requirement: A project can accept rights and runners in CI
A project MAY hold `ci_rights` and `ci_runners`, each with the one value `accepted`. Without them nothing is accepted. Each SHALL be shown and changed like `ci_secrets`: by `wozka config`, with `--project` when there is more than one, and a session SHALL be able to read them and only to ask for a change.

#### Scenario: Rights accepted
- **WHEN** a project holds `ci_rights: accepted`
- **THEN** runs start in its repos also when a job for the factory's branches has a token that can write, or states no rights

#### Scenario: A file without them
- **WHEN** a project holds neither key
- **THEN** the file means what it meant before, and such jobs keep runs from starting

#### Scenario: Shown
- **WHEN** `wozka config show` runs for a project with `ci_runners: accepted`
- **THEN** it lists `ci_rights` as not set and `ci_runners` as `accepted`

### Requirement: Mistakes about rights and runners in CI are refused
A `ci_rights` or a `ci_runners` with another value than `accepted`, or outside a project, SHALL be refused with the key, the project and the one value that is allowed.

#### Scenario: Another value
- **WHEN** a project holds `ci_runners: self-hosted`
- **THEN** the file is refused, and the message names the project and says to write `accepted` or to remove the key

#### Scenario: Outside a project
- **WHEN** the file holds `ci_rights: accepted` at its top level
- **THEN** the file is refused, and the message names the key
