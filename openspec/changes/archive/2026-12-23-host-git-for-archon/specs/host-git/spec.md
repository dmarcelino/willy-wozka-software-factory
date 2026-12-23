# Spec Delta

## ADDED Requirements

### Requirement: The engine's git does not trust the worktree
Each git that the engine or a host step of a workflow finds by its name during a run SHALL take the git data of the ticket's worktrees from the factory's records. It SHALL NOT follow a `.git` file or folder in them, also when one is replaced while the run works.

#### Scenario: Escape: replaced while another step works
- **WHEN** two agent steps work side by side, a program with root in the sandbox replaces the worktree's `.git` file with one that leads to a repo whose settings start a program, and the other step is tried again
- **THEN** that program does not run on the host
- **AND** control: with the git of the system in its place, the program runs

#### Scenario: Escape: in the folder of a submodule
- **WHEN** the same is done with the `.git` file of a listed submodule's folder, or with a new repo in any other folder of the worktree
- **THEN** no program of that repo runs on the host

#### Scenario: A run without such a change
- **WHEN** a ticket's run works in one repo or in several, and nothing is replaced
- **THEN** the engine gets the same answers from git as before, from each folder of the worktree

### Requirement: The engine's git knows only the repos of the run
Such a git SHALL work only on the ticket's worktrees, the factory's clones of their repos, the folder in which the engine is started, and the folder with the workflows. For any other repo it SHALL fail before it starts anything, and say which folder it refused.

#### Scenario: Escape: the engine follows the file itself
- **WHEN** the planted `.git` file names a repo in the worktree as the main repo, and the engine calls git for it
- **THEN** a call that names that repo as its git data fails
- **AND** a call from the folder of that repo works on the ticket's own repo
- **AND** no program of that repo runs on the host

#### Scenario: A host step with a repo of its own
- **WHEN** a host step of a developer's workflow makes a git repo in a temporary folder with `git init`
- **THEN** the call fails, and its message names the folder and says that a run's git works only on the repos of its ticket

#### Scenario: Two runs at the same time
- **WHEN** runs of two tickets work at the same time
- **THEN** the git of each works on the repos of its own ticket, and refuses the worktree of the other

### Requirement: The check at an update covers the engine's git
The smoke test SHALL replace the `.git` file of a worktree and then call git as the engine does. It SHALL fail when the planted program runs, or when that git gives another answer than the factory's own git.

#### Scenario: A version of git that behaves in another way
- **WHEN** an update is asked for on a machine whose git runs the planted program
- **THEN** the smoke test fails, and the update is not made
