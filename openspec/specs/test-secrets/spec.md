# test-secrets Specification

## Purpose

Defines the two opt-in ways in which builds and tests in a sandbox can use a secret, and what each of them does and does not protect.

## Requirements

### Requirement: No secret unless it is asked for
A sandbox SHALL hold and use no secret of the developer, other than through the Claude sign-in, unless the caller names it for that ticket. A file in the repo SHALL NOT be able to name one.

#### Scenario: Nothing is named
- **WHEN** a sandbox is made and no secret is named
- **THEN** no program in it can read or use one

#### Scenario: The repo asks for a secret
- **WHEN** `.wozka/sandbox.yaml` holds a setting for a secret
- **THEN** the file is refused as a file with an unknown setting

### Requirement: Added on the way out
For a secret of the first kind, sbx's proxy SHALL put the value into requests to the one site it is for. A program in the sandbox SHALL only see a placeholder. The site SHALL be open for reading only, unless the caller asks for full access.

#### Scenario: Using it
- **WHEN** a program sends a request to that site with the placeholder in the header for signing in
- **THEN** the site receives the value

#### Scenario: Reading it
- **WHEN** a program looks at its environment and files
- **THEN** it finds the placeholder and not the value

#### Scenario: Another site
- **WHEN** a program sends the placeholder to another site on the list
- **THEN** that site does not receive the value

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

### Requirement: Secrets end with the sandbox
A secret that the factory stored in sbx SHALL be for one sandbox only, and SHALL be gone when that sandbox is removed.

#### Scenario: The ticket ends
- **WHEN** the sandbox of a ticket is removed
- **THEN** `sbx secret ls` shows no secret the factory stored for it

### Requirement: Triage has no secrets
The light sandbox for triage SHALL get neither kind of secret.

#### Scenario: A secret is named for triage
- **WHEN** a caller names a secret for the light sandbox
- **THEN** the call is refused
