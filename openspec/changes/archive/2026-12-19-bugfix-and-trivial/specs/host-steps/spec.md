# Spec Delta

## MODIFIED Requirements

### Requirement: Files for host steps are not part of the work
Files in `.wozka/out/` and in `.wozka/in/` SHALL NOT be committed. A file in `.wozka/out/` SHALL be deleted once its step has succeeded.

#### Scenario: A text for the pull request
- **WHEN** an agent wrote `.wozka/out/pull-request.md`, and a commit is made
- **THEN** the commit does not hold it, also when a `.gitignore` in the worktree asks for it

#### Scenario: The text of an earlier run
- **WHEN** a comment was posted, and a later run asks for a comment without the agent having written one
- **THEN** the step fails and does not post the old text

#### Scenario: Escape: a file in the factory's input
- **WHEN** an agent wrote `.wozka/in/notes.md` and changed `.wozka/in/ticket.json`, and a commit is made
- **THEN** the commit holds neither
- **AND** control: the same file written as `notes.md` in the root of the worktree is committed

## ADDED Requirements

### Requirement: The update step
A host step `update` SHALL merge the latest commit of the base branch into the ticket's branch, with the author the factory names, and SHALL print `current`, `updated` or `conflict` with the conflicting files. It SHALL refuse while the worktree has changes that are not committed.

#### Scenario: From a workflow
- **WHEN** a workflow calls `update` after a commit, and the base branch has moved without a conflict
- **THEN** the step prints `updated`, and the branch holds the merge commit

#### Scenario: Not committed
- **WHEN** `update` is called while the agent's changes are not committed
- **THEN** it fails, names the files, and nothing changes

#### Scenario: From a triage's copy
- **WHEN** `update` is started in a triage's copy
- **THEN** it fails, and nothing is fetched or merged

### Requirement: The update writes the change for the review
After `update`, `.wozka/in/change.diff` SHALL hold the ticket's change against the base commit it was merged with, as the factory's own git computes it. On a conflict, `.wozka/in/conflict.json` SHALL list the conflicting files.

#### Scenario: A change of two files
- **WHEN** the ticket's branch changed `src/cart.ts` and `test/cart.test.ts`
- **THEN** after `update` the diff holds both, and none of the base branch's own new commits

#### Scenario: A conflict
- **WHEN** `update` meets a conflict in `src/cart.ts`
- **THEN** `.wozka/in/conflict.json` names `src/cart.ts`, and the step succeeds with `conflict`

### Requirement: A merge that waits is committed as a merge
While a merge left by `update` waits, `commit` SHALL make a commit whose parents are the branch's last commit and the base commit that was merged, also when no file differs from the branch. It SHALL refuse, and name the files, while a conflicting file still holds a line of a conflict marker.

#### Scenario: Resolved
- **WHEN** the agent resolved `src/cart.ts`, and `commit` is called
- **THEN** the branch's last commit has both parents, and a push after it needs no force

#### Scenario: A marker left
- **WHEN** `src/cart.ts` still holds a line that starts with `<<<<<<<`
- **THEN** `commit` fails, names `src/cart.ts`, and the merge still waits

#### Scenario: Escape: an agent's word about the conflict
- **WHEN** the agent deleted `.wozka/in/conflict.json`, or wrote one that lists no files, and `commit` is called
- **THEN** the commit is still a merge and still checks every file of the conflict, as the factory's own records hold them
- **AND** control: with the files resolved, the same commit succeeds

### Requirement: No push while a merge waits
`push` SHALL refuse while a merge left by `update` waits for its commit, and SHALL push nothing.

#### Scenario: Commit skipped
- **WHEN** a workflow calls `push` right after `update` reported `conflict`
- **THEN** the push fails and says that the merge has to be committed first

### Requirement: A merge does not bring unapproved content past the guard
When the merge of `update`, with or without a conflict, brings `.archon/` content into the worktree that the developer has not approved, the step SHALL fail with the refusal, and no step after it SHALL run.

#### Scenario: Escape: new content beside a conflict
- **WHEN** the base branch added `.archon/config.yaml`, which the developer has not approved, and changed `src/cart.ts` in a way that conflicts with the ticket's branch
- **THEN** `update` fails with the refusal and the command that approves, and the review step does not run
- **AND** control: once the developer approved that `.archon/` content, `update` reports the conflict in `src/cart.ts` and the run goes on
