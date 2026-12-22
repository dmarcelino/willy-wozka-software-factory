# Spec Delta

## MODIFIED Requirements

### Requirement: Pull requests that are left alone
A trigger on a pull request that the factory opened for a ticket SHALL start nothing. `wozka watch` SHALL say once per pull request why, and the events SHALL stay new. A pull request whose changes are a developer's spec SHALL NOT be a pull request ticket: it SHALL be handled as a developer's spec.

#### Scenario: The factory's own pull request
- **WHEN** the developer adds the trigger label to the code pull request that the factory opened for issue 12
- **THEN** nothing starts, and `wozka watch` says once that it is a pull request of the factory's

#### Scenario: A developer's spec
- **WHEN** the developer triggers a draft pull request that adds only `openspec/changes/export-orders/`
- **THEN** its CI is not read, no pull request ticket is recorded for it, and the factory checks it as a developer's spec
