# review-loop Specification

## Purpose

The review loop of a ticket whose pull request is open: which reviews and comments start a fix run, what the run does and reads, how it answers each review comment, and what happens when it fails.

## Requirements

### Requirement: Reviews and comments in review start a fix run
When a ticket is in `review` and no run of it is active, a review event or a comment event of the ticket SHALL start a run of the workflow `review-fix` for the newest of them. The others waiting SHALL be done with it. A comment event counts on the ticket's issue and on its pull requests. On a pull request ticket whose pull request the factory did not open, only reviews and comments of people who can start work SHALL start it, and for a fork's pull request none SHALL: it gets one comment that the factory cannot push to a fork.

#### Scenario: A review with comments
- **WHEN** a colleague with write access submits a review with three comments on ticket 12's pull request
- **THEN** one run of `review-fix` starts for that review

#### Scenario: A comment on the issue
- **WHEN** the developer comments on issue 12 while the ticket is in `review`
- **THEN** a run of `review-fix` starts for that comment

#### Scenario: Several waiting
- **WHEN** two reviews and a comment wait on a ticket in `review`
- **THEN** one run starts for the newest, and all three events are done

#### Scenario: During a fix run
- **WHEN** a review is submitted while a run of `review-fix` is active for the ticket
- **THEN** it stays new, and starts the next run after that one ended

#### Scenario: Someone who cannot start work comments
- **WHEN** a person who is not on the list comments on the pull request
- **THEN** nothing starts, and the comment is held back

#### Scenario: Escape: a colleague's review of a handed-over pull request
- **WHEN** a colleague with write access who is not on the list submits a review on Dependabot's pull request 51, whose ticket is in `review`
- **THEN** nothing starts, and the review is done
- **AND** control: the same review on the factory's own pull request of issue 12 starts `review-fix`

#### Scenario: The developer after a verdict
- **WHEN** the developer comments "fix what you found" on pull request 51 after its verdict
- **THEN** a run of `review-fix` starts on the branch of pull request 51

#### Scenario: A fork
- **WHEN** the developer comments on a fork's pull request whose ticket is in `review`
- **THEN** no run starts, and the pull request gets one comment that the factory cannot push to a fork

### Requirement: Comments from before the pull request are answered
Comment events of a ticket recorded while it was in `spec` or `build`, that no run started or was done with, SHALL stay new and start the first fix run once the ticket is in `review`.

#### Scenario: A comment during the work
- **WHEN** the developer commented on issue 12 while its `bugfix` run was active, and the run opened the pull request
- **THEN** a run of `review-fix` starts for that comment

### Requirement: Approvals in review start nothing
An approval event of a ticket in `review` SHALL start nothing and SHALL be done.

#### Scenario: The approval label on the code pull request
- **WHEN** the developer adds the approval label to ticket 12's pull request while it is in `review`
- **THEN** no run starts, and the event is done

### Requirement: The fix workflow comes with the factory
The factory SHALL come with a workflow named `review-fix`, not tagged `ticket`, that a workflow of the developer's or an approved repo's with the same name replaces. It SHALL run, each after the one before: the host step `update`; an agent step; the host steps `commit`, `push`, `pull-request` for repos that miss one, and `reply`.

#### Scenario: Triage cannot choose it
- **WHEN** triage lists the workflows it may pick
- **THEN** `review-fix` is not among them

#### Scenario: Replaced
- **WHEN** the developer has `~/.wozka/workflows/review-fix.yaml`
- **THEN** fix runs use that workflow

### Requirement: Each fix run merges the base branch first
A fix run SHALL merge the latest commit of the ticket's base branch into its branch before its agent step, and SHALL leave a conflict for the agent as the work runs do. Nothing SHALL merge the base branch between fix runs. On a pull request ticket, the fix run SHALL merge the base branch only when its branch conflicts with it, as the update step says.

#### Scenario: The base branch moved
- **WHEN** commits were added to the base branch after the pull request was opened, and a review starts a fix run
- **THEN** the run merges them before its agent starts, and pushes the merge commit

#### Scenario: A conflict
- **WHEN** the merge in a fix run conflicts
- **THEN** the agent finds `.wozka/in/conflict.json`, and the commit after it is the merge commit

#### Scenario: Nothing asked
- **WHEN** the base branch moves while the ticket is in `review` and nobody reviews or comments
- **THEN** no run starts

#### Scenario: A pull request behind its base
- **WHEN** a review starts a fix run of Dependabot's pull request 51, whose branch is behind the base branch without a conflict
- **THEN** the run merges nothing, and the pushed commits hold no merge commit

### Requirement: The fix agent reads the review as vouched
Before a fix run, while the ticket's sandbox is stopped, the factory SHALL write `.wozka/in/ticket.json` as for a run for work, and `.wozka/in/review.json` with the vouched reviews of the ticket's pull requests and their review comments, the vouched comments, and which of them started the run or were done with it.

#### Scenario: What the agent finds
- **WHEN** a review with two comments starts a fix run
- **THEN** `.wozka/in/review.json` holds the review's text and both comments, each with its id, file, line, author and text, marked as what started the run

#### Scenario: Escape: a review comment of someone who cannot review
- **WHEN** a person with read access added a review comment to the pull request after the last vouched record
- **THEN** its text is not in `.wozka/in/review.json`, and only how many items are held back is
- **AND** control: a review comment of a colleague with write access is in it

### Requirement: The agent answers every comment
The command of the fix agent SHALL ask it to answer each review comment and each plain comment it was given: with what it changed, or with why it did not change anything, which it may do. It SHALL run the relevant tests on the merged files, and write its replies to `.wozka/out/replies.json`.

#### Scenario: A comment declined
- **WHEN** a review comment asks for a change that the ticket does not ask for
- **THEN** the agent may leave the code as it is, and its reply in that comment's thread says why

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

### Requirement: No cap on review rounds
The factory SHALL start a fix run for each review or comment that the rules above allow, with no limit of its own on the number of rounds. The circuit breaker's limits SHALL apply to fix runs and their replies as to any run and comment.

#### Scenario: A long review
- **WHEN** a pull request gets its sixth review in a day, with the default limits
- **THEN** a sixth fix run starts

#### Scenario: A loop
- **WHEN** fix runs of a ticket would make more runs within an hour than the limits allow
- **THEN** the ticket is paused, as the circuit breaker says

### Requirement: A draft marked ready moves the ticket to review
When a person marks a ticket's draft pull request ready for review on GitHub, a ticket in `build` SHALL move to `review`, and no run SHALL start for that event.

#### Scenario: Marked ready
- **WHEN** a workflow opened ticket 12's pull request as a draft, and the developer marks it ready for review
- **THEN** the ticket is in `review`, and its next review starts a fix run

#### Scenario: Back to a draft
- **WHEN** a person converts the pull request of a ticket in `review` back to a draft
- **THEN** the ticket stays in `review`
