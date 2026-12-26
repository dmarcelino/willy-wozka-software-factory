# factory-installation Specification

## Purpose

Covers getting the factory onto a developer's machine: the installer, the factory's own folder, and what the installation leaves alone.

## Requirements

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

### Requirement: Verify before running
Every downloaded file SHALL be checked against its expected SHA-256 before it is run or installed.

#### Scenario: Damaged download
- **WHEN** a downloaded file does not match its expected SHA-256
- **THEN** the installation stops with an error that names the file
- **AND** the file is never run
- **AND** nothing is installed

#### Scenario: Missing checksum
- **WHEN** the release has no checksum for a file
- **THEN** the installation stops with an error, and there is no option to skip the check

### Requirement: Everything lives in the factory's folder
The factory SHALL keep its programs, its Archon and all their data in one folder, `~/.wozka` by default, or the folder named by `WOZKA_HOME`. Only the user's own account can read the folder.

#### Scenario: Default folder
- **WHEN** the factory is installed without `WOZKA_HOME`
- **THEN** every file the installation writes is under `~/.wozka`

#### Scenario: Another folder
- **WHEN** `WOZKA_HOME` names another absolute path
- **THEN** every file the installation writes is under that path

### Requirement: Other tools are left alone
The installation SHALL NOT change the user's shell files, and SHALL NOT read or change an Archon installation that does not belong to the factory.

#### Scenario: The command is not on the PATH
- **WHEN** the installation ends and the factory's `bin` folder is not on the user's `PATH`
- **THEN** it prints the line to add and changes no shell file

#### Scenario: Developer already uses Archon
- **WHEN** the machine has another `archon` on the `PATH` and data in `~/.archon`
- **THEN** both are unchanged after installing, updating and running the factory
- **AND** the factory uses its own Archon

### Requirement: Installation is tested before it is reported as done
The installation SHALL run the smoke test before it makes the version active.

#### Scenario: Smoke test fails on a first installation
- **WHEN** a check of the smoke test fails
- **THEN** the installation reports the failed check and its output, exits with an error, and leaves no active version

### Requirement: Installing again changes nothing
When a working factory is already installed, the installation SHALL leave it as it is and point to the update command.

#### Scenario: Already installed
- **WHEN** the installer runs on a machine with a working factory
- **THEN** it shows the installed version, names `wozka update`, and changes nothing

#### Scenario: Earlier installation was interrupted
- **WHEN** an earlier installation stopped before a version became active
- **THEN** running the installer again completes the installation
