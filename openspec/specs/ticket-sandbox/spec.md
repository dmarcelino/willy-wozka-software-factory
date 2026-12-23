# ticket-sandbox Specification

## Purpose

Defines the life of the sandbox in which agents work on a ticket, from its creation with the worktree to its removal, and what keeps that work apart from the developer's machine.

## Requirements

### Requirement: One sandbox per ticket
A ticket SHALL have at most one sandbox for its work, made together with its worktree and used for all its steps. Nothing inside it SHALL be shared with another ticket.

#### Scenario: First step of a ticket
- **WHEN** a ticket without a worktree is opened for work
- **THEN** it gets a worktree and a sandbox that holds it

#### Scenario: Next step
- **WHEN** a later step of the ticket runs
- **THEN** it finds the packages an earlier step installed

#### Scenario: Two tickets of one repo
- **WHEN** two tickets of the same repo are worked on at the same time
- **THEN** a program in the sandbox of one cannot read the worktree of the other

### Requirement: Only the worktree is shared
Of the host's files, a ticket's sandbox SHALL be able to reach only its worktree, with those of its submodules in it, and the factory's files that hide their `.git` files, which it cannot write to. No clone with git data SHALL be reachable.

#### Scenario: Git data of the host
- **WHEN** a program in the sandbox, also one with root, opens the place of the factory's clone
- **THEN** there is nothing there

### Requirement: Nothing runs in the sandbox while the host works
The factory SHALL stop a ticket's sandbox at the end of every agent step, and before it updates or removes the worktree. The next part of the work SHALL NOT begin until the sandbox is seen to be stopped.

#### Scenario: A program is left running
- **WHEN** an agent leaves a program running in the background and its step ends
- **THEN** that program has ended before the step is reported as ended

#### Scenario: The sandbox does not stop
- **WHEN** sbx cannot stop the sandbox
- **THEN** the step fails, and the error names the sandbox and the command that removes it

#### Scenario: The worktree is updated
- **WHEN** the base branch is merged into a ticket's worktree
- **THEN** the sandbox is stopped first

### Requirement: One step at a time
In one ticket's sandbox, at most one agent step SHALL run at a time. Another one SHALL wait for it.

#### Scenario: Two steps at the same moment
- **WHEN** a workflow starts two agent steps of one ticket at once
- **THEN** the second runs after the first has ended

### Requirement: The agent has a git of its own
In the sandbox, git SHALL work in the worktree on a repo that exists only in the sandbox and starts from the files as they are. What an agent does with it SHALL NOT change the host's git data.

#### Scenario: Looking at changes
- **WHEN** an agent changes a file and runs `git diff`
- **THEN** it sees the change

#### Scenario: Committing
- **WHEN** an agent makes a commit
- **THEN** the ticket's branch on the host is unchanged

#### Scenario: After an update from the base branch
- **WHEN** the host has merged the base branch since the last step
- **THEN** the merged changes do not show as changes of the agent

### Requirement: The host's `.git` file is checked and restored
After every agent step and every shell, and before every start, the factory SHALL check that the `.git` file on the host of each of the ticket's worktrees is what the factory wrote, and SHALL restore it when it is not.

#### Scenario: An agent with root changes it
- **WHEN** a program with root in the sandbox gets past the hidden file and writes another address into the one on the host
- **THEN** the file holds the factory's address again before anything on the host uses the worktree
- **AND** the step fails, the sandbox is removed, and the error says why

#### Scenario: It was replaced by a folder or a link
- **WHEN** there is a folder or a link in the place of the file
- **THEN** it is replaced by the file, and nothing outside the worktree is changed

#### Scenario: The factory was killed during a step
- **WHEN** the factory is killed while an agent works, and the ticket is opened again
- **THEN** the sandbox is stopped and the file is checked before git or Archon uses the worktree

### Requirement: The sandbox goes before the worktree
When a ticket ends, the factory SHALL remove its sandbox, and the worktree only after that. Repeating the call SHALL finish what was interrupted.

#### Scenario: The sandbox cannot be removed
- **WHEN** sbx fails to remove the sandbox
- **THEN** the worktree stays, and the error names the sandbox and the command that removes it

#### Scenario: Interrupted halfway
- **WHEN** the factory is stopped after the sandbox was removed, and the ticket is ended again
- **THEN** the worktree is removed

### Requirement: A sandbox that is gone or half made is made again
When a ticket's sandbox is missing, or its creation was interrupted, the factory SHALL make a new one for the same worktree. It SHALL NOT touch the files in the worktree for that.

#### Scenario: The developer removed it
- **WHEN** the developer has removed a ticket's sandbox with `sbx rm`, and the next step starts
- **THEN** the step runs in a new sandbox, with the changes that were in the worktree

#### Scenario: Interrupted while making it
- **WHEN** the factory is stopped before the tools in a new sandbox are installed
- **THEN** the next call removes that sandbox and makes another

### Requirement: Light sandbox for triage
For triage the factory SHALL make a separate sandbox with a copy of the base branch that cannot be written to. It SHALL reach no site but Claude's, SHALL hold no secret, and SHALL be removed with its copy when triage ends. Besides the copy it SHALL reach two folders of the factory for that triage: the input, which it cannot write to, and the folder for the agent's answer, which the factory empties before each triage.

#### Scenario: Reading the code
- **WHEN** an agent in the light sandbox opens a file of the base branch
- **THEN** it can read it

#### Scenario: Writing to the code
- **WHEN** a program in it, also one with root, writes to the copy
- **THEN** that fails, and the factory's clone is unchanged

#### Scenario: A registry
- **WHEN** a program in it connects to a package registry
- **THEN** the attempt is blocked

#### Scenario: Escape: writing to the input
- **WHEN** a program in it, also one with root, writes to the input folder
- **THEN** that fails, and the factory's input is unchanged

#### Scenario: Control: writing the answer
- **WHEN** the agent writes a file to the folder for its answer
- **THEN** the factory finds the file there after the run

#### Scenario: An answer left from before
- **WHEN** an earlier triage of the ticket left an answer in the folder
- **THEN** the folder is empty when the next triage begins

### Requirement: Leftovers are swept up
The sweeper SHALL remove every sandbox this factory made that belongs to no open ticket, and SHALL stop one in which no step or shell is active. It SHALL touch no other sandbox.

#### Scenario: A cancelled run
- **WHEN** a run was killed and its sandbox is still running
- **THEN** the sweeper stops the sandbox and checks the `.git` file

#### Scenario: The state store was lost
- **WHEN** the factory's state store is gone and sandboxes of its tickets still exist
- **THEN** the sweeper removes them

#### Scenario: Sandboxes of others
- **WHEN** the developer, or a factory in another folder, has sandboxes
- **THEN** the sweeper leaves them as they are

#### Scenario: One cannot be removed
- **WHEN** one of several leftovers cannot be removed
- **THEN** the others are, and that one is reported with the command that removes it

### Requirement: Not without a Claude sign-in
When sbx has no Claude sign-in stored, the factory SHALL NOT start an agent step, and SHALL show how to sign in. It SHALL NOT read or copy the credential.

#### Scenario: Nobody signed in
- **WHEN** a step starts on a machine where sbx has no Claude credential
- **THEN** the step fails before a sandbox is made, with the command to sign in

#### Scenario: Looking for the credential inside
- **WHEN** a program in the sandbox reads Claude Code's credentials file
- **THEN** it finds a placeholder
