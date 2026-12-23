# Spec Delta

## MODIFIED Requirements

### Requirement: Only the worktree is shared
Of the host's files, a ticket's sandbox SHALL be able to reach only its worktree, with those of its submodules in it, and the factory's files that hide their `.git` files, which it cannot write to. No clone with git data SHALL be reachable.

#### Scenario: Git data of the host
- **WHEN** a program in the sandbox, also one with root, opens the place of the factory's clone
- **THEN** there is nothing there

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
