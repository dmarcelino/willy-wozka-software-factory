# sandbox-toolchain Specification

## Purpose

Defines which tools a ticket's sandbox has, how a repo's stack decides that without any setup, and how a repo can ask for more with the developer's approval.

## Requirements

### Requirement: Presets follow from the repo's files
The factory SHALL recognise Node, Java, Python and Bun from the files on the base branch, and SHALL give the sandbox the tools and the official registries of every stack it recognises. A repo SHALL NOT need a file for the factory.

#### Scenario: A Node repo
- **WHEN** the base branch holds a `package.json`
- **THEN** the sandbox has Node and npm, and can read from the npm registry

#### Scenario: Two stacks
- **WHEN** the base branch holds a `pom.xml`, and a `package.json` in a subfolder
- **THEN** the sandbox has the tools and registries of both

#### Scenario: No known stack
- **WHEN** no stack is recognised
- **THEN** the sandbox has only what its image has, and reaches no registry

#### Scenario: The ticket's branch adds a stack
- **WHEN** a ticket adds the first `package.json` of a repo
- **THEN** its sandbox gets no tools or sites for it, because only the base branch counts

### Requirement: Versions come from the repo
A tool SHALL be installed in the version the base branch asks for in `.wozka/sandbox.yaml`, or else in the usual file for that tool. Without either, it SHALL be the version the factory's release names.

#### Scenario: A version file
- **WHEN** the base branch holds an `.nvmrc` with `20`
- **THEN** `node --version` in the sandbox shows a version 20

#### Scenario: No version anywhere
- **WHEN** nothing in the repo names a version of Node
- **THEN** the sandbox has the version named in the factory's release

#### Scenario: Not a version
- **WHEN** the version file holds text that is not a version
- **THEN** no sandbox is made, the error names the file, and nothing of the text is run

#### Scenario: A version that does not exist
- **WHEN** the version cannot be installed
- **THEN** no agent runs, and the error names the tool, the version and where it came from

### Requirement: Sites for installing are closed again
The sites from which tools are installed SHALL be open for reading only, only while the factory installs them, and SHALL be closed before anything else runs in the sandbox.

#### Scenario: After the installation
- **WHEN** the first agent step starts
- **THEN** a program in the sandbox cannot connect to the site Node was downloaded from

### Requirement: Changed needs give a new sandbox
When the tools or versions a ticket needs have changed since its sandbox was made, the factory SHALL make a new one at the next start. When only sites have changed, it SHALL keep the sandbox and change its list.

#### Scenario: Another version on the base branch
- **WHEN** the base branch now asks for another version of Java, and the ticket is opened again
- **THEN** the ticket gets a new sandbox with that version, and its worktree is unchanged

### Requirement: A repo can ask for more
A repo SHALL be able to name more sites and tools in `.wozka/sandbox.yaml`. The factory SHALL read it from the base branch only. A site SHALL be open for reading only, unless the file asks for full access.

#### Scenario: A private registry
- **WHEN** the approved file names `npm.acme.example`
- **THEN** a program in the sandbox can read from it and cannot send anything else to it

#### Scenario: An agent changes the file
- **WHEN** an agent writes another site into the file in its worktree
- **THEN** its sandbox does not reach that site

#### Scenario: Something the factory does not know
- **WHEN** the file holds an unknown setting, a pattern in place of a site, or an address of the host
- **THEN** no sandbox is made, and the error names the line or the setting

### Requirement: Only what the developer approved
The factory SHALL NOT make or start a sandbox for a repo with a `.wozka/sandbox.yaml`, unless the developer approved exactly that content for that repo.

#### Scenario: Not approved
- **WHEN** the base branch holds the file and it was not approved
- **THEN** no sandbox starts, and the error shows the sites and tools it asks for and the command that approves them

#### Scenario: Changed since the approval
- **WHEN** the file on the base branch has changed since it was approved
- **THEN** the next start is refused until the new content is approved

#### Scenario: Approved for another repo
- **WHEN** the same content was approved for another repo only
- **THEN** no sandbox starts