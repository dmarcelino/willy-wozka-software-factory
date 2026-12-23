# ticket-close Specification

## Purpose

The end of a ticket on a merge or a close of its issue, the start over of a ticket whose pull request was closed without a merge, and how the factory removes what it made for the ticket on GitHub and on the machine.

## Requirements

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

### Requirement: The issue is told of a pull request closed without a merge
When a ticket starts over, the factory SHALL post one comment on the ticket's issue that links the pull request that was closed, says that it was closed without a merge, and says that a comment asks the factory for a change.

#### Scenario: The comment
- **WHEN** ticket 12's pull request 34 is closed without a merge
- **THEN** issue 12 gets one comment with the link to pull request 34, and a repeat of the start over after a kill posts no second one

#### Scenario: The spec pull request
- **WHEN** ticket 12's spec pull request 40 is closed without a merge in `spec-approval`
- **THEN** issue 12 gets one comment with the link to pull request 40

### Requirement: A close comes first
For a ticket with a merge or close event that is new, the factory SHALL end the ticket, or start it over, before it continues a run that waits, starts a fix run, starts the work again or posts a failure notice.

#### Scenario: A run that waits
- **WHEN** a run of ticket 12 was stopped with `wozka watch`, and its issue is closed before the next start
- **THEN** at the next start the ticket ends, and the run is not continued

#### Scenario: A review and a merge in one pass
- **WHEN** a review and the merge of ticket 12's pull request are recorded in the same pass
- **THEN** the ticket ends, and no fix run starts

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

### Requirement: What the factory made on the machine is removed
At the end of a ticket, and when it starts over, the factory SHALL remove its work and triage sandboxes, its worktree with its local branch and whatever was not pushed, and Archon's project folders of the ticket's worktree and triage copy. It SHALL keep the ticket's records in the state store and the ticket's folder with its vouched record.

#### Scenario: After the merge
- **WHEN** ticket 12 ends
- **THEN** its sandbox, its worktree, its local branch and Archon's folder of its worktree are gone, and `wozka watch` no longer lists anything of it

#### Scenario: Kept
- **WHEN** ticket 12 has ended
- **THEN** its runs and events are still in the state store, and its vouched record is still in its folder

### Requirement: Archon's folders are removed without following a link
The factory SHALL remove Archon's project folders of a ticket without following a link in them or in their place, and SHALL remove nothing outside Archon's folder of projects.

#### Scenario: Escape: a link in the place of a project folder
- **WHEN** Archon's project folder of ticket 12 was replaced by a link to a folder of the developer's
- **THEN** the link is removed, and the developer's folder is unchanged
- **AND** control: a removal that follows links empties the developer's folder

### Requirement: The end can be repeated
Each part of the end, and of a start over, SHALL be done again without harm when the factory is killed during it, and the next pass SHALL finish it. A call to GitHub that fails without an answer SHALL leave the ticket where it is, and SHALL be tried again at the next pass.

#### Scenario: Killed after the worktree was removed
- **WHEN** the factory is killed after removing ticket 12's worktree and before the ticket moved to `ended`
- **THEN** the next pass ends the ticket, and no error is said for the worktree that is gone

#### Scenario: GitHub does not answer
- **WHEN** GitHub does not answer the call that deletes the branch
- **THEN** the ticket stays where it is, and the next pass tries the end again

### Requirement: Events of an ended ticket start nothing
No event of a ticket in `ended` SHALL start a run, and a ticket SHALL NOT be triggered again.

#### Scenario: A comment after the merge
- **WHEN** the developer comments on the merged pull request of ticket 12
- **THEN** nothing starts

### Requirement: An open spec pull request is closed at the end
At the end of a ticket for any reason, a spec pull request of the ticket that is still open SHALL get one comment that the ticket ended, and SHALL be closed without a merge. The comment SHALL be posted also when the ticket is paused, and SHALL NOT count against the limits.

#### Scenario: Closing the spec failed during the build
- **WHEN** the step that closes the spec pull request failed after the code pull request was opened, and the code pull request is then merged
- **THEN** the spec pull request gets the comment and is closed, and the ticket ends

### Requirement: A pull request ticket ends without a start over
A merge event, or a close event without a merge, of the pull request of a pull request ticket SHALL end the ticket in any stage from `triage` to `review`, with the parts of the end that apply: an active run cancelled, the sandboxes, the worktree with its local branch and Archon's folders removed, and the ticket in `ended` with its new events done in one transaction. No comment SHALL be posted, and the ticket SHALL NOT move to `questions`.

