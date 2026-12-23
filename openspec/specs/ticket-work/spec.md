# ticket-work Specification

## Purpose
The work on a routed ticket: what its agent reads, how the ticket's stage follows the work, how a failed run is told on the ticket, and how a comment starts the work again.

## Requirements

### Requirement: The agent reads the vouched ticket
Before each run for work, while the ticket's sandbox is stopped, the factory SHALL write the ticket into `.wozka/in/ticket.json` in its worktree: the vouched part of its record only, with the same marks and size caps as triage, and the workflow triage chose and how. Anything else in `.wozka/in/` SHALL be removed first.

#### Scenario: What the agent finds
- **WHEN** a run of `bugfix` starts for ticket 12
- **THEN** `.wozka/in/ticket.json` holds issue 12's title, text and comments as last vouched, and that `bugfix` was chosen and by what

#### Scenario: Escape: a held-back comment
- **WHEN** someone who cannot start work commented after the last vouched record
- **THEN** the comment's text is not in `.wozka/in/ticket.json`, and only how many items are held back is
- **AND** control: once someone who can start work comments after it, the next run's input holds it

#### Scenario: Escape: an edit of the issue
- **WHEN** someone who cannot start work changed the issue's text after the last vouched record
- **THEN** the input holds the text as vouched
- **AND** control: once someone who can start work comments, the next run's input holds the new text

#### Scenario: Left from an earlier run
- **WHEN** an earlier run left a file in `.wozka/in/`
- **THEN** it is gone when the next run's agent starts

### Requirement: The factory writes its input only inside the worktree
The factory SHALL write `.wozka/in/` and every file in it without following a link, and SHALL NOT write, change or delete anything outside the worktree when an agent replaced `.wozka`, `.wozka/in` or a file in it with a link.

#### Scenario: Escape: a link in the place of the input folder
- **WHEN** an earlier step replaced `.wozka/in` with a link to a folder of the developer's
- **THEN** the next run writes its input into a real `.wozka/in/` folder in the worktree, and the developer's folder is unchanged
- **AND** control: a writer that follows links puts `ticket.json` into the developer's folder

#### Scenario: Escape: a link in the place of a file
- **WHEN** an earlier step replaced `.wozka/in/change.diff` with a link to a file of the developer's, and `update` runs
- **THEN** the developer's file is unchanged, and `.wozka/in/change.diff` is a plain file with the change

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

### Requirement: The stage moves to review with the pull request
Opening the ticket's pull request, or finding the one that is open for its branch, SHALL move the ticket from `build` to `review` in the same transaction that records the pull request, unless the pull request is a draft. For a ticket with several repos, the last pull request of the step SHALL move it.

#### Scenario: Ready for review
- **WHEN** a `bugfix` run opens its pull request
- **THEN** the ticket is in `review`, and the pull request is recorded as a thread of the ticket

#### Scenario: A draft
- **WHEN** a workflow opens the ticket's pull request as a draft
- **THEN** the ticket stays in `build`

#### Scenario: Several pull requests
- **WHEN** a `bugfix` run changed two repos, and the second pull request cannot be opened
- **THEN** the step fails, the first is recorded, and the ticket stays in `build`
- **AND** a comment from the developer starts the work again, which finds the first and opens the second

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

### Requirement: The agent reads which spec it works on
Before each run of `story-build` or `spec-fix`, while the ticket's sandbox is stopped, the factory SHALL write `.wozka/in/spec.json` in the worktree, beside `ticket.json`, without following a link: the spec pull request, the name of the ticket's OpenSpec change, and the commit last pushed to the spec branch, all from its own records and git, never from a file of the agent.

#### Scenario: What the build's agent finds
- **WHEN** a run of `story-build` starts for ticket 12
- **THEN** `.wozka/in/spec.json` names spec pull request 40, the change `add-order-export` and the approved commit

#### Scenario: Escape: a link in the place of the file
- **WHEN** an earlier step replaced `.wozka/in/spec.json` with a link to a file of the developer's
- **THEN** the developer's file is unchanged, and `.wozka/in/spec.json` is a plain file
- **AND** control: a writer that follows links changes the developer's file

### Requirement: The ticket of a developer's spec
Before each run of a developer's spec, the factory SHALL write `.wozka/in/ticket.json` from the spec pull request's vouched record, with the same marks and caps as for an issue. For a terminal spec it SHALL write no `ticket.json`, and SHALL remove one left in `.wozka/in/`.

#### Scenario: From a spec pull request
- **WHEN** a run of `story-build` starts for spec pull request 57
- **THEN** `.wozka/in/ticket.json` holds pull request 57's title, text and comments as last vouched

#### Scenario: Escape: a ticket file left in the worktree
- **WHEN** a file `.wozka/in/ticket.json` was written in the worktree of `spec-export-orders` before its handoff
- **THEN** it is gone when the agent of `story-build` starts
- **AND** control: a run of spec pull request 57 finds the factory's `ticket.json`

### Requirement: The spec input of a developer's spec
For a developer's spec, `.wozka/in/spec.json` SHALL name the change and the commit taken from the developer, from the factory's records and git, the spec pull request when there is one, and that the spec was written by the developer.

#### Scenario: From the terminal
- **WHEN** a run of `story-build` starts for `spec-export-orders`
- **THEN** `.wozka/in/spec.json` names `export-orders`, the handoff's commit and no pull request

### Requirement: A failed build of a developer's spec is told
When a run of a developer's spec fails or reaches its time limit before its code pull request exists, the factory SHALL post one comment on the spec pull request, or for a terminal spec say it in `wozka watch` only, with how to start it again: a comment from someone who can start work on GitHub, or `wozka spec hand-off` again from the terminal. Nothing SHALL be tried again by itself.

#### Scenario: On GitHub
- **WHEN** the apply step of the `story-build` run of spec pull request 57 fails
- **THEN** pull request 57 gets the comment once, and a comment from the developer starts `story-build` again in the same worktree

#### Scenario: From the terminal
- **WHEN** the apply step of the `story-build` run of `spec-export-orders` fails
- **THEN** nothing is posted on GitHub, `wozka watch` says why and that `wozka spec hand-off export-orders` starts it again
