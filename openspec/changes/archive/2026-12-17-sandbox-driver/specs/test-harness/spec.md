# Spec Delta

## ADDED Requirements

### Requirement: No model without asking
A test that uses a model SHALL run only when the developer asks for it, because it uses their Claude plan. Otherwise it SHALL be reported as skipped.

#### Scenario: The sandbox suite runs as usual
- **WHEN** the sandbox suite runs and the developer did not ask for the tests with a model
- **THEN** no request for a model is made, and those tests are reported as skipped

#### Scenario: The developer asks for them
- **WHEN** the developer asks for the tests with a model and nobody is signed in to Claude in sbx
- **THEN** they fail and say so
