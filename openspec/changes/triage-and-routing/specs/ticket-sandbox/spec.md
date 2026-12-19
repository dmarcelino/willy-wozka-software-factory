# Spec Delta

## MODIFIED Requirements

### Requirement: Light sandbox for triage
For triage the factory SHALL make a separate sandbox with a copy of the base branch that cannot be written to. It SHALL reach no site but Claude's, SHALL hold no secret, and SHALL be removed with its copy when triage ends. Besides the copy it SHALL reach two folders of the factory for that triage: the input, which it cannot write to, and the folder for the agent's answer, which the factory empties before each triage.

#### Scenario: Reading the code
- **WHEN** an agent in the light sandbox opens a file of the base branch
- **THEN** it can read it

#### Scenario: Writing to the code
- **WHEN** a program in it, also one with root, writes to the copy
- **THEN** that fails, and the factory's clone is unchanged

#### Scenario: A registry
- **WHEN** a program in it connects to a package registry
- **THEN** the attempt is blocked

#### Scenario: Escape: writing to the input
- **WHEN** a program in it, also one with root, writes to the input folder
- **THEN** that fails, and the factory's input is unchanged

#### Scenario: Control: writing the answer
- **WHEN** the agent writes a file to the folder for its answer
- **THEN** the factory finds the file there after the run

#### Scenario: An answer left from before
- **WHEN** an earlier triage of the ticket left an answer in the folder
- **THEN** the folder is empty when the next triage begins
