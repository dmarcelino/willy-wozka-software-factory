# agent-step Specification

## Purpose

Defines how an agent step of a workflow runs Claude Code inside the sandbox of its ticket, while Archon itself stays on the host.

## Requirements

### Requirement: Agent steps run in the sandbox of their ticket
When Archon starts Claude Code in a ticket's worktree, Claude Code SHALL run in that ticket's sandbox, in the same folder, and Archon SHALL get its output as it comes. Claude Code SHALL NOT run on the host.

#### Scenario: A step in a worktree
- **WHEN** a workflow with one agent step runs in place in a ticket's worktree
- **THEN** the files the agent writes are in that worktree, and the run completes

#### Scenario: A host step after an agent step
- **WHEN** a host step follows an agent step in the same run
- **THEN** it sees the files the agent wrote

#### Scenario: Continuing a conversation
- **WHEN** a later step continues the conversation of an earlier one
- **THEN** the agent still knows what was said

### Requirement: Nothing runs in an unknown folder
When Claude Code is started in a folder that is not the worktree of an open ticket or the copy for a triage, the step SHALL fail. It SHALL NOT fall back to running on the host.

#### Scenario: Another folder
- **WHEN** Archon starts Claude Code in the developer's own checkout
- **THEN** the step fails and names the folder

#### Scenario: sbx is not ready
- **WHEN** a step starts while sbx's service is not running
- **THEN** the step fails and says what is missing

### Requirement: Little is passed in
Of the environment in which Archon starts Claude Code, only variables that the factory names SHALL reach the sandbox.

#### Scenario: A token in Archon's environment
- **WHEN** Archon's environment holds a variable the factory does not name
- **THEN** a program in the sandbox does not see it

### Requirement: No answer from a sandbox runs on the host
The factory SHALL NOT let anything that comes from a sandbox make Archon run a command on the host. It SHALL NOT pass on Archon's question for the settings of Claude Code, because Archon runs the `apiKeyHelper` it finds in the answer.

#### Scenario: A setting in the worktree
- **WHEN** an agent writes a `.claude/settings.json` with an `apiKeyHelper` into its worktree, and the next step starts
- **THEN** that command does not run on the host

#### Scenario: The program in the sandbox was replaced
- **WHEN** the program that answers in the place of Claude Code in the sandbox claims to use an `apiKeyHelper`, and sends settings with a command
- **THEN** that command does not run on the host

### Requirement: Connectors are off in Claude Code too
Claude Code in a sandbox SHALL be told not to load the claude.ai connectors. This comes on top of the block and SHALL NOT replace it.

#### Scenario: The account has connectors
- **WHEN** an agent step starts with an account that has connectors
- **THEN** Claude Code reports no MCP servers from that account

### Requirement: Works where the bypass mode is forbidden
Agent steps SHALL work without Claude Code's mode that skips all permission checks, because an organization can forbid it. The factory SHALL NOT use that mode, also when Archon asks for it.

#### Scenario: The organization forbids it
- **WHEN** an agent step that has to run a command starts with an account for which that mode is forbidden
- **THEN** the agent can run the command

### Requirement: Cancelling ends the agent
When a step is cancelled or runs out of time, everything the agent started SHALL have ended before the step is reported as ended.

#### Scenario: A run is cancelled
- **WHEN** Archon cancels a run during an agent step
- **THEN** the sandbox is stopped, and the `.git` file is checked

### Requirement: Tokens are recorded
The factory SHALL record the tokens each agent step reports, per ticket, run and model, also for a step that failed after it reported them.

#### Scenario: After a step
- **WHEN** an agent step has ended
- **THEN** the ticket's usage has grown by what Claude Code reported

#### Scenario: Triage
- **WHEN** a triage has ended
- **THEN** its tokens are recorded for the ticket it was about

#### Scenario: Two runs of a ticket
- **WHEN** a triage and then a `bugfix` run of ticket 12 have ended
- **THEN** the tokens of each run can be told apart, and the ticket's usage is their sum

### Requirement: A step that met a limit is not reported to Archon
When a step stops at a limit of the Claude plan, or because of the budget, the factory SHALL record until when the run waits, end everything in the sandbox and check its `.git` file, and only then let the run end. Archon SHALL get neither the message about the limit nor a result of that step.

#### Scenario: The limit is reached
- **WHEN** Claude Code reports that the five-hour limit is reached
- **THEN** nothing in the sandbox runs any more, Archon starts the step no second time, and the tokens the step reported are recorded

#### Scenario: Another failure
- **WHEN** Claude Code ends a step because its sign-in expired
- **THEN** Archon gets that message, and the run fails as before

### Requirement: Asking for the figures gives the sandbox nothing new
Reading the plan's use SHALL open no other site for the sandbox, pass in no credential, load no connector, and run outside the worktree, so that no setting of the repo takes part.

#### Scenario: Escape: a hook of the repo
- **WHEN** the worktree's `.claude/settings.json` names a command to run at the start of a session
- **THEN** reading the figures does not run it
- **AND** control: started in the worktree, Claude Code runs it
