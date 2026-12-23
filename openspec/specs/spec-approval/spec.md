# spec-approval Specification

## Purpose

How a story's spec is approved before its build: the spec branch and its draft pull request, the stage `spec-approval`, what counts as a valid approval, how comments on the spec are answered, and what becomes of the spec pull request.

## Requirements

### Requirement: The spec branch
The factory SHALL push a ticket's spec commits only to the branch `<ticket branch>-spec`, which it computes from the ticket's recorded branch, and SHALL record that branch as one it created. It SHALL NOT use force, and SHALL refuse when GitHub has that branch with commits the worktree does not have, unless the factory took those commits before the push.

#### Scenario: First spec push
- **WHEN** the spec of ticket 12, whose branch is `wozka/12-export-orders`, is pushed for the first time
- **THEN** GitHub has `wozka/12-export-orders-spec` with the spec commits, and `wozka/12-export-orders` is not on GitHub

#### Scenario: Escape: a spec branch of someone else
- **WHEN** GitHub already has `wozka/12-export-orders-spec` with a commit the worktree does not have
- **THEN** the push changes nothing, says that the branch has moved, and the branch is not recorded as the factory's
- **AND** control: without that commit on GitHub, the push succeeds and the branch is recorded

### Requirement: The spec pull request is a draft
The factory SHALL open the spec pull request as a draft, from the spec branch to the base branch, and record it as the ticket's spec pull request, with the workflow that its approval starts. It SHALL refuse when the spec branch does not add exactly one OpenSpec change folder.

#### Scenario: Opened
- **WHEN** a `story` run of ticket 12 opens its spec pull request
- **THEN** a draft pull request from `wozka/12-export-orders-spec` is open, and the ticket is in `spec-approval`

#### Scenario: No change
- **WHEN** the spec commits add no folder under `openspec/changes/`, or add two
- **THEN** no pull request is opened, the step fails and says so, and the ticket stays in `spec`

#### Scenario: Asked for twice
- **WHEN** the factory was killed after GitHub opened the spec pull request, and the step is repeated
- **THEN** the open one is found and recorded, and no second one is opened

### Requirement: The spec pull request links its ticket without closing it
The factory SHALL add to the spec pull request its mark, a link to the ticket without closing words, and how to approve the spec or ask for changes. Text of an agent SHALL NOT be able to leave these out.

#### Scenario: A GitHub issue
- **WHEN** the spec pull request is opened for issue 12
- **THEN** it says that the factory made it, holds `For #12`, does not hold `Closes #12`, and names the approval label and the comment `approved`

#### Scenario: Opened by the app
- **WHEN** the app opens the spec pull request
- **THEN** its text also says that an approving review starts the build, and that the text of such a review is not read

#### Scenario: Opened under the developer's account
- **WHEN** the spec pull request is opened under the developer's account
- **THEN** its text does not name an approving review, which GitHub does not take from the developer there

### Requirement: Opening the spec pull request moves the ticket to spec-approval
Recording the spec pull request SHALL move the ticket from `spec` to `spec-approval` in the same transaction. In any other stage, the step SHALL fail and record nothing, unless it finds the spec pull request it recorded already.

#### Scenario: Repeated in spec-approval
- **WHEN** a repeated step finds the spec pull request it recorded for a ticket in `spec-approval`
- **THEN** the step succeeds, and the ticket stays in `spec-approval`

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

#### Scenario: An approving review
- **WHEN** the app opened the spec pull request of ticket 12, and the developer submits an approving review for the commit the factory pushed last
- **THEN** a run of `story-build` starts for that approval

#### Scenario: Escape: an approving review of an earlier commit
- **WHEN** the approving review names the commit before the one the factory pushed last, and the poller reads it after that push
- **THEN** no run starts, and the spec pull request gets the comment that the current version needs approving
- **AND** control: an approving review of the last pushed commit starts `story-build`

### Requirement: An approval for another commit is told
When an approval on the spec pull request starts nothing because it names another commit than the one the factory last pushed, the factory SHALL post one comment on the spec pull request that the approval was for another version and that the current one needs approving, and `wozka watch` SHALL say so.

#### Scenario: Approved before a revision was pushed
- **WHEN** the developer comments `approved` and the poller reads it after a `spec-fix` run pushed a new commit
- **THEN** the spec pull request gets the comment once, and no run starts

### Requirement: Comments on the spec start a revision
In `spec-approval`, a submitted review that counts on the spec pull request, or a comment on it or on the issue from someone who can start work, SHALL start a run of `spec-fix`. Several waiting ones SHALL start one run, for the newest. Comments recorded while the ticket was in `spec` SHALL stay new until then.

#### Scenario: A question on the spec
- **WHEN** the developer comments on the spec pull request of ticket 12 that the export needs a date filter
- **THEN** a run of `spec-fix` starts for that comment

#### Scenario: A comment during the spec run
- **WHEN** the developer commented on issue 12 while its `story` run was active, and the run then opened the spec pull request
- **THEN** the first pass after it starts `spec-fix` for that comment

