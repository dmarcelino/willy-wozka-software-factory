# sandbox-defaults Specification

## Purpose

Defines what a sandbox made by the factory can and cannot reach before anything is configured, so that a worker holds and reaches no more than it was given, whatever the developer allows for their own sandboxes.

## Requirements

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

### Requirement: Open name lookups are shown
The factory SHALL warn when the machine's sbx rules allow names with a wildcard, because a program in a factory sandbox can then look up any name that matches, although it cannot connect to it. Except when the rules allow every site, the factory SHALL NOT refuse because of them.

#### Scenario: The machine allows a group of names
- **WHEN** the developer's own rules allow `*.example.com` for all sandboxes
- **THEN** the factory warns that lookups of such names can carry data out, and names the rule
- **AND** a sandbox for a ticket may still be made

#### Scenario: The machine allows exact names or addresses only
- **WHEN** the developer's own rules allow only exact names and addresses
- **THEN** there is no such warning

### Requirement: The host is out of reach
A program in a sandbox made by the factory SHALL NOT reach a service that runs on the developer's machine, also when the machine's sbx rules allow it.

#### Scenario: A service on localhost
- **WHEN** a service listens on the host's loopback address and a program in the sandbox tries the names and addresses that lead to the host
- **THEN** the service receives no request

### Requirement: No connectors
A sandbox made by the factory SHALL have no access to the claude.ai connectors of the developer's account, and SHALL start with no MCP servers and no means for a program inside to add one through sbx.

#### Scenario: Reaching the connectors
- **WHEN** a program in the sandbox tries to reach the address through which Claude's connectors work
- **THEN** the attempt is blocked, also when the machine's rules allow that address

#### Scenario: The developer registered MCP servers with sbx
- **WHEN** MCP servers are registered in the developer's sbx
- **THEN** none of them is available in the sandbox

### Requirement: No SSH agent
A program in a sandbox made by the factory SHALL NOT be able to use the developer's SSH agent.

#### Scenario: An agent with a key is running
- **WHEN** the developer starts the factory from a shell with an SSH agent that holds a key
- **THEN** a program in the sandbox cannot list that key or sign with it

### Requirement: sbx telemetry off
Every call the factory makes to sbx SHALL opt out of sbx's telemetry.

#### Scenario: The developer has not opted out
- **WHEN** the developer's sbx has telemetry on and the factory calls sbx
- **THEN** that call opts out
- **AND** the developer's own setting is unchanged

### Requirement: Machine-wide sbx settings stay as they are
The factory SHALL NOT change sbx's settings, its rules for all sandboxes, its stored secrets or its sign-in.

#### Scenario: A default needs a machine-wide setting
- **WHEN** a default can only be had by changing something for the whole machine
- **THEN** the factory names the setting and shows the command that changes it
- **AND** it says that the command also affects the developer's own sandboxes

### Requirement: No ticket sandbox without the defaults
When the factory cannot establish that every default holds, it SHALL NOT let a sandbox for a ticket be made, and SHALL name each default that does not hold and why.

#### Scenario: All traffic is allowed on the machine
- **WHEN** the machine's sbx rules allow every site
- **THEN** the factory refuses and names that rule

#### Scenario: An organization allows all traffic
- **WHEN** a rule that allows every site is not one of the developer's own
- **THEN** the factory refuses, says that whoever manages the organization's policy has to change it, and shows no command

#### Scenario: The service sends telemetry
- **WHEN** the telemetry of sbx's service is on
- **THEN** the factory refuses and shows the command that switches it off

#### Scenario: sbx hands out a fixed SSH agent
- **WHEN** SSH agent forwarding is on and sbx's settings name a fixed agent for all sandboxes
- **THEN** the factory refuses and names the setting

#### Scenario: The answer is not understood
- **WHEN** sbx describes its rules or settings in a form the factory does not know
- **THEN** the factory refuses, as when a default does not hold
