# ticket-dispatch Specification

## Purpose
Turns the events the poller recorded into runs: which event of which ticket starts which run, in which order, and what happens to events that no piece acts on yet.

## Requirements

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

### Requirement: Order and fairness
Events SHALL be taken per ticket, oldest ticket first. A ticket SHALL have at most one run at a time. When the engine answers that the machine is full or the ticket is paused, the event SHALL stay new and be tried at a later pass.

#### Scenario: More tickets than places
- **WHEN** `parallel` is 2 and three tickets are triggered in one pass
- **THEN** the two oldest start, and the third starts at a pass after one of them ended

#### Scenario: A paused ticket
- **WHEN** a ticket is paused by the circuit breaker
- **THEN** its events stay new, and start once `wozka resume` ended the pause

### Requirement: Refusals before the admission are said and tried again
When the engine refuses a start before the admission, the event SHALL stay new, `wozka watch` SHALL name the ticket and the message once per message, and the start SHALL be tried again at a later pass.

#### Scenario: A token that expired
- **WHEN** the repo's token is refused at the start of a triage
- **THEN** `wozka watch` says so once with what to do, and the triage starts at a pass after the token works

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

### Requirement: Held runs wait without being tried
While the budget holds runs, the factory SHALL start none, and SHALL still do what needs no run, such as ending a ticket whose issue was closed. For a start that is held it SHALL NOT read a pull request's CI on GitHub. A run that waits for a limit of its own SHALL hold only its ticket.

#### Scenario: A close while runs are held
- **WHEN** the budget holds runs, and the pull request of ticket 12 is merged
- **THEN** ticket 12 ends at the next pass

#### Scenario: Ready after the reset
- **WHEN** three tickets were triggered while runs were held, and the limit has reset
- **THEN** they start at the next pass, oldest first, as many as `parallel` allows

#### Scenario: One ticket waits
- **WHEN** only the run of ticket 12 waits, for 15 minutes, and ticket 13 is triggered
- **THEN** ticket 13 starts at the next pass

### Requirement: A ticket with an unconfirmed text starts nothing
While the record of a ticket waits for a confirmation of its text, the factory SHALL start no run for it, triage included, and SHALL read no CI for it. Its events SHALL stay new. A close or a merge SHALL still end the ticket.

#### Scenario: Escape: an issue rewritten over the weekend
- **WHEN** the developer labels an outsider's issue and assigns it, the outsider rewrites its text while `wozka watch` is not running, and `wozka watch` is started two days later
- **THEN** no run starts, and no input for an agent holds the rewritten text
- **AND** control: when nobody edited the issue in between, triage starts

#### Scenario: The developer confirms
- **WHEN** the developer then reads the issue and comments on it
- **THEN** triage starts, with the text as it stands and the comment

#### Scenario: Closed while it waits
- **WHEN** the issue is closed while the ticket waits
- **THEN** the ticket ends

### Requirement: An unconfirmed text is told once
For each record that waits for a confirmation the factory SHALL post one comment on the ticket. It SHALL say that the title or text changed after the ticket was handed over, that nothing starts, and that a comment of someone who can start work confirms it as it stands. It SHALL quote nothing and name nobody. The notice of held-back text SHALL NOT be posted beside it. `wozka watch` SHALL name the ticket once.

#### Scenario: Two passes
- **WHEN** a ticket waits for a confirmation during several passes
- **THEN** the ticket has one comment about it, and `wozka watch` printed one line

#### Scenario: The comment could not be posted
- **WHEN** GitHub gives no answer to the comment
- **THEN** no run starts, and the comment is tried again at a later pass

#### Scenario: Edited again after the confirmation
- **WHEN** the outsider edits the issue after the developer's confirming comment and before the poller reads it
- **THEN** the ticket waits again, and gets one more comment
