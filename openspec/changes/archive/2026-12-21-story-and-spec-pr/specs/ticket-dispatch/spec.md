# Spec Delta

## MODIFIED Requirements

### Requirement: Which events start runs
The factory SHALL start a run only for these: a trigger event of a ticket in `triage`; a comment event of a ticket in `triage` or `questions`; the chosen workflow of a ticket in `spec` whose event was routed and not yet run; a comment event of a ticket in `spec`, `spec-approval` or `build` whose latest run, not a fix run, failed, reached its time limit, or was refused because the repo has files that wait for the developer's approval; in `spec-approval`, a valid approval of the spec pull request, or else a review or comment event, as the spec approval says; a review or comment event of a ticket in `review`. A close of the issue of a ticket in `triage` or `questions` SHALL end the ticket. A merge event of its code pull request, or a close event of the issue, of a ticket in `spec`, `spec-approval`, `build` or `review` SHALL end it. A close event without a merge of its code pull request, of a ticket in `build` or `review`, or of its spec pull request, of a ticket in `spec-approval`, SHALL start it over, as the close stage says. Every other event SHALL stay new and start nothing, apart from the events of a spec pull request that the spec approval marks done.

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

### Requirement: A failed run of a routed ticket is said
When a run for work of a routed ticket fails or reaches its time limit, `wozka watch` SHALL print a line with the ticket, the workflow and the first line of the reason, and the factory SHALL tell the ticket as the work rules, or for a fix run the review loop or the spec approval, say. A run that succeeded without the ticket reaching `review`, or `spec-approval` for a run that opened a spec pull request or a run of `spec-fix`, SHALL be said in `wozka watch` too.

#### Scenario: A failure
- **WHEN** a `bugfix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `bugfix` and why

#### Scenario: No pull request
- **WHEN** a workflow of the developer's succeeds without opening a pull request
- **THEN** `wozka watch` says that the ticket did not reach review, and nothing is posted

#### Scenario: A fix run fails
- **WHEN** a `review-fix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `review-fix` and why, and the pull request gets the review loop's notice

#### Scenario: A spec run succeeds
- **WHEN** a `story` run of ticket 12 succeeds with its spec pull request open
- **THEN** `wozka watch` says that the spec waits for an approval, and does not say that the ticket did not reach review

#### Scenario: A spec fix fails
- **WHEN** a `spec-fix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `spec-fix` and why, and the spec pull request gets the spec approval's notice
