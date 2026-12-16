# Spec Delta

## ADDED Requirements

### Requirement: Archon listens on this machine only
Every Archon process the factory starts SHALL be told to accept connections from this machine only.

#### Scenario: Archon's server is started
- **WHEN** Archon's server is started with the environment the factory gives it
- **THEN** it accepts connections on the loopback address
- **AND** it does not accept them on the machine's other addresses

#### Scenario: The shell asks for another address
- **WHEN** the user's shell sets `HOST` to an address that is open to the network
- **THEN** the Archon started by the factory does not see that value

### Requirement: Archon's own settings file cannot override the factory
The factory SHALL NOT start Archon while a settings file in Archon's data folder sets a variable that the factory sets itself.

#### Scenario: The file opens the API
- **WHEN** the `.env` file in the factory's Archon data sets `HOST`
- **THEN** the factory does not start Archon, and names the file and the variable without showing its value

#### Scenario: The file is there when an update starts
- **WHEN** an update is asked for while that file sets a variable of the factory
- **THEN** the update stops before it changes or downloads anything, and names the file and the variable

#### Scenario: The file sets something else
- **WHEN** that file sets only variables the factory does not set
- **THEN** Archon starts
