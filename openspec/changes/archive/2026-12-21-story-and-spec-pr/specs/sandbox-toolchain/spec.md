# Spec Delta

## ADDED Requirements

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
