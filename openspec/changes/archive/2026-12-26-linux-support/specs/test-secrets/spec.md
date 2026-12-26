# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: Values stay in the keychain`
- TO: `### Requirement: Values stay in the credential store`

## MODIFIED Requirements

### Requirement: Passed into the sandbox
A secret of the second kind SHALL be in the environment of agent steps and shells, under the name the caller gives. It SHALL NOT be in the settings of the sandbox or in the arguments of a program on the host. It SHALL NOT be in a file the factory writes, other than the private file of the credential store on Linux.

#### Scenario: Using it
- **WHEN** a test in an agent step reads the variable
- **THEN** it has the value

#### Scenario: Looking for it on the host
- **WHEN** another program on the host lists running programs with their arguments, or reads the sandbox's settings in sbx
- **THEN** the value is not there

### Requirement: Values stay in the credential store
The factory SHALL read values from the credential store of the platform by name, when a sandbox starts. The state store, messages and logs SHALL hold names only.

#### Scenario: The secret is missing
- **WHEN** the credential store has no secret of that name
- **THEN** the sandbox does not start, and the error shows the name and how to add it

#### Scenario: The value has changed
- **WHEN** the developer stores a new value and the next step starts
- **THEN** the step uses the new value
