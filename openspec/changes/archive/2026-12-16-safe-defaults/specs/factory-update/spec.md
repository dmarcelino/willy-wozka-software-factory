# Spec Delta

## ADDED Requirements

### Requirement: The sandbox defaults are tested
The smoke test SHALL include a check for each sandbox default: no network, the host out of reach, the connectors out of reach, and no SSH agent. Each check SHALL make the attempt from inside a sandbox made with the defaults, and SHALL fail when it cannot show that the attempt was made.

#### Scenario: A default no longer works
- **WHEN** an attempt that a default should block succeeds, for example after a change in sbx
- **THEN** the installation or update fails as with any other failed check

#### Scenario: The attempt was not made
- **WHEN** the program that has to make the attempt does not run in the sandbox
- **THEN** the check fails and does not count as passed

#### Scenario: The machine does not allow a default
- **WHEN** a default does not hold because of a machine-wide sbx setting or rule
- **THEN** every check still runs in a sandbox made with the defaults

### Requirement: Defaults that do not hold are shown
When sbx is ready and a sandbox default does not hold on the machine, an installation or update SHALL complete and SHALL warn that no sandbox for a ticket will start, with each reason and, when the developer can solve it, the command that does.

#### Scenario: The service sends telemetry
- **WHEN** an update runs while the telemetry of sbx's service is on
- **THEN** the update completes with a success exit code
- **AND** a warning shows the command that switches it off, and says that it also affects the developer's own sandboxes

#### Scenario: The machine allows a group of names
- **WHEN** an update runs on a machine whose sbx rules allow names with a wildcard, but not every site
- **THEN** the update completes with a success exit code
- **AND** a warning names the rules and what can still leave a sandbox, and does not say that no sandbox will start

#### Scenario: Every default holds
- **WHEN** an update runs on a machine where every default holds and no rule allows names with a wildcard
- **THEN** there is no such warning
