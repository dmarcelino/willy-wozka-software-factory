# Spec Delta

## MODIFIED Requirements

### Requirement: A conflict changes nothing
When the base branch conflicts with the ticket's branch, the factory SHALL leave the worktree and its branch exactly as they were and SHALL return the names of the conflicting files, unless the caller asked for a conflict to be left for an agent.

#### Scenario: Both changed the same line
- **WHEN** the ticket and the base branch changed the same line of `src/cart.ts`
- **THEN** the caller gets `src/cart.ts` as the conflicting file
- **AND** no file in the worktree has changed, and none holds conflict markers

## ADDED Requirements

### Requirement: A conflict left for an agent
When the caller asks for it, a merge with a conflict SHALL leave the merged files in the worktree, with conflict markers in each conflicting text file, and SHALL record that the merge waits, with the base commit and the conflicting files. The branch SHALL keep its last commit until the merge is committed.

#### Scenario: Both changed the same line
- **WHEN** the caller asks for a conflict to be left, and both changed the same line of `src/cart.ts`
- **THEN** `src/cart.ts` holds both versions between conflict markers, the files the base branch changed without a conflict are in the worktree, and the branch is unchanged

#### Scenario: A second update while one waits
- **WHEN** an update is asked for while a merge waits
- **THEN** it is refused, and nothing changes

### Requirement: A merge that waits is undone at the next run
When a run opens a worktree in which a merge left for an agent still waits, the factory SHALL undo it first: the files SHALL go back to the branch's last commit, and the merge SHALL no longer wait.

#### Scenario: A run that failed during the review
- **WHEN** a run failed while a merge waited, and the next run opens the worktree
- **THEN** the worktree holds the branch's last commit, without markers, and the next update merges again

#### Scenario: Stopped while undoing
- **WHEN** the factory is killed while it undoes a merge that waited, and the worktree is asked for again
- **THEN** the undo is finished, and the branch's commits are all there
