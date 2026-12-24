# factory-release Specification

## Purpose

Defines what a factory release contains, how its parts are pinned and verified, and who decides that it is published.

## Requirements

### Requirement: Release contents
A factory release SHALL contain, for each supported platform, the factory as a standalone program and an Archon package, together with the installer script, a file naming the version, and a checksum file covering every other file. The supported platform is macOS on Apple silicon.

#### Scenario: A complete release
- **WHEN** a release is built from a version tag
- **THEN** it holds the factory program and the Archon package for macOS on Apple silicon, the installer script, the version file and the checksum file
- **AND** the checksum file has a SHA-256 entry for each of the other files

#### Scenario: A user without Bun or Archon
- **WHEN** the released factory program is run on a machine that has neither Bun nor Archon installed
- **THEN** it starts and reports its version

### Requirement: One pinned Archon per release
Each factory release SHALL name exactly one Archon version, by the full commit it was built from, and SHALL carry the expected SHA-256 of its Archon package inside the factory program.

#### Scenario: Reading the pin
- **WHEN** the user asks the factory for its version
- **THEN** it shows the factory version, the Archon version and the Archon commit

#### Scenario: Archon package differs from the pin
- **WHEN** the Archon package's SHA-256 differs from the one inside the factory program
- **THEN** the factory refuses to use the package and names the expected and the actual value

### Requirement: Archon package carries a matching provider
The Archon package SHALL contain Archon's providers for Claude and for Codex, both built from the same commit as Archon and installed in the form Archon expects, so that no provider is downloaded on the user's machine.

#### Scenario: Provider is ready after installation
- **WHEN** the packaged Archon is asked which providers are installed
- **THEN** it lists the providers for Claude and for Codex with the same version as Archon itself

#### Scenario: Provider does not match
- **WHEN** a release build produces a provider that the packaged Archon does not accept
- **THEN** the release build fails

### Requirement: Programs ignore environment files in the working folder
The factory program and the packaged Archon SHALL NOT load settings from a `.env` or `bunfig.toml` file in the folder they are started in.

#### Scenario: Planted .env
- **WHEN** either program is started in a folder whose `.env` sets a variable
- **THEN** that value has no effect on the program or on the processes it starts

#### Scenario: Planted bunfig.toml
- **WHEN** either program is started in a folder whose `bunfig.toml` names a script to preload
- **THEN** the script does not run

### Requirement: A person publishes the release
The release workflow SHALL create the release as a draft, and SHALL NOT publish it.

#### Scenario: Tag pushed
- **WHEN** a version tag is pushed and the build succeeds
- **THEN** a draft release with all files exists
- **AND** the installer and the update command do not offer it until a person publishes it

#### Scenario: Build or check fails
- **WHEN** any build step, test or release check fails
- **THEN** no release is created

### Requirement: Licences ship with the release
Each release SHALL include the factory's licence and the licence text of the Archon version it redistributes.

#### Scenario: Looking for licence texts
- **WHEN** a user looks in the installed release's folder
- **THEN** both licence texts are there

### Requirement: Tested on a real sandbox before publishing
The person who publishes a release SHALL first run the sandbox suite on the files of the draft, and SHALL NOT publish it unless the suite passes. The release instructions SHALL contain this step.

#### Scenario: The suite passes
- **WHEN** the sandbox suite passes on the draft's files
- **THEN** the release may be published

#### Scenario: A check did not run
- **WHEN** the installation from the draft's files names a check that did not run
- **THEN** the sandbox suite fails
