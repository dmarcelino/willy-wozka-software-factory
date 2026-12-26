# Spec Delta

## MODIFIED Requirements

### Requirement: Tested at every start
Before an agent or a shell gets a sandbox, the factory SHALL confirm that the rules in force are the ones it set, and SHALL try from inside the sandbox to reach a site that is not on the list, the claude.ai connectors and a service on the host. When one is not shown to be blocked, nothing SHALL run and the sandbox SHALL be stopped. The factory SHALL say that a site could be reached only when an answer came or sbx's log shows the attempt as allowed.

#### Scenario: Everything is blocked
- **WHEN** all attempts are shown to be blocked
- **THEN** the step runs

#### Scenario: The developer added a rule
- **WHEN** the developer allowed another site for all sandboxes since the last start
- **THEN** the factory closes it for this sandbox before anything runs

#### Scenario: A default stopped working
- **WHEN** one of the attempts gets through
- **THEN** the step fails and names what could be reached

#### Scenario: The attempt was not made
- **WHEN** sbx's log does not show an attempt
- **THEN** the step fails, as when it got through

#### Scenario: No answer in time
- **WHEN** an attempt through sbx's proxy ends without any answer
- **THEN** it is made again, and when it never gets an answer, the step fails and says that this was not tested

#### Scenario: Escape: allowed, but slow
- **WHEN** an attempt ends without an answer and sbx's log shows it as allowed
- **THEN** the step fails at once and names what could be reached
- **AND** control: with the log showing it as blocked, it is made again
