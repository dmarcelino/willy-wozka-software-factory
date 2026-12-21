# Spec Delta

## MODIFIED Requirements

### Requirement: A merge or a close of the issue ends the ticket
A merge event of a ticket's code pull request, or a close event of the ticket's issue, SHALL end the ticket when it is in `spec`, `spec-approval`, `build` or `review`. A merge of its spec pull request SHALL NOT end it. The ticket SHALL move to `ended`, and its events that are still new SHALL be done, in one transaction, once the parts of the end below are done.

#### Scenario: Merged
- **WHEN** a person merges ticket 12's pull request while the ticket is in `review`
- **THEN** the ticket ends, and `wozka watch` says that it was merged and what was removed

#### Scenario: The issue closes with the merge
- **WHEN** the merge closes the issue through `Closes #12`, and both events are new
- **THEN** the ticket ends once, and both events are done

#### Scenario: The spec merged
- **WHEN** a person merges ticket 12's spec pull request while the ticket is in `spec-approval`
- **THEN** the ticket does not end

#### Scenario: The issue closed in spec-approval
- **WHEN** the developer closes issue 12 while its spec waits for an approval
- **THEN** the ticket ends

### Requirement: A pull request closed without a merge starts the ticket over
A close event without a merge of a ticket's code pull request, when the ticket is in `build` or `review`, or of its spec pull request, when the ticket is in `spec-approval`, SHALL NOT end the ticket. The factory SHALL delete the ticket's branches on GitHub and remove what it made on the machine, as at the end of a ticket, and move the ticket to `questions`, with the close event and the events recorded before it done, in one transaction. A comment event recorded after the close SHALL stay new.

#### Scenario: Closed without a merge
- **WHEN** a person closes ticket 12's pull request without merging it while the ticket is in `review`
- **THEN** issue 12 gets the comment with the link, the branch `wozka/12-fix-cart` is deleted on GitHub, the sandbox and the worktree are removed, and the ticket is in `questions`

#### Scenario: The next comment is triaged
- **WHEN** the developer then comments on issue 12 what to change
- **THEN** a triage of ticket 12 starts for that comment, and a run for work it routes starts from the base branch

#### Scenario: Waiting reviews
- **WHEN** a review waits on the ticket when its pull request is closed without a merge
- **THEN** no fix run starts, and the review is done

#### Scenario: The spec rejected
- **WHEN** the developer closes spec pull request 40 of ticket 12 without a merge while the ticket is in `spec-approval`
- **THEN** issue 12 gets the comment with the link to 40, `wozka/12-export-orders-spec` is deleted on GitHub, the sandbox and the worktree are removed, and the ticket is in `questions`

#### Scenario: Built on a story whose code is rejected
- **WHEN** a person closes ticket 12's code pull request without a merge while the ticket is in `review`, and its spec pull request was closed by the factory
- **THEN** both `wozka/12-export-orders` and `wozka/12-export-orders-spec` are deleted on GitHub, and the ticket is in `questions`

### Requirement: The issue is told of a pull request closed without a merge
When a ticket starts over, the factory SHALL post one comment on the ticket's issue that links the pull request that was closed, says that it was closed without a merge, and says that a comment asks the factory for a change.

#### Scenario: The comment
- **WHEN** ticket 12's pull request 34 is closed without a merge
- **THEN** issue 12 gets one comment with the link to pull request 34, and a repeat of the start over after a kill posts no second one

#### Scenario: The spec pull request
- **WHEN** ticket 12's spec pull request 40 is closed without a merge in `spec-approval`
- **THEN** issue 12 gets one comment with the link to pull request 40

### Requirement: The issue closed with an open pull request
When the ticket's issue is closed while a pull request the factory opened for the ticket is open, its code pull request or its spec pull request, the factory SHALL post one comment on each such pull request that it closes it because its issue was closed, and then close it. The comment SHALL be posted also when the ticket is paused, and SHALL NOT count against the limits.

#### Scenario: Abandoned
- **WHEN** the developer closes issue 12 while its pull request is open
- **THEN** the pull request gets the comment and is closed, without a merge

#### Scenario: A paused ticket
- **WHEN** the ticket is paused when its issue is closed
- **THEN** the pull request gets the comment and is closed

#### Scenario: The spec waits
- **WHEN** the developer closes issue 12 while its spec pull request is open in `spec-approval`
- **THEN** the spec pull request gets the comment and is closed

### Requirement: The ticket's branch is deleted on GitHub
At the end of a ticket, and when it starts over, the factory SHALL delete on GitHub the branches it created for the ticket, its branch and its spec branch, and no other. A branch the ticket started from, the base branch, and a branch that is not one of the ticket's recorded branches SHALL NOT be deleted. A branch that is gone already, or that GitHub refuses to delete, SHALL be said in `wozka watch` and SHALL NOT stop the end.

#### Scenario: After the merge
- **WHEN** ticket 12's pull request was merged and its branch `wozka/12-fix-cart` is still on GitHub
- **THEN** the branch is deleted

#### Scenario: Deleted by GitHub already
- **WHEN** the repo deletes merged branches by itself
- **THEN** the ticket ends, and `wozka watch` says that the branch was gone

#### Scenario: Escape: a branch the factory did not create
- **WHEN** a ticket's worktree started from an existing branch
- **THEN** that branch is not deleted at the end
- **AND** control: the branch of a ticket whose worktree the factory started from the base branch is deleted

#### Scenario: Protected
- **WHEN** GitHub refuses to delete the branch
- **THEN** the ticket ends, and `wozka watch` says that the branch stays and why

#### Scenario: The spec branch
- **WHEN** a story's code pull request was merged and its spec branch is still on GitHub
- **THEN** the spec branch is deleted too

#### Scenario: Escape: a spec branch the factory did not push
- **WHEN** the factory's first push to the spec branch was refused because GitHub had that branch already
- **THEN** that branch is not deleted at the end
- **AND** control: a spec branch the factory pushed first is deleted

## ADDED Requirements

### Requirement: An open spec pull request is closed at the end
At the end of a ticket for any reason, a spec pull request of the ticket that is still open SHALL get one comment that the ticket ended, and SHALL be closed without a merge. The comment SHALL be posted also when the ticket is paused, and SHALL NOT count against the limits.

#### Scenario: Closing the spec failed during the build
- **WHEN** the step that closes the spec pull request failed after the code pull request was opened, and the code pull request is then merged
- **THEN** the spec pull request gets the comment and is closed, and the ticket ends
