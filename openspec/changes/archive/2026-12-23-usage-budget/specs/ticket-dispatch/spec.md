# Spec Delta

## ADDED Requirements

### Requirement: Held runs wait without being tried
While the budget holds runs, the factory SHALL start none, and SHALL still do what needs no run, such as ending a ticket whose issue was closed. For a start that is held it SHALL NOT read a pull request's CI on GitHub. A run that waits for a limit of its own SHALL hold only its ticket.

#### Scenario: A close while runs are held
- **WHEN** the budget holds runs, and the pull request of ticket 12 is merged
- **THEN** ticket 12 ends at the next pass

#### Scenario: Ready after the reset
- **WHEN** three tickets were triggered while runs were held, and the limit has reset
- **THEN** they start at the next pass, oldest first, as many as `parallel` allows

#### Scenario: One ticket waits
- **WHEN** only the run of ticket 12 waits, for 15 minutes, and ticket 13 is triggered
- **THEN** ticket 13 starts at the next pass
