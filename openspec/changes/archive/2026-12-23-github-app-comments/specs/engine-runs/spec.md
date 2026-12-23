# Spec Delta

## MODIFIED Requirements

### Requirement: Checks before the admission
Before it admits an event, the factory SHALL check that no installation or update is in progress, that the repo's token works, and for a superproject the token of each submodule that is not only for reading, that the app configured for the owner of each of those repos can be used there, that the ticket's submodules are still listed and may be used together, that a place under the parallel limit is free, that the ticket has no active run, and that the workflow is allowed. When one fails, nothing SHALL be admitted or counted, the event SHALL stay new, and the caller SHALL be told which check failed.

#### Scenario: During an update
- **WHEN** a start is asked while `wozka update` holds the factory's lock or Archon's hold of the update is set
- **THEN** no run starts, nothing is counted, and the event is still new

#### Scenario: No token
- **WHEN** the keychain holds no token for the ticket's repo
- **THEN** no run starts, the message says how to add the token, and the event is still new

#### Scenario: A run of the ticket is active
- **WHEN** a start is asked for a ticket that has an active run
- **THEN** no second run starts, and the event is still new

#### Scenario: A submodule's token was refused
- **WHEN** the keychain holds a token for `github.com/acme/platform-api` that GitHub does not take any more
- **THEN** no run starts, and the message names that repo and how to replace the token

#### Scenario: A submodule without a token
- **WHEN** the keychain holds none for a listed public submodule
- **THEN** the run starts, and that submodule is only for reading

#### Scenario: A private submodule without a token
- **WHEN** the keychain holds none for a listed submodule that is not public
- **THEN** no run starts, and the message says how to add the token

#### Scenario: The app is not installed
- **WHEN** an app is configured for `acme` and is not installed on the ticket's repo
- **THEN** no run starts, the message says to install it there, and the event is still new
