# Spec Delta

## MODIFIED Requirements

### Requirement: No network
A program in a sandbox made by the factory SHALL NOT be able to connect to any site or address, except for the sites on the list the factory gave that sandbox. A sandbox without a list SHALL have a block for everything, and the factory SHALL confirm after making a sandbox that its block is in force.

#### Scenario: A site on the internet
- **WHEN** a program in the sandbox tries to connect to a site on the internet that is not on its list, by name or by address
- **THEN** the attempt is blocked

#### Scenario: The machine allows a site
- **WHEN** the developer's own sbx rules allow a site for all sandboxes
- **THEN** a program in the factory's sandbox cannot connect to it, unless it is on the sandbox's list
- **AND** the developer's rule is unchanged and still works for their own sandboxes

#### Scenario: The sandbox's own kit allows a site
- **WHEN** the kit the sandbox is made from brings a rule that allows a site
- **THEN** a program in the sandbox cannot connect to it, unless it is on the sandbox's list

#### Scenario: The block is not in force
- **WHEN** sbx makes the sandbox but does not list the factory's block for it as active
- **THEN** the factory does not use the sandbox and removes it
