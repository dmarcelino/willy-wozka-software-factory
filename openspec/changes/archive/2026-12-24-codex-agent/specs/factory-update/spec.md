# Spec Delta

## MODIFIED Requirements

### Requirement: Smoke test content
The smoke test SHALL check that the factory and Archon report the expected versions, that the providers for Claude and for Codex are accepted, that a workflow of host steps runs to the end, and that Archon's telemetry is off. It SHALL use no model, and SHALL be able to pass when no sandbox can be made.

#### Scenario: Running without sign-in
- **WHEN** the smoke test runs on a machine where nobody is signed in to Claude or Docker
- **THEN** it can pass

#### Scenario: Telemetry came back on
- **WHEN** a new Archon version reports that telemetry is on despite the factory's settings
- **THEN** the smoke test fails

#### Scenario: Codex is not used
- **WHEN** the smoke test runs on a machine whose configuration has no key `codex` and where sbx has no OpenAI credential
- **THEN** it can pass, and it installs no Codex in a sandbox
