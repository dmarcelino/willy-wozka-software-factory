# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: The key is kept in the keychain only`
- TO: `### Requirement: The key is kept in the credential store only`

## MODIFIED Requirements

### Requirement: The key is kept in the credential store only
The factory SHALL read the app's private key from the credential store of the platform when a step needs it. The key and the app's tokens SHALL NOT be in the arguments of a program, in the state store, in a message or log, in Archon's environment or in a sandbox. They SHALL NOT be in a file of the factory, other than the key in the private file of the credential store on Linux.

#### Scenario: Escape: looking for them during a run
- **WHEN** a workflow's shell step prints its environment, and an agent looks through its sandbox
- **THEN** neither the key nor a token of the app's is there
- **AND** control: a value put into that environment for the test is found

#### Scenario: GitHub repeats the token
- **WHEN** GitHub refuses a call, and its answer repeats the app's token
- **THEN** the error of the factory does not show it

#### Scenario: Escape: a secret for tests
- **WHEN** a caller names a secret for a sandbox
- **THEN** no name leads to the key of an app, also not when the key is in a private file
- **AND** control: a secret stored for sandboxes is found by its name

### Requirement: A command stores the key
`wozka app-key <id> <file>` SHALL read the private key that GitHub gave the developer, ask GitHub with it which app it belongs to, and store it in the credential store of the platform only when that is the app with this id. It SHALL say the app's name, its owner, where the key is now and what is left to do. It SHALL NOT change or remove the file, and SHALL say that the developer should.

#### Scenario: Stored
- **WHEN** the developer runs `wozka app-key 123456 ~/Downloads/acme-wozka.pem` with the key of that app
- **THEN** the key is in the credential store, and the output names the app, the line for `config.yaml` when it is missing, and the file to remove

#### Scenario: The key of another app
- **WHEN** the key belongs to an app with another id
- **THEN** nothing is stored, and the message names the given id and says that the key may be of another app
- **AND** when GitHub answers with the id of another app, the message names both ids

#### Scenario: Not a private key
- **WHEN** the file is a certificate, a key of another kind, or a text
- **THEN** nothing is stored or sent, and the message says what is expected without showing the file's content

#### Scenario: Another key for the same app
- **WHEN** a key for the app is stored already and the developer gives a new one
- **THEN** the new one takes its place
