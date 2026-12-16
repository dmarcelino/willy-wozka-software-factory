# Spec Delta

## ADDED Requirements

### Requirement: The state store is tested before a new version uses it
The smoke test SHALL check that the new version can create a state store, record in it and read it back. When the factory already has one, the check SHALL use a copy of it. The factory's own store SHALL NOT be changed by the test, and the copy SHALL be gone afterwards.

#### Scenario: There is a state store
- **WHEN** an update runs on a factory that has a state store
- **THEN** the new version opens a copy of it before it becomes active
- **AND** after the update the store holds what it held, and no copy is left

#### Scenario: There is none yet
- **WHEN** an installation or update runs on a factory without a state store
- **THEN** the check runs on a new one in the test's own folder
- **AND** no state store is created in the factory's folder

#### Scenario: The new version cannot use it
- **WHEN** the new version cannot open the copy
- **THEN** the update fails as with any other failed check, and the store is unchanged

#### Scenario: The store is damaged
- **WHEN** the installed version cannot copy the state store because it is damaged
- **THEN** the update stops, names the file, and leaves the previous version active

#### Scenario: The store is in use
- **WHEN** another process of the factory writes to the state store while it is copied
- **THEN** the copy holds either all of a change or nothing of it
