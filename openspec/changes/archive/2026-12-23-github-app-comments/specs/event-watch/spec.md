# Spec Delta

## ADDED Requirements

### Requirement: The apps are checked at the start
At its start `wozka watch` SHALL check, for each repo it watches whose owner has an app configured, whether the app can be used there. When not, it SHALL say why and what to do, once per app and reason, and SHALL still read the repo. It SHALL name the app that posts in each such repo.

#### Scenario: Ready
- **WHEN** the app of `acme` is installed on both repos of `acme` with the rights it needs
- **THEN** `wozka watch` says which app posts there, and starts

#### Scenario: No key
- **WHEN** an app is configured and the keychain has no key for it
- **THEN** `wozka watch` says so with the command that stores one, reads the repo, and no run starts there until it is solved
