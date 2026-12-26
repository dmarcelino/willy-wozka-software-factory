# Spec Delta

## MODIFIED Requirements

### Requirement: Install with one command
The installer SHALL download the latest published factory release for the platform it runs on, verify it, and set up the factory without `sudo` and without asking questions. It SHALL support macOS on Apple silicon, and Linux on x64 and arm64. On a Linux other than Ubuntu 24.04 or later it SHALL warn that the factory was not tested there, and carry on.

#### Scenario: First installation
- **WHEN** a user on a supported machine runs the installer
- **THEN** the factory and its Archon are installed
- **AND** `wozka version` works from the factory's `bin` folder

#### Scenario: Unsupported platform
- **WHEN** the installer runs on anything other than these, such as macOS on an Intel processor
- **THEN** it stops before downloading the factory, names the platform it found and those it supports, and exits with an error

#### Scenario: Another distribution
- **WHEN** the installer runs on Linux with another distribution, or an Ubuntu before 24.04
- **THEN** it warns with the name of that system and what the factory was tested on, and installs
- **AND** when the smoke test fails there, no version is active
