# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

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
