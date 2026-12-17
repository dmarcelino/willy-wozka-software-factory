# host-git Specification

## Purpose

Defines how the factory runs git on the developer's machine, so that neither the developer's own git settings nor anything an agent writes in a worktree decides what git does.

## Requirements

### Requirement: Git does not trust the worktree
For a ticket's worktree, the factory SHALL tell git where the git data is, from its own records, and SHALL NOT follow the `.git` file in the worktree. The git data SHALL be outside every worktree.

#### Scenario: The pointer is rewritten
- **WHEN** an agent replaces the worktree's `.git` file with one that points to a git folder whose configuration names programs to run
- **THEN** the factory creates, updates and removes worktrees without running any of those programs

#### Scenario: The pointer is gone
- **WHEN** an agent deletes the worktree's `.git` file
- **THEN** the factory still updates and removes that worktree
- **AND** the git data of the worktree is not cleaned up as if it were abandoned

#### Scenario: Files in the worktree that steer git
- **WHEN** a worktree holds a `.gitattributes` file that names a filter other than Git LFS, a merge driver or a diff program
- **THEN** the factory's git runs none of them

#### Scenario: A repo in the folder of a submodule
- **WHEN** an agent makes a git repo in the folder of a submodule, with a filter in its configuration, and the factory commits
- **THEN** the filter is not run

#### Scenario: A repo in any other folder
- **WHEN** an agent makes a git repo with such a configuration in a new folder of the worktree, and the factory commits
- **THEN** none of its programs is run

### Requirement: A fixed configuration
The factory SHALL run git without the settings of the user and of the machine, without hooks and without a file-system monitor. It SHALL pass on no variable of the user's shell, and git SHALL never ask a question.

#### Scenario: The user's own settings
- **WHEN** the user's git settings name a hooks folder, a credential helper or another address for GitHub
- **THEN** the factory's git behaves as if they were not there

#### Scenario: Variables in the shell
- **WHEN** the user's shell sets `GIT_DIR` or `GIT_SSH_COMMAND`
- **THEN** the factory's git does not see them

#### Scenario: A repo that needs a sign-in
- **WHEN** the factory fetches a repo that cannot be read without signing in, and has no token for it
- **THEN** the call fails with the error git gave, and nothing waits for an answer

### Requirement: Only known kinds of address
The factory's git SHALL connect only over HTTPS. An address of any other kind SHALL be refused before a program is started for it.

#### Scenario: An address that would start a program
- **WHEN** git is given an address of a kind that runs a command
- **THEN** it refuses, and the command is not run

### Requirement: Git LFS is the one helper
The only helper program the factory's git runs SHALL be the `git-lfs` found on the user's `PATH`, called by its full path. The factory SHALL decide from which address LFS files come, and nothing in a repo or a worktree SHALL change that program or address.

#### Scenario: The repo names another LFS server
- **WHEN** the `.lfsconfig` file of a repo or worktree names another address
- **THEN** no request goes to that address

#### Scenario: A planted LFS program
- **WHEN** a `.lfsconfig` file, or the configuration behind a rewritten `.git` file, names a program for LFS to run
- **THEN** that program is not run

#### Scenario: A relative entry on the PATH
- **WHEN** the user's `PATH` holds a relative entry, and the folder it leads to holds a program called `git-lfs`
- **THEN** that program is not used

#### Scenario: The repo names another server for uploads
- **WHEN** the `.lfsconfig` file of a repo or worktree names another address for uploads (`lfs.pushurl`), and the factory pushes
- **THEN** no request goes to that address, and the files go to the factory's

### Requirement: One way to call git
Every call of git and `git-lfs` the factory makes SHALL use this configuration.

#### Scenario: A new call is added elsewhere
- **WHEN** a part of the factory starts git or `git-lfs` in another way
- **THEN** a test fails and names the file
