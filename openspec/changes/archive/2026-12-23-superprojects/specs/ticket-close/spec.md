# Spec Delta

## MODIFIED Requirements

### Requirement: A merge or a close of the issue ends the ticket
A merge event of a ticket's code pull request, or a close event of the ticket's issue, SHALL end the ticket when it is in `spec`, `spec-approval`, `build` or `review`. A merge of its spec pull request SHALL NOT end it, and neither SHALL a merge of one of several code pull requests while another is open, or while the ticket is in `build` and another of its repos has a change for which no pull request was opened. The ticket SHALL move to `ended`, and its events that are still new SHALL be done, in one transaction, once the parts of the end below are done.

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

#### Scenario: One of several
- **WHEN** a person merges the first of ticket 12's two pull requests
- **THEN** the ticket does not end

### Requirement: A pull request closed without a merge starts the ticket over
A close event without a merge of a ticket's code pull request, when the ticket is in `build` or `review`, or of its spec pull request, when the ticket is in `spec-approval`, SHALL NOT end the ticket. When the ticket has several code pull requests, this SHALL hold once all are closed and none was merged. The factory SHALL delete the ticket's branches on GitHub and remove what it made on the machine, as at the end of a ticket, and move the ticket to `questions`, with the close event and the events recorded before it done, in one transaction. A comment event recorded after the close SHALL stay new.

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

### Requirement: An active run is cancelled
When a merge or close event of a ticket is new and a run of the ticket is active, and the event is not the merge of one of several pull requests while another is open, the factory SHALL cancel that run, and end the ticket, or start it over, once the run has ended.

#### Scenario: Closed during a fix run
- **WHEN** a person closes issue 12 while a run of `review-fix` of the ticket is active
- **THEN** the run is cancelled, no further step of it runs, and the ticket then ends

#### Scenario: The pull request closed during a fix run
- **WHEN** a person closes ticket 12's pull request without a merge while a run of `review-fix` is active
- **THEN** the run is cancelled, and the ticket then starts over

#### Scenario: One of several merged
- **WHEN** one of two pull requests of ticket 12 is merged while a fix run is active
- **THEN** the run goes on

### Requirement: The ticket's branch is deleted on GitHub
At the end of a ticket, and when it starts over, the factory SHALL delete on GitHub the branches it created for the ticket, its branch in each of its repos and its spec branch, and no other. A branch the ticket started from, the base branch, and a branch that is not one of the ticket's recorded branches SHALL NOT be deleted. A branch that is gone already, or that GitHub refuses to delete, SHALL be said in `wozka watch` and SHALL NOT stop the end.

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

#### Scenario: Several repos
- **WHEN** ticket 12 of a superproject ends, and its branch is in two repos on GitHub
- **THEN** both are deleted, and a refusal of one does not keep the other
