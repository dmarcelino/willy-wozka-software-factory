# Spec Delta

## MODIFIED Requirements

### Requirement: The factory names the workflows of every run
Every run SHALL use only the workflows and commands of one folder that the factory writes for that run, in its own folder, out of reach of every sandbox. No workflow, command or script from the ticket's worktree, from the repo's files as they are on disk, or bundled with Archon SHALL be used. A repo's workflows SHALL reach a run only as the developer approved them, as "Approved repo workflows" says.

#### Scenario: A workflow of the same name in the worktree
- **WHEN** the worktree holds `.archon/workflows/build.yaml` named `build`, the factory has a workflow `build`, and a run of `build` is started
- **THEN** the factory's workflow runs
- **AND** in a control run that Archon starts without the factory's folder, the worktree's workflow runs

#### Scenario: A pack of workflows in the root
- **WHEN** the worktree holds an `archon-plugin.json` with a workflow, and a run of the factory's workflow is started
- **THEN** nothing of that pack runs

#### Scenario: A workflow bundled with Archon
- **WHEN** a workflow of the factory starts a child workflow that only Archon bundles, such as `archon-assist`
- **THEN** no run starts, and the message names the child workflow
- **AND** in a control run that Archon starts with the same folder but without the factory's settings in it, the bundled workflow is found

#### Scenario: An unknown workflow
- **WHEN** a start names a workflow that is not in the folder for the run
- **THEN** no run starts, the message names the workflow, and the event is still new

## ADDED Requirements

### Requirement: Approved repo workflows
When the developer approved the `.archon/` content of a repo's base branch, the folder for a run of that repo SHALL also hold the workflows and commands of that approved content, from the factory's kept copy of it. A repo file SHALL replace a built-in one and the developer's own of the same name, as a whole. Content changed since the approval SHALL NOT be used.

#### Scenario: An approved repo workflow
- **WHEN** the developer approved a repo whose base branch holds `.archon/workflows/bugfix.yaml` named `bugfix`, and a run of `bugfix` starts
- **THEN** the repo's `bugfix` runs, in place of the factory's and the developer's own

#### Scenario: Escape: an unapproved repo workflow
- **WHEN** the base branch holds `.archon/workflows/bugfix.yaml` that the developer has not approved
- **THEN** no run of the repo starts, and the refusal names `wozka approve` for the repo

#### Scenario: Control: the same file approved
- **WHEN** the developer approves that content and the run starts again
- **THEN** the repo's `bugfix` runs

#### Scenario: A workflow only in the worktree
- **WHEN** an agent added `.archon/workflows/extra.yaml` in the ticket's worktree
- **THEN** `extra` is not in the folder for the next run

#### Scenario: Checked like the others
- **WHEN** an approved repo workflow has a host step beside an agent step
- **THEN** no run of it starts, and the message names the steps and the rule
