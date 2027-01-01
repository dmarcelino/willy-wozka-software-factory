# Spec Delta

## ADDED Requirements

### Requirement: A fix goes beside the branch when CI there would give something away
When the check at the push finds, for the branch of the pull request, a job of a kind the project did not accept, the factory SHALL send nothing to that branch. It SHALL judge the same commit for the fix branch `wozka/pr-<n>-fix` with the pull request's branch as its base, and push it there when that finds nothing. When that finds a job too, it SHALL send nothing, and the step SHALL fail and say why.

#### Scenario: Escape: a dependency update, and no agent at fault
- **WHEN** Dependabot's pull request 51 is handed over, the job `e2e` uses secrets and is held back only for branches that begin with `wozka/`, and `pr-fix` pushes its fix
- **THEN** the branch of pull request 51 on GitHub is as it was, `wozka/pr-51-fix` holds the fix, and no call of the factory's started `e2e` for the branch of pull request 51
- **AND** control: in a repo whose jobs get no secret, no write right and no runner of its own, the fix is on the branch of pull request 51 and no other branch is made

#### Scenario: A gate that holds for every branch
- **WHEN** the job with secrets waits in an environment with required reviewers
- **THEN** the fix is pushed to the pull request's branch

#### Scenario: Accepted
- **WHEN** the project holds `ci_secrets: accepted`, and the only finding for the pull request's branch is a job that uses secrets
- **THEN** the fix is pushed to the pull request's branch

#### Scenario: Escape: no place for the fix
- **WHEN** the commit of pull request 51 holds a workflow whose job with secrets runs on every `push` without a gate
- **THEN** nothing is sent to either branch, and the step fails and names the file and the job
- **AND** control: with the gate on that job, the fix goes to `wozka/pr-51-fix`

#### Scenario: A review fix
- **WHEN** a `review-fix` run of pull request ticket 51 pushes
- **THEN** the same decides where its commits go

### Requirement: The fix branch is the factory's own
The factory SHALL push to a fix branch only when GitHub does not have it, or has it as a branch the factory's first push made. It SHALL NOT use force. When GitHub has it at a commit that the new commits do not hold, the factory SHALL delete it and push again only while it is at the commit the factory pushed last; otherwise it SHALL send nothing and say that the branch has moved.

#### Scenario: Escape: a branch of that name from somebody else
- **WHEN** GitHub has `wozka/pr-51-fix` before the factory's first push to it
- **THEN** nothing is sent, the branch is not recorded as the factory's, and the step says so
- **AND** control: without that branch, the push makes it and records it

#### Scenario: On top of the fix that waits
- **WHEN** the fix branch on GitHub is at the factory's last commit, and the new commit holds it
- **THEN** the new commit is added on top, and the open pull request from the fix branch shows it

#### Scenario: The pull request's branch was rebuilt
- **WHEN** Dependabot rebased the branch of pull request 51, the fix branch is still at the factory's last commit, and a new run pushes a fix for the new head
- **THEN** the old fix branch is deleted, the new commit is pushed under the same name, and a new pull request is opened from it

#### Scenario: Escape: commits of others on the fix branch
- **WHEN** a person pushed a commit to `wozka/pr-51-fix`, and the factory's new commit does not hold it
- **THEN** nothing is sent or deleted, and the step says that the branch has moved
- **AND** control: when the new commit holds the person's commit, it is added on top

### Requirement: A later run builds on a fix that waits
Before a run of a pull request ticket whose fix branch the factory made, the factory SHALL start from the fix branch as GitHub has it, when that branch holds the head commit of the pull request. Otherwise it SHALL start from the pull request's branch, as for any pull request ticket.

#### Scenario: A comment before the merge
- **WHEN** the fix of pull request 51 waits in its own pull request, and the developer comments "also update the types" on pull request 51
- **THEN** the fix run starts with the earlier fix in its worktree, and its commit is added to the fix branch

#### Scenario: Merged
- **WHEN** a person merged the fix pull request into the branch of pull request 51, and then comments there
- **THEN** the run starts from the branch of pull request 51, which holds the fix

