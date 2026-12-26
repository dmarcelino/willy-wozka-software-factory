# Spec Delta

## ADDED Requirements

### Requirement: The user's session is found from a run
On Linux the factory SHALL give Archon, by name and only when the user's session sets them, the variables that say where the session's bus is and where the user's programs keep their settings and state. A step of a run SHALL find the same keyring and the same sbx, with its sign-in, as `wozka watch` does. A value that is not an absolute path, or for the bus not an address, SHALL NOT be passed on.

#### Scenario: Settings in another folder
- **WHEN** the user's session sets `XDG_CONFIG_HOME` and `XDG_STATE_HOME`, and sbx was signed in there
- **THEN** an agent step of a run uses that sbx and its sign-in

#### Scenario: A token in the keyring
- **WHEN** a token is in the open keyring and a run reaches the step that pushes
- **THEN** that step reads the token

#### Scenario: Escape: other variables of the session
- **WHEN** the user's session holds a GitHub token and `ARCHON_HOME` next to these variables
- **THEN** Archon receives neither
- **AND** control: the variable for the session's bus is there

#### Scenario: macOS
- **WHEN** the factory runs on macOS and the shell sets `XDG_CONFIG_HOME`
- **THEN** Archon does not receive it
