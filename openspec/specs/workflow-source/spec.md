# workflow-source Specification

## Purpose

Defines which workflows a run of a ticket may use, where the factory takes them from, and the rules of shape each one is checked against before a run, so that no file in a worktree chooses what runs and no workflow lets a step read what an agent wrote before it was checked.

## Requirements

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

### Requirement: Built-in and the developer's own
The folder for a run SHALL hold the workflows and commands of the active release and the developer's own, of the folders `workflows` and `commands` in the factory's folder. A file of the developer SHALL replace a built-in one of the same name as a whole.

#### Scenario: The developer replaces a built-in workflow
- **WHEN** the release has a workflow `bugfix`, the developer's folder has one named `bugfix` too, and a run of `bugfix` is started
- **THEN** the developer's workflow runs

#### Scenario: No folder of the developer
- **WHEN** there is no `workflows` folder in the factory's folder
- **THEN** runs use the release's workflows, and nothing is reported as missing

### Requirement: Fixed for the run
The workflows a run uses SHALL be those that were in place when it started. A change to the developer's folder or to the release during a run SHALL NOT change that run.

#### Scenario: Changed during a run
- **WHEN** a run of `build` is active and the developer changes `build.yaml` in their folder
- **THEN** the steps of that run that come after the change are those of the workflow as it was at the start

### Requirement: No step beside an agent step
Before every run, the factory SHALL refuse a workflow in which a host step or a child workflow can run at the same time as an agent step, because neither follows from the other. The rule SHALL hold for the workflow and for every child workflow it can start.

#### Scenario: A child workflow beside an agent step
- **WHEN** a workflow has an agent step and a child workflow, and neither depends on the other
- **THEN** no run starts, and the message names the workflow, both steps and the rule
- **AND** in a control run that Archon starts without the check, the child workflow reads a file in `.archon/` that the agent step wrote

#### Scenario: A host step beside an agent step
- **WHEN** a child workflow of the workflow has a host step that does not follow from its agent step
- **THEN** no run starts, and the message names the child workflow and both steps

#### Scenario: One after the other
- **WHEN** a child workflow depends on the agent step
- **THEN** the workflow is allowed

### Requirement: Nothing that runs after a failed step
Before every run, the factory SHALL refuse a workflow in which a child workflow runs whatever came before it, such as with `trigger_rule: all_done`.

#### Scenario: A child workflow with `all_done`
- **WHEN** a child workflow that follows an agent step has `trigger_rule: all_done`
- **THEN** no run starts, and the message names the step and the rule
- **AND** in a control run that Archon starts without the check, the child workflow runs after the agent step failed its check

### Requirement: No MCP file from the run's folder
Before every run, the factory SHALL refuse a workflow that names a file of MCP servers, because Archon reads that file from the folder the run works in.

#### Scenario: An `mcp:` file
- **WHEN** a step of a workflow names a file with `mcp:`
- **THEN** no run starts, and the message names the step

### Requirement: Only what is on the list
Before every run, the factory SHALL refuse a workflow that uses anything of Archon's format that is not on its list: steps that are not `prompt`, `command`, `bash`, `workflow` or `cancel`; a child workflow with `isolation` or `fan_out`; and keys of a step or of the workflow that the list does not hold. The refusal SHALL start nothing and count nothing.

#### Scenario: Archon's own wait
- **WHEN** a workflow has a step with `approval` or `wait`
- **THEN** no run starts, and the message names the step and the key

#### Scenario: Steps hidden in a step
- **WHEN** a workflow has a step with `loop_group` or `include`
- **THEN** no run starts, and the message names the step and the key

#### Scenario: A child workflow in a worktree of Archon's
- **WHEN** a child workflow step has `isolation: worktree`
- **THEN** no run starts, and the message names the step and `isolation`

#### Scenario: Hooks of a step
- **WHEN** a step has `hooks`
- **THEN** no run starts, and the message names the step and `hooks`

#### Scenario: A key of the whole workflow
- **WHEN** a workflow has `worktree` or `sandbox` beside its steps
- **THEN** no run starts, and the message names the workflow and the key

#### Scenario: Keys that are on the list
- **WHEN** a workflow has an agent step with `depends_on`, `model`, `context` and `retry`, and a host step with `timeout`
- **THEN** the workflow is allowed

### Requirement: Fail closed on what is not known
Before every run, the factory SHALL refuse a workflow with a key it does not know, a step that is of no kind or of several, a child workflow or command that is not in the folder for the run, or a file it cannot read as a workflow. The refusal SHALL start nothing and count nothing.

#### Scenario: A new kind of step
- **WHEN** a workflow has a step with a key that a later Archon added
- **THEN** no run starts, and the message names the step and says that the factory cannot check it

#### Scenario: A missing child
- **WHEN** a workflow starts a child workflow that is not in the folder for the run
- **THEN** no run starts, and the message names the child workflow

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

### Requirement: Only the two agents
Before every run, the factory SHALL refuse a workflow in which a step, or the workflow for its steps, names a `provider` other than `claude` and `codex`. The refusal SHALL start nothing and count nothing.

#### Scenario: Another provider
- **WHEN** a workflow has a step with `provider: pi`
- **THEN** no run starts, and the message names the step and the two agents

#### Scenario: For the whole workflow
- **WHEN** a workflow has `provider: codex` at the top, and one of its steps has `provider: claude`
- **THEN** that step runs Claude Code, and its other agent steps run Codex

### Requirement: No option that Codex ignores
Before every run, the factory SHALL refuse a step for Codex with `allowed_tools`, `denied_tools`, `fallbackModel` or `maxBudgetUsd`, because the engine does not apply them to Codex. The message SHALL name the step and the key.

#### Scenario: Escape: a reviewer meant only to read
- **WHEN** a step for Codex has `denied_tools: [Write, Edit]`
- **THEN** no run starts, and the message says that Codex would not follow `denied_tools`
- **AND** control: the same step without that key runs, and can write

#### Scenario: The same key for Claude Code
- **WHEN** a step of Claude Code in the same workflow has `denied_tools`
- **THEN** the workflow is allowed
