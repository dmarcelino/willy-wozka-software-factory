# Spec Delta

## MODIFIED Requirements

### Requirement: The spec branch
The factory SHALL push a ticket's spec commits only to the branch `<ticket branch>-spec`, which it computes from the ticket's recorded branch, and SHALL record that branch as one it created. It SHALL NOT use force, and SHALL refuse when GitHub has that branch with commits the worktree does not have, unless the factory took those commits before the push.

#### Scenario: First spec push
- **WHEN** the spec of ticket 12, whose branch is `wozka/12-export-orders`, is pushed for the first time
- **THEN** GitHub has `wozka/12-export-orders-spec` with the spec commits, and `wozka/12-export-orders` is not on GitHub

#### Scenario: Escape: a spec branch of someone else
- **WHEN** GitHub already has `wozka/12-export-orders-spec` with a commit the worktree does not have
- **THEN** the push changes nothing, says that the branch has moved, and the branch is not recorded as the factory's
- **AND** control: without that commit on GitHub, the push succeeds and the branch is recorded


### Requirement: A valid approval starts the build
An approval event on the ticket's spec pull request, of a ticket in `spec-approval`, SHALL start the workflow recorded with the spec pull request, for that event, only when the approval names the commit the factory last pushed to the spec branch, or the head it last took from that branch, and the worktree's branch is at that commit.

#### Scenario: Approved
- **WHEN** the developer adds the label `approved` to the spec pull request of ticket 12, whose head is the commit the factory pushed
- **THEN** a run of `story-build` starts for that approval

#### Scenario: Escape: an approval label by someone who cannot start work
- **WHEN** a colleague who is not on the list adds the label `approved` to the spec pull request
- **THEN** no run starts
- **AND** control: the same label added by the developer starts `story-build`

#### Scenario: Escape: an approving review of a colleague
- **WHEN** a colleague with write access submits an approving review on the spec pull request
- **THEN** `story-build` does not start, and the review is answered as a comment on the spec
- **AND** control: the comment `approved` from the developer starts `story-build`

#### Scenario: Escape: an approval for an earlier commit
- **WHEN** an approval names a commit of the spec branch before the one the factory last pushed
- **THEN** no run starts, and the event is done
- **AND** control: an approval of the last pushed commit starts `story-build`

#### Scenario: Escape: the worktree moved after the push
- **WHEN** the worktree's branch is no longer at the commit the factory pushed to the spec branch
- **THEN** `story-build` does not start, and `wozka watch` says why
- **AND** control: with the branch at that commit, it starts

#### Scenario: Approval of a person's commit that was taken
- **WHEN** the developer pushed a commit to the spec branch that changes only the change's `tasks.md`, the factory took it, and then the developer adds the label `approved` for that commit
- **THEN** a run of `story-build` starts for that approval

#### Scenario: Escape: an approval given before a person's commit was seen
- **WHEN** an approval names a person's commit that the factory took, but GitHub's time of the approval is before the factory first read that commit
- **THEN** no run starts, and the spec pull request gets the comment that the current version needs approving
- **AND** control: an approval after the factory first read the commit starts `story-build`

## ADDED Requirements

### Requirement: A person's commits on the spec branch are taken
Before a run of `spec-fix` and before judging an approval, for a ticket in `spec-approval`, the factory SHALL read the spec branch on GitHub. When it moved ahead of the commit the factory last pushed or took, only by commits added on top, and those commits together change only files inside the ticket's change folder, the factory SHALL bring the worktree to that head and record it as taken, with the time it first read that head.

#### Scenario: A person edits the spec
- **WHEN** the developer pushes a commit to `wozka/12-export-orders-spec` that rewrites a requirement of the change, and then comments "also handle refunds"
- **THEN** `spec-fix` starts with the worktree at the developer's commit, and its push adds its revision on top, without force

#### Scenario: Taken once
- **WHEN** the same head was taken at an earlier pass
- **THEN** nothing is taken again, and the record is unchanged

### Requirement: Commits that cannot be taken are told
When the spec branch on GitHub holds commits that the factory cannot take, because the branch was rewritten or the added commits together change a file outside the change folder, the factory SHALL take nothing, start nothing for an approval of that head, post one comment on the spec pull request that says why, and say it in `wozka watch`.

#### Scenario: Escape: a commit outside the change
- **WHEN** a person pushes to the spec branch a commit that changes `src/orders.ts`, and the developer approves that head
- **THEN** nothing is taken, `story-build` does not start, and the spec pull request gets one comment naming the file
- **AND** control: a commit that changes only the change's files is taken, and the approval starts `story-build`

#### Scenario: Escape: a rewritten branch
- **WHEN** a person force-pushes the spec branch so that the factory's last pushed commit is no longer in it, and the developer approves the new head
- **THEN** nothing is taken, `story-build` does not start, and the spec pull request gets one comment that the branch was rewritten
- **AND** control: a branch with commits added on top is taken

