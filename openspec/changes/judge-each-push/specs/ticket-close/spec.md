# Spec Delta

## MODIFIED Requirements

### Requirement: A pull request ticket ends without a start over
A merge event, or a close event without a merge, of the pull request of a pull request ticket SHALL end the ticket in any stage from `triage` to `review`, with the parts of the end that apply: an active run cancelled, the sandboxes, the worktree with its local branch and Archon's folders removed, and the ticket in `ended` with its new events done in one transaction. No comment SHALL be posted, and the ticket SHALL NOT move to `questions`. A fix branch that the factory made for the ticket SHALL be deleted on GitHub, only while it is at the commit the factory pushed last; one that is gone, that holds other commits or that GitHub refuses to delete SHALL be said in `wozka watch` and SHALL NOT stop the end.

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

#### Scenario: The fix branch at the end
- **WHEN** pull request 51 was merged, and `wozka/pr-51-fix` is still on GitHub at the commit the factory pushed
- **THEN** `wozka/pr-51-fix` is deleted, and `wozka watch` says so

#### Scenario: Escape: commits of others on the fix branch
- **WHEN** a person pushed a commit to `wozka/pr-51-fix`, and pull request 51 is closed
- **THEN** the fix branch stays on GitHub, and `wozka watch` says that it holds commits the factory did not push
- **AND** control: without that commit, the fix branch is deleted

#### Scenario: Escape: a branch of that name the factory did not make
- **WHEN** GitHub had `wozka/pr-51-fix` before the factory ever pushed to it, and pull request 51 is merged
- **THEN** that branch is not deleted
