# Spec Delta

## MODIFIED Requirements

### Requirement: A failed run is told once
When a run for work of a routed ticket fails, or reaches its time limit, and the run is not a fix run (`review-fix` or `spec-fix`) and the ticket is still in `spec`, `spec-approval` or `build`, the factory SHALL post one comment on the issue, or for a pull request ticket on its pull request, that the work did not finish and that a comment from someone who can start work starts it again. The reason SHALL be shown in `wozka watch` only. Nothing SHALL be tried again by itself.

#### Scenario: The tests cannot be made to pass
- **WHEN** the agent step of a `bugfix` run fails
- **THEN** the issue gets the comment once, `wozka watch` says why, and no run starts until someone who can start work comments

#### Scenario: The time limit
- **WHEN** a run of `trivial` is ended by the time limit
- **THEN** the issue gets the same comment

#### Scenario: Stopped, not failed
- **WHEN** a run is ended because `wozka watch` was stopped
- **THEN** no comment is posted, and the run is continued at the next start

#### Scenario: After the pull request was opened
- **WHEN** the status move at `review` fails after the pull request was opened, and the ticket is in `review`
- **THEN** `wozka watch` says why, and no comment is posted on the issue

#### Scenario: A comment that cannot be posted
- **WHEN** GitHub refuses the comment, or the circuit breaker stops it
- **THEN** `wozka watch` says so, and the run stays failed

#### Scenario: A spec that cannot be validated
- **WHEN** the proposing step of a `story` run fails because its change does not validate
- **THEN** the issue gets the comment once, and no spec pull request is opened

#### Scenario: A build that fails
- **WHEN** the apply step of a `story-build` run fails, with the ticket in `build`
- **THEN** the issue gets the comment once

#### Scenario: A failed fix of red CI
- **WHEN** the agent step of a `pr-fix` run of Dependabot's pull request 51 fails
- **THEN** pull request 51 gets the comment once, and a comment from the developer starts `pr-fix` again

#### Scenario: A failed check
- **WHEN** a `pr-check` run reaches its time limit
- **THEN** its pull request gets the comment once, and no verdict is posted