#### Scenario: A comment of someone else
- **WHEN** someone who cannot start work comments on the spec pull request
- **THEN** nothing starts

### Requirement: The newest of approvals and comments decides
When approvals and comments of a ticket in `spec-approval` wait together, the newest SHALL decide. A newest approval SHALL start the build or be told as for another commit, and the comments before it SHALL be done. A newest comment SHALL start `spec-fix`, and the approvals before it SHALL be done.

#### Scenario: Approved after a comment
- **WHEN** the developer comments on the spec, and then adds the approval label before the next pass
- **THEN** `story-build` starts, and the comment is done

#### Scenario: A comment after the approval
- **WHEN** the developer approves, and then comments before the next pass
- **THEN** `spec-fix` starts, and the approval is done

### Requirement: The fix of a spec answers each comment
A `spec-fix` run's agent SHALL read the spec pull request's reviews, review comments and the comments as vouched, revise the ticket's OpenSpec change, and answer each comment. The factory SHALL commit, push to the spec branch, and post the replies on the spec pull request.

#### Scenario: A revision
- **WHEN** a `spec-fix` run answers a comment asking for a date filter
- **THEN** the spec branch has a new commit that changes the OpenSpec change, and the spec pull request has a reply

#### Scenario: Nothing to change
- **WHEN** the agent decides that a comment asks for nothing to change
- **THEN** nothing is committed or pushed, the reply says why, and an approval of the commit pushed before still starts the build

### Requirement: A failed spec fix is told once
When a run of `spec-fix` fails or reaches its time limit while the ticket is in `spec-approval`, the factory SHALL post one comment on the spec pull request that the changes to the spec did not finish and that a review or a comment from someone who can start work starts them again. Nothing SHALL be tried again by itself.

#### Scenario: The agent fails
- **WHEN** the agent step of a `spec-fix` run fails
- **THEN** the spec pull request gets the comment once, and `wozka watch` says why

### Requirement: The spec pull request is closed once the code pull request exists
After the code pull request of a ticket is opened, the factory SHALL post one comment on the open spec pull request that links the code pull request, and close the spec pull request without a merge.

#### Scenario: The build opened its pull request
- **WHEN** `story-build` of ticket 12 opened pull request 41
- **THEN** spec pull request 40 gets one comment that links 41, and is closed without a merge

#### Scenario: Closed already
- **WHEN** the spec pull request was closed already when the step runs
- **THEN** the step succeeds, and posts nothing

#### Scenario: Repeated after a kill
- **WHEN** the factory was killed after the comment and before the close, and the step is repeated
- **THEN** no second comment is posted, and the spec pull request is closed

### Requirement: The code pull request links its spec
The code pull request of a ticket with a recorded spec pull request SHALL link the spec pull request, besides the factory's mark and the link that closes the ticket's issue. Text of an agent SHALL NOT be able to leave it out.

#### Scenario: Linked
- **WHEN** `story-build` of ticket 12 opens its pull request
- **THEN** the pull request holds `Closes #12` and a link to spec pull request 40

### Requirement: Other events of a spec pull request start nothing
A merge of a spec pull request in any stage, and its close or a mark of ready in `build` or `review`, SHALL be done and start nothing. A merge SHALL be said in `wozka watch`. A draft spec pull request marked ready SHALL NOT move the ticket.

#### Scenario: A person merges the spec
- **WHEN** a person merges spec pull request 40 while ticket 12 is in `spec-approval`
- **THEN** the ticket stays in `spec-approval`, no run starts, and `wozka watch` says that the spec was merged and still waits for an approval

#### Scenario: The factory's own close
- **WHEN** the close event of spec pull request 40 that `story-build` made is read while the ticket is in `review`
- **THEN** it is done, and the ticket stays in `review`

#### Scenario: Marked ready
- **WHEN** a person marks the draft spec pull request ready for review in `spec-approval`
- **THEN** the ticket stays in `spec-approval`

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

### Requirement: Who opens the spec pull request
The factory SHALL open the spec pull request under the developer's account, unless the app configured for the repo's owner has `spec_pull_requests: true`. Then the app SHALL open it. A spec pull request that is open already SHALL be found and kept, whoever opened it.

#### Scenario: Not asked for
- **WHEN** an app is configured without `spec_pull_requests`
- **THEN** the author of the spec pull request is the developer, and the factory's comments on it are by the app's account

#### Scenario: Asked for
- **WHEN** the app has `spec_pull_requests: true`
- **THEN** the author of the spec pull request is the app's account, and it is still a draft from the spec branch

#### Scenario: Closed by the factory
- **WHEN** the code pull request of a story is open and its spec pull request was opened by the app
- **THEN** the factory closes the spec pull request as any other

### Requirement: The text of an approving review is not read by the build
An approving review that is an approval SHALL start the build of the spec as it stands. When it has a text, `wozka watch` SHALL say, without showing it, that the build does not read it.

#### Scenario: Approved with a remark
- **WHEN** the developer approves the spec in a review with the text "and add a date filter"
- **THEN** `story-build` starts for the spec as it is, and `wozka watch` says that the review had a text that the build does not read
