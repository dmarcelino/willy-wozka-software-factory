# Spec Delta

## MODIFIED Requirements

### Requirement: Nothing is written or deleted outside the worktree
Creating, updating or removing a worktree SHALL NOT change a file outside it and the factory's own git data, nor the rights of one, whatever links the worktree holds.

#### Scenario: A link in the way of an update
- **WHEN** the worktree holds a link to a folder elsewhere, and the base branch adds a file at a path through that link
- **THEN** the folder elsewhere is unchanged

#### Scenario: A link when the worktree is removed
- **WHEN** a worktree that holds a link to a folder elsewhere is removed
- **THEN** the link is gone and the folder elsewhere is unchanged

#### Scenario: Escape: a link in a folder that nobody may write to
- **WHEN** an agent leaves a folder that is closed for writing, with a link in it to a folder elsewhere that is closed too, and the worktree is removed
- **THEN** the worktree is gone, and the folder elsewhere has the same content and the same rights
- **AND** control: a recursive change of rights that follows links changes those of the folder elsewhere
