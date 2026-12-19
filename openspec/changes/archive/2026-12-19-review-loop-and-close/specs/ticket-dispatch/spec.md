# Spec Delta

## MODIFIED Requirements

### Requirement: Which events start runs
The factory SHALL start a run only for these: a trigger event of a ticket in `triage`; a comment event of a ticket in `triage` or `questions`; the chosen workflow of a ticket in `spec` whose event was routed and not yet run; a comment event of a ticket in `spec` or `build` whose latest run for work failed, reached its time limit, or was refused because the repo has files that wait for the developer's approval; a review or comment event of a ticket in `review`. A close of the issue of a ticket in `triage` or `questions` SHALL end the ticket. A merge event, or a close event of the issue, of a ticket in `spec`, `spec-approval`, `build` or `review` SHALL end it, and a close event of its pull request without a merge, of a ticket in `build` or `review`, SHALL start it over, as the close stage says. Every other event SHALL stay new and start nothing.

#### Scenario: A review before any pull request exists
- **WHEN** a ticket in `questions` gets an approval or review event
- **THEN** nothing starts, and the event stays new

#### Scenario: A comment after routing
- **WHEN** the developer comments on a ticket in `spec` whose run has not failed
- **THEN** no triage starts, and the event stays new for the review loop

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

### Requirement: A failed run of a routed ticket is said
When a run for work of a routed ticket fails or reaches its time limit, `wozka watch` SHALL print a line with the ticket, the workflow and the first line of the reason, and the factory SHALL tell the ticket as the work rules, or for a fix run the review loop, say. A run that succeeded without the ticket reaching `review` SHALL be said in `wozka watch` too.

#### Scenario: A failure
- **WHEN** a `bugfix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `bugfix` and why

#### Scenario: No pull request
- **WHEN** a workflow of the developer's succeeds without opening a pull request
- **THEN** `wozka watch` says that the ticket did not reach review, and nothing is posted

#### Scenario: A fix run fails
- **WHEN** a `review-fix` run of ticket 12 fails
- **THEN** `wozka watch` prints a line naming ticket 12, `review-fix` and why, and the pull request gets the review loop's notice
