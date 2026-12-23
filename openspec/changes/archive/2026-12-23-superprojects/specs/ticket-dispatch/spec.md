# Spec Delta

## MODIFIED Requirements

### Requirement: Which events start runs
The factory SHALL start a run only for these: a trigger event of a ticket in `triage`; a comment event of a ticket in `triage` or `questions`; the chosen workflow of a ticket in `spec` whose event was routed and not yet run; a comment event of a ticket in `spec`, `spec-approval` or `build` whose latest run, not a fix run, failed, reached its time limit, or was refused because the repo has files that wait for the developer's approval; in `spec-approval`, a valid approval of the spec pull request, or else a review or comment event, as the spec approval says; a review or comment event of a ticket in `review`; for a pull request ticket, its trigger in `triage` once its CI no longer waits, as the pull request tickets say; for a developer's spec on GitHub, its trigger, or a comment after a failed check, in `triage`, once its check passes; for a terminal spec, its `handed-over` event in `spec`; for a developer's spec in `spec` or `build` whose latest run failed, a comment event, or for a terminal spec a new `handed-over` event, which starts `story-build` again. A close of the issue of a ticket in `triage` or `questions` SHALL end the ticket. A merge event of its code pull request, or a close event of the issue, of a ticket in `spec`, `spec-approval`, `build` or `review` SHALL end it. A close event without a merge of its code pull request, of a ticket in `build` or `review`, or of its spec pull request, of a ticket in `spec-approval`, SHALL start it over, as the close stage says. For a ticket with several repos, a merge or a close of one of its code pull requests SHALL do so only when no other is open, and a merge only when none is still to be opened, as the pull requests of a superproject say. A merge or a close of the pull request of a pull request ticket SHALL end it in any stage, and SHALL NOT start it over. A merge or a close of the spec pull request of a developer's spec before its code pull request exists, and a merge or a close of its code pull request, SHALL end it, and SHALL NOT start it over. Every other event SHALL stay new and start nothing, apart from the events of a spec pull request that the spec approval marks done.

#### Scenario: A review before any pull request exists
- **WHEN** a ticket in `questions` gets an approval or review event
- **THEN** nothing starts, and the event stays new

#### Scenario: A comment after routing
- **WHEN** the developer comments on a ticket in `spec` whose run has not failed
- **THEN** no triage starts, and the event stays new for the review loop or the spec approval

#### Scenario: A comment after a failed run
- **WHEN** the developer comments on a ticket in `build` whose `bugfix` run failed
- **THEN** a run of `bugfix` starts for that comment

#### Scenario: A comment after the approval
- **WHEN** the developer approves the files that a `bugfix` run of a ticket in `build` was refused for, and then comments
- **THEN** a run of `bugfix` starts for that comment

#### Scenario: A comment during the work
- **WHEN** the developer comments on a ticket in `build` while its run is active
- **THEN** nothing more starts, and the event stays new

#### Scenario: A review in review
- **WHEN** a colleague with write access submits a review on the pull request of a ticket in `review`
- **THEN** a run of `review-fix` starts for that review

#### Scenario: A merge
- **WHEN** the pull request of a ticket in `review` is merged
- **THEN** no run starts, and the ticket ends

#### Scenario: A pull request closed without a merge
- **WHEN** the pull request of a ticket in `review` is closed without a merge
- **THEN** no run starts, and the ticket moves to `questions`

#### Scenario: An approval of the spec
- **WHEN** the developer adds the approval label to the spec pull request of a ticket in `spec-approval`, for the commit the factory pushed
- **THEN** a run of `story-build` starts for that approval

#### Scenario: A comment on the spec
- **WHEN** the developer comments on the spec pull request of a ticket in `spec-approval`
- **THEN** a run of `spec-fix` starts for that comment

#### Scenario: A failed build that did not reach build
- **WHEN** a `story-build` run failed at its first step, with the ticket still in `spec-approval`, and the developer comments
- **THEN** a run of `story-build` starts for that comment, not `spec-fix`

#### Scenario: A spec pull request closed without a merge
- **WHEN** the spec pull request of a ticket in `spec-approval` is closed without a merge
- **THEN** no run starts, and the ticket moves to `questions`

#### Scenario: An approval in review
- **WHEN** an approval event of a ticket's closed spec pull request is read while the ticket is in `review`
- **THEN** nothing starts, and the event is done

#### Scenario: A pull request with red CI
- **WHEN** the developer triggers a pull request the factory did not open, and a check of its head commit failed
- **THEN** a run of `pr-fix` starts for the trigger, without a triage

#### Scenario: A pull request whose CI runs
- **WHEN** the developer triggers a pull request whose checks are still running
- **THEN** nothing starts, and the trigger stays new

#### Scenario: A pull request closed
- **WHEN** the pull request of a pull request ticket in `review` is closed without a merge
- **THEN** no run starts, and the ticket ends

#### Scenario: A developer's spec
- **WHEN** the developer triggers a pull request that adds only `openspec/changes/export-orders/`, and its check passes
- **THEN** a run of `story-build` starts for the trigger, without a triage, a spec run or an approval

#### Scenario: A developer's spec that fails its check
- **WHEN** the check of a triggered spec pull request fails
- **THEN** nothing starts, the trigger is done, and the ticket stays in `triage`

#### Scenario: A spec handed over from the terminal
- **WHEN** `wozka spec hand-off export-orders` recorded its event
- **THEN** a run of `story-build` starts for it

#### Scenario: A spec handed over again after a failed build
- **WHEN** the `story-build` run of `spec-export-orders` failed, and the developer runs `wozka spec hand-off export-orders` again
- **THEN** a run of `story-build` starts for the new event

#### Scenario: A developer's spec closed before its code
- **WHEN** the spec pull request of a developer's spec in `build` is closed without a merge, and no code pull request exists
- **THEN** no run starts, the active run is cancelled, and the ticket ends

#### Scenario: A developer's spec closed by the factory
- **WHEN** `close-spec` closed the spec pull request of a developer's spec after opening its code pull request
- **THEN** that close starts nothing and ends nothing, and the event is done

#### Scenario: One of several merged
- **WHEN** one of two open pull requests of a ticket in `review` is merged
- **THEN** no run starts, and the ticket stays in `review`
