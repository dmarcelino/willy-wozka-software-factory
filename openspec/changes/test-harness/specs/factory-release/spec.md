# Spec Delta

## ADDED Requirements

### Requirement: Tested on a real sandbox before publishing
The person who publishes a release SHALL first run the sandbox suite on the files of the draft, and SHALL NOT publish it unless the suite passes. The release instructions SHALL contain this step.

#### Scenario: The suite passes
- **WHEN** the sandbox suite passes on the draft's files
- **THEN** the release may be published

#### Scenario: A check did not run
- **WHEN** the installation from the draft's files names a check that did not run
- **THEN** the sandbox suite fails
