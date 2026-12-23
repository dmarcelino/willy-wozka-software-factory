# Spec Delta

## MODIFIED Requirements

### Requirement: The fix workflow comes with the factory
The factory SHALL come with a workflow named `review-fix`, not tagged `ticket`, that a workflow of the developer's or an approved repo's with the same name replaces. It SHALL run, each after the one before: the host step `update`; an agent step; the host steps `commit`, `push`, `pull-request` for repos that miss one, and `reply`.

#### Scenario: Triage cannot choose it
- **WHEN** triage lists the workflows it may pick
- **THEN** `review-fix` is not among them

#### Scenario: Replaced
- **WHEN** the developer has `~/.wozka/workflows/review-fix.yaml`
- **THEN** fix runs use that workflow

### Requirement: A failed fix run is told once
When a run of `review-fix` fails or reaches its time limit, and the ticket is still in `review`, the factory SHALL post one comment on the ticket's pull request, and when it has several on the one whose event started the run or else the oldest open one, that the changes for the review did not finish, and that a review or a comment from someone who can start work starts them again. The reason SHALL be shown in `wozka watch` only. Nothing SHALL be tried again by itself.

#### Scenario: The tests cannot be made to pass
- **WHEN** the agent step of a fix run fails
- **THEN** the pull request gets the comment once, `wozka watch` says why, and no run starts until a review or a comment comes

#### Scenario: The next review
- **WHEN** a colleague with write access then submits a review
- **THEN** a run of `review-fix` starts for it

#### Scenario: A comment that cannot be posted
- **WHEN** GitHub refuses the comment
- **THEN** `wozka watch` says so, and the comment is tried again at the next pass

#### Scenario: Several pull requests
- **WHEN** a review on `acme/platform-api#7` started a fix run that fails, and the superproject's pull request is open too
- **THEN** only `acme/platform-api#7` gets the comment
