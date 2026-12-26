# Spec Delta

## MODIFIED Requirements

### Requirement: Release contents
A factory release SHALL contain, for each supported platform, the factory as a standalone program and an Archon package, together with the installer script, a file naming the version, and a checksum file covering every other file. The supported platforms are macOS on Apple silicon, Linux on x64 and Linux on arm64. The files for a platform SHALL be built and tested on that platform.

#### Scenario: A complete release
- **WHEN** a release is built from a version tag
- **THEN** it holds the factory program and the Archon package for each of the three platforms, the installer script, the version file and the checksum file
- **AND** the checksum file has a SHA-256 entry for each of the other files

#### Scenario: A user without Bun or Archon
- **WHEN** the released factory program is run on a machine that has neither Bun nor Archon installed
- **THEN** it starts and reports its version

#### Scenario: One platform fails
- **WHEN** the build or a test fails on one of the platforms
- **THEN** no release is created, also not for the others

#### Scenario: The package of another platform
- **WHEN** the factory on Linux on arm64 updates
- **THEN** it asks for the files for that platform only, and refuses an Archon package that is not the one its program names

### Requirement: Tested on a real sandbox before publishing
The release workflow SHALL install the Linux files of a version tag on a machine with a real sandbox, for x64 always and for arm64 where CI has a machine that can start one, and SHALL create no draft when a check fails or did not run. When the arm64 files were not tested in this way, the release instructions and the README SHALL say so. That job SHALL wait for the maintainer's approval. The person who publishes a release SHALL first run the sandbox suite on the files of the draft on macOS, and SHALL NOT publish it unless the suite passes. The release instructions SHALL contain both.

#### Scenario: The suite passes
- **WHEN** the workflow installed the Linux files on a real sandbox and the sandbox suite passes on the draft's files on macOS
- **THEN** the release may be published

#### Scenario: A check did not run
- **WHEN** the installation from the draft's files names a check that did not run
- **THEN** the sandbox suite fails

#### Scenario: No sandbox on arm64 in CI
- **WHEN** CI has no arm64 machine that can start a sandbox
- **THEN** the arm64 files are built and pass the unit and end-to-end tests on arm64, and the README names the tests that did not run there

#### Scenario: The Linux files fail
- **WHEN** a check of the installation on the workflow's sandbox fails
- **THEN** there is no draft
