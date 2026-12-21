# Spec Delta

## MODIFIED Requirements

### Requirement: The stage moves to build at started
The host step that moves the status at `started` SHALL move the ticket from `spec` or `spec-approval` to `build`, also when no Project's Status was moved. A ticket in any other stage SHALL stay where it is.

#### Scenario: No Project
- **WHEN** a `bugfix` run calls the status step at `started` for an issue on no Project
- **THEN** the step succeeds with `nothing`, and the ticket is in `build`

#### Scenario: Called again
- **WHEN** a run that is started again calls it for a ticket in `build`
- **THEN** the ticket stays in `build`

#### Scenario: After the approval
- **WHEN** a `story-build` run calls it for a ticket in `spec-approval`
- **THEN** the ticket is in `build`

### Requirement: A failed run is told once
When a run for work of a routed ticket fails, or reaches its time limit, and the run is not a fix run (`review-fix` or `spec-fix`) and the ticket is still in `spec`, `spec-approval` or `build`, the factory SHALL post one comment on the issue that the work did not finish and that a comment from someone who can start work starts it again. The reason SHALL be shown in `wozka watch` only. Nothing SHALL be tried again by itself.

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

### Requirement: A run refused for files that wait for approval is told
When a run for work of a routed ticket is refused because the repo has files that the developer has not approved, and the ticket is still in `spec`, `spec-approval` or `build`, the factory SHALL post one comment on the issue that the factory waits for the developer's approval and that a comment from someone who can start work then starts it again, and `wozka watch` SHALL say that files wait for approval, with the command that approves them. Nothing SHALL be tried again by itself.

#### Scenario: The base branch brings unapproved content during the work
- **WHEN** the step `update` of a `bugfix` run merges `.archon/` content that the developer has not approved
- **THEN** the issue gets the comment once, `wozka watch` names the command that approves it, and no run starts until someone who can start work comments

### Requirement: A comment starts the work again
A comment from someone who can start work on a ticket in `spec`, `spec-approval` or `build`, whose latest run is not a fix run and failed, reached its time limit, or was refused for files that wait for approval, SHALL start the workflow of that run again, in the same worktree, for that comment. Several waiting comments SHALL start one run.

#### Scenario: Tried again
- **WHEN** the developer comments "try again" on ticket 12 after its `bugfix` run failed
- **THEN** a run of `bugfix` starts for that comment, with the commits of the failed run still on the branch

#### Scenario: A comment of someone else
- **WHEN** someone who cannot start work comments on that ticket
- **THEN** nothing starts

#### Scenario: Two comments
- **WHEN** two comments of the developer wait on a ticket whose run failed
- **THEN** one run starts, and both events are done

#### Scenario: A failed build
- **WHEN** the developer comments on ticket 12 after its `story-build` run failed in `build`
- **THEN** a run of `story-build` starts for that comment, not `story`

## ADDED Requirements

### Requirement: The agent reads which spec it works on
Before each run of `story-build` or `spec-fix`, while the ticket's sandbox is stopped, the factory SHALL write `.wozka/in/spec.json` in the worktree, beside `ticket.json`, without following a link: the spec pull request, the name of the ticket's OpenSpec change, and the commit last pushed to the spec branch, all from its own records and git, never from a file of the agent.

#### Scenario: What the build's agent finds
- **WHEN** a run of `story-build` starts for ticket 12
- **THEN** `.wozka/in/spec.json` names spec pull request 40, the change `add-order-export` and the approved commit

#### Scenario: Escape: a link in the place of the file
- **WHEN** an earlier step replaced `.wozka/in/spec.json` with a link to a file of the developer's
- **THEN** the developer's file is unchanged, and `.wozka/in/spec.json` is a plain file
- **AND** control: a writer that follows links changes the developer's file