#### Scenario: Rebased by its author
- **WHEN** the branch of pull request 51 was rebased, so that the fix branch does not hold its head
- **THEN** the run starts from the new head, without the earlier fix

### Requirement: The fix pull request is left alone
A trigger on a pull request that the factory opened from a fix branch SHALL start nothing, and `wozka watch` SHALL say once why. Comments and reviews on it SHALL start nothing. Its merge or its close SHALL NOT end the ticket or start it over.

#### Scenario: Escape: the label on the fix pull request
- **WHEN** the developer adds the trigger label to the pull request from `wozka/pr-51-fix`
- **THEN** nothing starts, no ticket is made for it, and `wozka watch` says once that it is a pull request of the factory's
- **AND** control: the same label on a pull request from a colleague's branch starts its run

#### Scenario: A comment on it
- **WHEN** the developer comments "change the test name" on the fix pull request
- **THEN** no run starts

#### Scenario: Merged
- **WHEN** a person merges the fix pull request
- **THEN** the ticket of pull request 51 stays in `review`, and nothing starts by itself

## MODIFIED Requirements

### Requirement: A fix pushes to the pull request's branch and says what it did
A run of `pr-fix` SHALL push its commits only to the pull request's branch, or to the ticket's fix branch when the check at the push finds a job for the pull request's branch, never by force. It SHALL post one comment on the pull request with the agent's account of what failed, what was changed and what was tested in the sandbox. Where the commits went, and when CI runs again, SHALL be said by the factory. The ticket SHALL then be in `review`.

#### Scenario: Fixed
- **WHEN** a `pr-fix` run fixes a failing test of Dependabot's pull request 51
- **THEN** the branch of pull request 51 has the factory's commit on top of Dependabot's, pull request 51 has one comment, and the ticket is in `review`

#### Scenario: Fixed beside the branch
- **WHEN** the same run pushes in a repo whose CI would give secrets to the branch of pull request 51
- **THEN** the branch of pull request 51 is as it was, pull request 51 has the agent's comment and one of the factory's that links the fix pull request, and the ticket is in `review`

#### Scenario: Nothing to change
- **WHEN** the agent finds that the failure does not come from the change, such as a check that fails on the base branch too
- **THEN** nothing is pushed, the comment says why, and the ticket is in `review`

### Requirement: Each run starts from the branch as GitHub has it
Each run of a pull request ticket SHALL start from the latest commit of the pull request's branch on GitHub, or from the ticket's fix branch on GitHub while the factory made it and it holds that commit. Commits of an earlier run that were never pushed SHALL be dropped, and `wozka watch` SHALL say so. Files left by an earlier run that were not committed SHALL be removed.

#### Scenario: The author pushed
- **WHEN** Dependabot rebased its branch after the factory's verdict, and the developer then comments
- **THEN** the fix run starts from Dependabot's new commit

#### Scenario: A failed push
- **WHEN** a `pr-fix` run committed and its push failed, and the developer comments
- **THEN** the next run starts from the branch on GitHub, and `wozka watch` says that the earlier commit was dropped

### Requirement: A merge or a close ends a pull request ticket
A merge, or a close without a merge, of the pull request of a pull request ticket SHALL end the ticket in any stage, without a start over. The factory SHALL NOT delete the pull request's branch. It SHALL delete a fix branch that it made for the ticket, only while GitHub has it at the commit the factory pushed last.

#### Scenario: Merged
- **WHEN** a person merges Dependabot's pull request 51 after the verdict
- **THEN** the ticket ends, its sandbox, worktree and Archon's folders are removed, and the branch is left to GitHub and Dependabot

#### Scenario: Closed
- **WHEN** a person closes pull request 51 without a merge while the ticket is in `review`
- **THEN** the ticket ends, and does not move to `questions`

#### Scenario: Closed while CI waits
- **WHEN** pull request 51 is closed while the factory waits for its CI
- **THEN** the ticket ends, and nothing starts

#### Scenario: A fix that waited
- **WHEN** pull request 51 is closed while the factory's fix waits on `wozka/pr-51-fix`
- **THEN** the ticket ends, `wozka/pr-51-fix` is deleted, and the branch of pull request 51 stays
