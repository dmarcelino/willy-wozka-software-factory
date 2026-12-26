# Spec Delta

## MODIFIED Requirements

### Requirement: One token per repo
The factory SHALL use for a repo only the token that the developer stored for exactly that repo, in the credential store of the platform. It SHALL NOT use a token from the environment, from git's own settings or from another program.

#### Scenario: Two repos
- **WHEN** the developer stored a token for `github.com/acme/webshop` and a ticket works on `github.com/acme/api`
- **THEN** that token is not used

#### Scenario: A token in the shell
- **WHEN** the developer's shell holds `GITHUB_TOKEN` and the credential store has no token for the repo
- **THEN** the factory acts as if there were none

### Requirement: The token is handed over per call
The factory SHALL read the token when a call needs it, and give it only to the program that makes that call. It SHALL NOT be in the arguments of a program, in git's configuration, in the state store, in a message or log, in Archon's environment or in a sandbox. It SHALL NOT be in a file, other than the private file of the credential store on Linux.

#### Scenario: Looking for it during a push
- **WHEN** another program lists the running programs with their arguments during a push
- **THEN** the token is not there

#### Scenario: A failed call
- **WHEN** GitHub refuses a call, and its answer repeats the token
- **THEN** the error of the factory does not show it

#### Scenario: A workflow's own step
- **WHEN** a workflow's shell step prints its environment
- **THEN** the token is not there

#### Scenario: A secret for tests
- **WHEN** a caller names a secret for a sandbox
- **THEN** no name leads to a GitHub token

#### Scenario: Escape: a secret's name that leads to the token's file
- **WHEN** the token is in a private file, and a caller names a secret `../wozka-github/github.com%2Facme%2Fwebshop`
- **THEN** the name is refused, and nothing is read
- **AND** control: a secret stored for sandboxes in a private file is found by its name
