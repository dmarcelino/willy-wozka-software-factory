# Spec Delta

## ADDED Requirements

### Requirement: Whether a sandbox has Codex is kept
The state SHALL keep with the work sandbox of a ticket whether it was made with Codex. It SHALL keep nothing of the OpenAI account: no key, no name and no amount of money.

#### Scenario: After a restart
- **WHEN** the factory is restarted, and a ticket whose sandbox has Codex gets a run without a step for it
- **THEN** the sandbox is kept

#### Scenario: A sandbox from before
- **WHEN** a store of an earlier version is opened
- **THEN** its sandboxes are said to have no Codex, and are otherwise as they were
