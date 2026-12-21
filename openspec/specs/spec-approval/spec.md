# spec-approval Specification

## Purpose

How a story's spec is approved before its build: the spec branch and its draft pull request, the stage `spec-approval`, what counts as a valid approval, how comments on the spec are answered, and what becomes of the spec pull request.

## Requirements

### Requirement: The spec branch
The factory SHALL push a ticket's spec commits only to the branch `<ticket branch>-spec`, which it computes from the ticket's recorded branch, and SHALL record that branch as one it created. It SHALL NOT use force, and SHALL refuse when GitHub has that branch with commits the worktree does not have.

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

### Requirement: Opening the spec pull request moves the ticket to spec-approval
Recording the spec pull request SHALL move the ticket from `spec` to `spec-approval` in the same transaction. In any other stage, the step SHALL fail and record nothing, unless it finds the spec pull request it recorded already.

#### Scenario: Repeated in spec-approval
- **WHEN** a repeated step finds the spec pull request it recorded for a ticket in `spec-approval`
- **THEN** the step succeeds, and the ticket stays in `spec-approval`

### Requirement: A valid approval starts the build
An approval event on the ticket's spec pull request, of a ticket in `spec-approval`, SHALL start the workflow recorded with the spec pull request, for that event, only when the approval names the commit the factory last pushed to the spec branch and the worktree's branch is at that commit.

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
