# Spec Delta

## MODIFIED Requirements

### Requirement: Archon package carries a matching provider
The Archon package SHALL contain Archon's providers for Claude and for Codex, both built from the same commit as Archon and installed in the form Archon expects, so that no provider is downloaded on the user's machine.

#### Scenario: Provider is ready after installation
- **WHEN** the packaged Archon is asked which providers are installed
- **THEN** it lists the providers for Claude and for Codex with the same version as Archon itself

#### Scenario: Provider does not match
- **WHEN** a release build produces a provider that the packaged Archon does not accept
- **THEN** the release build fails
