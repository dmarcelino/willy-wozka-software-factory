# repo-guard Specification

## Purpose

Keeps the files with which a repo can start programs on the developer's machine from taking effect before the developer approved exactly those files.

## Requirements

### Requirement: No run without approval
Before every run, the factory SHALL check the `.archon/` folder on the base branch and in the ticket's worktree. Unless the developer approved exactly the content of each for that repo, it SHALL start neither Archon nor a sandbox. A place without files in `.archon/` SHALL need no approval.

#### Scenario: A repo without the folder
- **WHEN** neither the base branch nor the worktree has an `.archon/` folder
- **THEN** the run starts, and nothing is asked

#### Scenario: Not approved
- **WHEN** the base branch holds an `.archon/config.yaml` with a command, and nothing was approved for the repo
- **THEN** the run is refused, and the command does not run on the host

#### Scenario: Changed on the base branch
- **WHEN** the content was approved, and somebody changes a workflow in it on the base branch
- **THEN** the next run is refused until the new content is approved

#### Scenario: Written by an agent
- **WHEN** an agent wrote an `.archon/config.yaml` into the worktree and did not commit it, and the base branch has none
- **THEN** the next run is refused, and nothing in that file takes effect on the host

#### Scenario: Approved for another repo
- **WHEN** the same content was approved for another repo only
- **THEN** the run is refused

#### Scenario: Triage
- **WHEN** a ticket is to be triaged, which needs no worktree, and the content on the base branch is not approved
- **THEN** the triage is refused in the same way

### Requirement: Every file in the folder counts
The check SHALL cover every file in `.archon/`, whatever its name or type: its name, its content and whether it can be run as a program. It SHALL cover files that are not committed and files that git ignores.

#### Scenario: An ignored file
- **WHEN** an agent adds `.archon/` to `.gitignore` and writes a file in the folder
- **THEN** the next run is refused, and the refusal names the file

#### Scenario: Made executable
- **WHEN** the only change to approved content is that a script can now be run as a program
- **THEN** the next run is refused

#### Scenario: Moved content
- **WHEN** the contents of two approved files are swapped
- **THEN** the next run is refused

### Requirement: One approval for the same files
The same files SHALL have the same fingerprint on the base branch and in a new worktree, so that one approval covers both. This SHALL also hold when the repo has rules for line endings, or keeps files of the folder in Git LFS.

#### Scenario: A new ticket
- **WHEN** the content on the base branch is approved, and a worktree is made for a new ticket from it
- **THEN** the run starts without another question

#### Scenario: Rules for line endings
- **WHEN** the repo's `.gitattributes` asks for Windows line endings in YAML files
- **THEN** the approval of the base branch covers the new worktree

#### Scenario: An older ticket
- **WHEN** new content was approved while the worktree of an older ticket still has the content approved before
- **THEN** runs of both tickets start

### Requirement: Some content is never approved
The factory SHALL refuse content that it cannot check or show, and SHALL NOT offer to approve it: `.archon` as a link, a file, or in another spelling that the disk takes for the same name; a link, a submodule or a special file inside it; and more than 1,000 files or 10 MB in all.

#### Scenario: A link to another folder
- **WHEN** `.archon/workflows` in the worktree is a link to a folder elsewhere in the repo
- **THEN** the run is refused, the refusal names the link, and the command to approve refuses it too

#### Scenario: Another spelling
- **WHEN** the base branch has no `.archon/`, and an agent writes `.Archon/config.yaml` on a disk that does not tell upper from lower case
- **THEN** the run is refused

#### Scenario: A file that blocks its reader
- **WHEN** there is a named pipe in the folder
- **THEN** the check refuses it without waiting for it

#### Scenario: Too much to show
- **WHEN** the folder holds 1,001 files
- **THEN** the run is refused, and the refusal names the limit

### Requirement: Checked again during a run
During a run the factory SHALL repeat the check of the worktree after every agent step, when the sandbox is stopped, and after it merged the base branch. When the content is not approved, the step or the merge SHALL be reported as failed. The agent's changes SHALL stay in the worktree.

#### Scenario: An agent changes the settings
- **WHEN** an agent step writes an `.archon/config.yaml` that was not approved, and the workflow goes on with another workflow that would read it
- **THEN** the step fails, and nothing in that file takes effect on the host

#### Scenario: A ticket about the repo's workflows
- **WHEN** an agent changed a workflow in the worktree as its ticket asks, and the developer approves that content for the ticket
- **THEN** the next run starts with the changed files in place

#### Scenario: Merging brings new content
- **WHEN** the base branch is merged into a worktree and brings content that was not approved
- **THEN** the merge stays, and the call fails with the refusal

### Requirement: A run has the worktree to itself
From before the check until Archon has ended, the factory SHALL start no other run of that ticket, open no shell for it and approve nothing from its worktree. This SHALL end when the process that holds the run ends, however it ends.

#### Scenario: A second run
- **WHEN** a run of a ticket is active and another one is started for it
- **THEN** the second is refused and says that a run is active

#### Scenario: A shell that was open
- **WHEN** a shell of the ticket is open and a run begins
- **THEN** the shell is closed before the content is checked

#### Scenario: The factory was killed
- **WHEN** the process that holds a run is killed
- **THEN** the next run can start, and checks the content again

### Requirement: A refusal says what to do
A refusal SHALL name the repo, each place and file that is not approved, and the one command that shows and approves all of it. It SHALL report everything that is missing at once, `.wozka/sandbox.yaml` included. The factory SHALL be able to pass these details on in a form that a program can read. A name from the repo SHALL be shown with its control characters made visible.

#### Scenario: Two things are missing
- **WHEN** neither the repo's `.archon/` nor its `.wozka/sandbox.yaml` is approved
- **THEN** one refusal names both, with one command

#### Scenario: A name that changes the terminal
- **WHEN** the name of a file in the folder holds codes that clear the terminal
- **THEN** the refusal shows the codes as text

### Requirement: Checking does not lead outside the worktree
The check SHALL follow no link, SHALL start no program of the repo, and SHALL take place while nothing in the ticket's sandbox runs.

#### Scenario: A link to a private file
- **WHEN** an agent puts a link in `.archon/` that leads to a file in the developer's home folder
- **THEN** that file is not read, and nothing of it is shown or kept
