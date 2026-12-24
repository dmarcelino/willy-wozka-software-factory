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

### Requirement: The OpenSpec CLI in every work sandbox
Every ticket's work sandbox SHALL have the OpenSpec CLI in the version the factory's release names, with Node when the repo's stack brings none, installed like the other tools, with its telemetry switched off. The light sandbox of triage SHALL NOT get it. A repo SHALL NOT need a file for it.

#### Scenario: A Java repo
- **WHEN** a work sandbox is made for a repo whose base branch holds only a `pom.xml`
- **THEN** `openspec --version` in the sandbox shows the version of the factory's release, and Java is there as before

#### Scenario: A Node repo with its own version
- **WHEN** the base branch asks for Node 20
- **THEN** the sandbox has Node 20, and the OpenSpec CLI runs with it

#### Scenario: Triage
- **WHEN** a triage sandbox is made
- **THEN** it has no OpenSpec CLI, and no site was opened for one

### Requirement: The OpenSpec CLI reaches no site
The sites from which the OpenSpec CLI is installed SHALL be closed with the other sites for installing, before an agent runs, and the CLI SHALL work in the sandbox without any site open.

#### Scenario: Escape: the registry after the installation
- **WHEN** the first agent step of a story starts
- **THEN** a program in the sandbox cannot connect to the npm registry, unless the repo's stack opened it for reading
- **AND** control: during the installation, the registry answers

#### Scenario: Offline
- **WHEN** the agent runs `openspec init`, `openspec validate --strict` and `openspec archive` with no site open
- **THEN** each one works

### Requirement: A new release of the CLI gives a new sandbox
When the factory's release names another version of the OpenSpec CLI than a ticket's sandbox has, the factory SHALL make a new sandbox at the next start, as for any changed tool.

#### Scenario: An update
- **WHEN** the factory is updated to a release with another OpenSpec CLI, and a ticket in `spec-approval` gets a comment
- **THEN** its `spec-fix` run gets a new sandbox with that version, and its worktree is unchanged

### Requirement: Codex only where a workflow uses it
A ticket's work sandbox SHALL have Codex when the workflow of a run, or a child workflow of it, has a step for Codex. A sandbox that has it SHALL keep it for the later runs of the ticket. Every other sandbox, and that of a triage, SHALL NOT get it.

#### Scenario: The first run with Codex
- **WHEN** ticket 12 has a sandbox without Codex, and a run starts whose workflow has a step for it
- **THEN** the ticket gets a new sandbox with Codex before Archon starts, and its worktree is unchanged

#### Scenario: A later run without Codex
- **WHEN** the next run of the ticket has no step for Codex
- **THEN** the sandbox is kept

#### Scenario: Nobody uses it
- **WHEN** no workflow has a step for Codex
- **THEN** no sandbox gets Codex, and sandboxes made before the update that brought Codex are kept

### Requirement: Codex in the version of the release
The Codex in a sandbox SHALL be the version that the factory's release names, downloaded from the npm registry for reading and compared with a checksum in the release, before any agent runs. A download that differs SHALL NOT be used. When the release names another version, the next run with a step for Codex SHALL get a new sandbox.

#### Scenario: Installed
- **WHEN** a sandbox with Codex is made
- **THEN** Codex in it reports the version of the release, and the registry is closed again unless the repo's stack opened it

#### Scenario: Another file
- **WHEN** the download does not have the checksum of the release
- **THEN** no agent runs, the sandbox is removed, and the message names Codex and both checksums

#### Scenario: An update
- **WHEN** the factory is updated to a release with another version of Codex
- **THEN** a ticket's next run with a step for Codex gets a new sandbox with that version