#### Scenario: Closed after a verdict
- **WHEN** a person closes pull request 51 without a merge while its ticket is in `review`
- **THEN** the ticket ends, no comment is posted, and `wozka watch` says that it was closed and what was removed

#### Scenario: Merged during a fix run
- **WHEN** pull request 51 is merged while a run of `pr-fix` is active
- **THEN** the run is cancelled, and the ticket ends once it has ended

#### Scenario: Escape: the pull request's branch
- **WHEN** Dependabot's pull request 51 was merged and its branch is still on GitHub
- **THEN** the factory does not delete that branch
- **AND** control: the branch `wozka/12-fix-cart` of a ticket whose worktree the factory started from the base branch is deleted after its merge

### Requirement: A developer's spec ends without a start over
A merge or a close of the spec pull request of a developer's spec before its code pull request exists, and a merge or a close of its code pull request, SHALL end the ticket in any stage, with the parts of the end that apply: an active run cancelled, the factory's own branch deleted, the sandbox, the worktree with its local branch and Archon's folders removed. The ticket SHALL NOT move to `questions`.

#### Scenario: Spec pull request closed during the build
- **WHEN** a person closes spec pull request 57 while its `story-build` run is active and before the code pull request exists
- **THEN** the run is cancelled, the ticket ends, and `wozka watch` says why and what was removed

#### Scenario: Code pull request merged
- **WHEN** code pull request 61 of spec pull request 57 is merged
- **THEN** the ticket ends, and `wozka/57-export-orders` is deleted

#### Scenario: Code pull request closed without a merge
- **WHEN** code pull request 61 is closed without a merge
- **THEN** the ticket ends, does not move to `questions`, and `wozka watch` says that the spec stays in the closed pull requests

#### Scenario: Escape: the developer's spec branch
- **WHEN** the ticket of spec pull request 57, whose branch is `ana/export-orders`, ends
- **THEN** `ana/export-orders` is not deleted
- **AND** control: the factory's `wozka/57-export-orders` is deleted

### Requirement: The spec pull request's events after the code
Once the code pull request of a developer's spec exists, the events of its spec pull request SHALL be done and start nothing, the close that `close-spec` made among them.

#### Scenario: A comment on the closed spec
- **WHEN** the developer comments on closed spec pull request 57 after code pull request 61 was opened
- **THEN** nothing starts, and the event is done

### Requirement: A spec branch with commits of others is kept
The factory SHALL delete its spec branch at the end or at a start over only while the branch's head on GitHub is a commit that the factory pushed or took. Otherwise it SHALL leave the branch and say so in `wozka watch`.

#### Scenario: Escape: commits the factory did not take
- **WHEN** a person pushed a commit that changes `src/orders.ts` to `wozka/12-export-orders-spec`, and ticket 12 ends
- **THEN** that branch is not deleted, and `wozka watch` says that it holds commits the factory did not take
- **AND** control: a spec branch whose head the factory pushed is deleted

#### Scenario: A taken commit
- **WHEN** the spec branch's head is a person's commit that the factory took
- **THEN** the branch is deleted at the end

### Requirement: A Jira ticket ends as a GitHub ticket does
What this specification says of the ticket's issue SHALL hold for a Jira issue, with "closed" meaning a move to the category "Done". The merge of the code pull request SHALL end the ticket and SHALL NOT move the Jira issue.

#### Scenario: Merged
- **WHEN** a person merges the pull request of `PLAT-7`
- **THEN** the ticket ends, its worktree, sandbox and branch are removed, and the issue stays in the status it had

#### Scenario: Done with an open pull request
- **WHEN** a person moves `PLAT-7` to "Done" while its pull request is open
- **THEN** the pull request gets the comment and is closed, and the ticket ends

#### Scenario: A pull request closed without a merge
- **WHEN** the pull request of `PLAT-7` is closed without a merge
- **THEN** `PLAT-7` gets one comment with the link to it, and the ticket is in `questions`

### Requirement: A ticket that starts over chooses its repo again
When a Jira ticket of a project with several repos starts over, the factory SHALL forget which repo was chosen, in the same transaction that moves it to `questions`, once its branches are deleted and its worktree is removed.

#### Scenario: The wrong repo
- **WHEN** the pull request of `SHOP-4` in `github.com/acme/app` is closed without a merge, and the developer comments that it belongs in the API
- **THEN** triage reads both repos again and can choose `github.com/acme/api`
