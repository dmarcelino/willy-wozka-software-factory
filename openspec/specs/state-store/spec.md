# state-store Specification

## Purpose

Defines what the factory remembers between runs and restarts, what it deliberately does not keep, and what happens when that memory is lost, damaged or written by another version.

## Requirements

### Requirement: The state survives a restart
The factory SHALL keep its state in one database file in its own folder, which only the user's own account can read. What was recorded SHALL still be there after the factory stops, however it stops.

#### Scenario: The factory is killed
- **WHEN** the factory records something and is killed right after that
- **THEN** it finds the record when it starts again

#### Scenario: Killed halfway
- **WHEN** the factory is killed while it records something that consists of several parts
- **THEN** either all parts are there or none

#### Scenario: Another account
- **WHEN** the file is made
- **THEN** only the user's own account can read or write it

### Requirement: Several processes can use the state
Several processes of the factory SHALL be able to use the state at the same time. A process that finds it in use SHALL wait a limited time, and SHALL then fail without having changed anything.

#### Scenario: Two processes write
- **WHEN** two processes record something at the same moment
- **THEN** both records are there afterwards

#### Scenario: It stays in use
- **WHEN** another process does not let go of the state within the time limit
- **THEN** the call fails, says that the state is in use, and has changed nothing

### Requirement: A ticket is recorded once
The factory SHALL keep one record for each ticket, found by its tracker and its key, with its stage and the time of its last change. Upper and lower case SHALL make no difference in either.

#### Scenario: The same ticket again
- **WHEN** a ticket that is already recorded is recorded again, written as `github.com/Acme/Webshop` in place of `github.com/acme/webshop`
- **THEN** there is still one record, with the stage it had

#### Scenario: The same number elsewhere
- **WHEN** ticket 12 of two repos is recorded
- **THEN** there are two records

#### Scenario: Looking for open tickets
- **WHEN** the factory starts and asks for the tickets that have not ended
- **THEN** it gets each of them with its stage, and none that has ended

### Requirement: A stage changes only from the expected one
A ticket's stage SHALL change only when it is still the stage the caller names as the current one. The caller SHALL be told whether it changed.

#### Scenario: Two processes take the same step
- **WHEN** two processes move the same ticket from `spec-approval` to `build` at the same moment
- **THEN** exactly one of them is told that it moved the ticket

#### Scenario: The ticket has moved on
- **WHEN** a process moves a ticket from `triage`, and the ticket is already in another stage
- **THEN** nothing changes and the process is told so

### Requirement: The factory's own comments are recognised
The factory SHALL be able to record the fingerprint of a comment before it is posted and its id afterwards. It SHALL recognise a comment as its own by its id, or by its fingerprint in the same thread while the id of the recorded comment is not known.

#### Scenario: Posted and recorded
- **WHEN** a comment was posted and its id recorded
- **THEN** a comment with that id is recognised, also when its text was edited since

#### Scenario: Stopped between posting and recording the id
- **WHEN** the factory is killed after posting a comment and before recording its id
- **THEN** the comment is recognised by its fingerprint, and from then on by its id

#### Scenario: Seen before the id is recorded
- **WHEN** one process meets a comment that another process has just posted and not yet recorded by id
- **THEN** the comment is recognised
- **AND** recording the id after that gives no error and no second record

#### Scenario: The developer writes the same text later
- **WHEN** the id of the factory's comment is known, and the developer posts a comment with the same text in that thread
- **THEN** the developer's comment is not taken for the factory's

#### Scenario: The same text in another thread
- **WHEN** a comment in one thread has the fingerprint of a comment the factory is about to post in another thread
- **THEN** it is not recognised

#### Scenario: Posting failed
- **WHEN** a comment was certainly not posted and the factory withdraws its fingerprint
- **THEN** a later comment with that fingerprint is not recognised

### Requirement: An approval is for exactly one content
The factory SHALL keep which content of a repo the developer approved, of which kind it is, and when. Content that differs in any way from what was approved, or is of another kind, SHALL NOT count as approved. An approval SHALL count until it is taken back.

#### Scenario: Approved content
- **WHEN** the developer approved a content of a repo
- **THEN** that content counts as approved for that repo, and for no other repo

#### Scenario: The content changes
- **WHEN** the content of a repo differs from what was approved
- **THEN** it does not count as approved

#### Scenario: Two versions in use
- **WHEN** the developer approves a new content while a ticket still has the previously approved one in its worktree
- **THEN** both count as approved

#### Scenario: Another kind
- **WHEN** a content was approved as a repo's `.wozka/sandbox.yaml`
- **THEN** the same fingerprint does not count as approved for its `.archon/` folder

#### Scenario: Taken back
- **WHEN** the approvals of a repo are taken back
- **THEN** none of its contents counts as approved, and those of other repos still do

#### Scenario: Approved with an older version
- **WHEN** a newer factory opens a state in which a `.wozka/sandbox.yaml` was approved by an older version
- **THEN** that content still counts as approved

### Requirement: Usage is kept per ticket
The factory SHALL keep the tokens each ticket used, per model: input, output, read from the cache and written to the cache. A measurement that is reported again SHALL replace the earlier one.

#### Scenario: Several measurements
- **WHEN** two measurements of a ticket with the same model are recorded
- **THEN** the total of the ticket for that model is their sum

#### Scenario: Reported twice
- **WHEN** the same measurement is recorded a second time, for example after a restart
- **THEN** the total of the ticket counts it once

#### Scenario: A figure that makes no sense
- **WHEN** a measurement holds a negative or a broken number
- **THEN** it is refused and nothing is recorded

### Requirement: No text and no secrets in the state
The state SHALL hold no text of tickets or comments, no content of repos and no credentials. A fingerprint SHALL be accepted only in the form of a SHA-256.

#### Scenario: Text in place of a fingerprint
- **WHEN** a caller passes the text of a comment where a fingerprint belongs
- **THEN** it is refused and nothing is recorded

### Requirement: A lost or damaged state is never hidden
The factory SHALL start with an empty state when the file is not there. When the file is there but cannot be read, the factory SHALL stop and name it, and SHALL NOT replace or repair it. The factory makes no backup of its state.

#### Scenario: The file is gone
- **WHEN** the file was deleted and the factory uses its state
- **THEN** it starts with no tickets, no comments and no approvals

#### Scenario: The file is damaged
- **WHEN** the file does not hold a database that can be read
- **THEN** the factory stops, names the file, and says that moving it away makes the factory start with an empty state
- **AND** the file is unchanged

### Requirement: A state is read only by a version that understands it
The factory SHALL bring the state of an older version up to its own form in one step, keeping what it holds. It SHALL refuse a state of a newer version, and a process that was already running SHALL stop using the state once a newer version has changed it.

#### Scenario: State of an older version
- **WHEN** a newer factory opens the state for the first time
- **THEN** everything recorded before is still there

#### Scenario: Interrupted while changing the form
- **WHEN** the factory is killed while it changes the form
- **THEN** the state is as it was, and the next attempt completes

#### Scenario: State of a newer version
- **WHEN** a factory opens a state that a newer version has changed
- **THEN** it refuses, says that a newer version made it, and changes nothing

#### Scenario: An older process is still running
- **WHEN** a process of the previous version is running while the new version changes the form
- **THEN** the next call of that process fails, says why, and changes nothing

### Requirement: The form changes only after an update has ended
The factory SHALL NOT create the state or change its form while an installation or update has not ended. A failed update SHALL leave a state that the previous version can read.

#### Scenario: Used during an update
- **WHEN** the new version is active, the update has not ended, and something uses the state with the new version
- **THEN** it is refused with a message that names `wozka update`
- **AND** the state is as it was

#### Scenario: Going back
- **WHEN** an update returns to the previous version
- **THEN** that version reads the state with everything it held

### Requirement: An event is recorded once
The state SHALL record each event of the poller with its tracker, its key, its kind, its ticket, its thread, the id of whose action it was, when it happened, how it came, where there is one a commit, and where a comment caused it that comment's id. A second event with the same tracker and key SHALL be refused without an error, and the caller SHALL be told that it was known.

#### Scenario: The same event twice
- **WHEN** two processes record an event with the same key at the same moment
- **THEN** there is one event, and one of them is told that it was known

#### Scenario: Events from before this version
- **WHEN** a state store of the previous version is brought up to date
- **THEN** its comment events and its approvals by comment name the comment that caused them, every event but a trigger says how it came, and a trigger says that this is not known

#### Scenario: Which comment
- **WHEN** an event is recorded with a comment's id in another form than the factory's own comments have
- **THEN** it is refused, and nothing is recorded

### Requirement: An event is handed out until it is done
Events SHALL be handed out oldest first, and an event SHALL stay new until a caller marks it done or sets it aside. Marking it done or setting it aside SHALL be possible together with other records in one transaction. An event that is set aside SHALL NOT be handed out again and SHALL NOT be marked done.

#### Scenario: Killed before it was done
- **WHEN** a process takes an event and is killed before marking it done
- **THEN** the event is handed out again

#### Scenario: Done once
- **WHEN** two processes mark the same event done
- **THEN** one of them is told that it was done already

#### Scenario: Set aside
- **WHEN** an event is set aside
- **THEN** it is no longer handed out, and it is still listed among the events of its ticket as set aside

### Requirement: Where reading stopped is kept
The state SHALL keep, per repo and per list of GitHub, where reading stopped and the tag GitHub gave for a conditional call. It SHALL be changed in the same transaction as the events read up to there.

#### Scenario: Killed between two pages
- **WHEN** the poller is killed after recording the events of one page and before the next
- **THEN** the next start reads on from the end of that page

### Requirement: Threads belong to their ticket
The state SHALL record which issues and pull requests belong to which ticket, each once per tracker, and when each was recorded. A thread SHALL belong to one ticket only. Recording a thread again SHALL NOT change when it was recorded.

#### Scenario: A pull request recorded twice
- **WHEN** the same pull request is recorded for the same ticket again
- **THEN** nothing changes

#### Scenario: Another ticket
- **WHEN** a pull request of one ticket is recorded for another ticket
- **THEN** it is refused, and nothing changes

#### Scenario: Threads from before this version
- **WHEN** a state store of the previous version is brought up to date
- **THEN** its threads count from their ticket's trigger, as before

### Requirement: Runs, comments and pauses are kept per ticket
The state SHALL keep, per ticket, when each run was admitted and when each comment was recorded before posting, whether the ticket is paused, since when, for runs or for comments, and when its last pause ended. A pause and its end SHALL each be recorded in one transaction with what caused them. The state SHALL hold no text for these.

#### Scenario: Paused while another process posts
- **WHEN** one process pauses a ticket while another is about to record a comment on it
- **THEN** the comment is either recorded and counted before the pause, or refused because of it

#### Scenario: After a restart
- **WHEN** the factory is restarted while a ticket is paused
- **THEN** the ticket is still paused, and the counts are as they were

### Requirement: Runs are recorded
The state SHALL keep one record per run: its ticket, the event that started it, the name of its workflow, the engine's id of it once known, when it began and ended, its outcome, a reason from a fixed list, and whether a cancel was asked for it. The outcome SHALL be one of running, succeeded, failed, cancelled, refused and interrupted, and SHALL change only from running. The record SHALL hold no other text.

#### Scenario: A run that ended
- **WHEN** a run is recorded as running and then as succeeded
- **THEN** the record holds both times, and the outcome succeeded

#### Scenario: Ended twice
- **WHEN** a run was recorded as cancelled and another process then records it as failed
- **THEN** the record stays cancelled, and the second process is told that the run had already ended

#### Scenario: A cancel asked by another process
- **WHEN** one process asks to cancel a run that another process holds
- **THEN** the record says that a cancel was asked, and the process that holds the run can read it

#### Scenario: A reason that is not on the list
- **WHEN** a caller records a run as refused with a message as its reason
- **THEN** it is refused, and nothing is recorded

### Requirement: The active runs of the machine
The state SHALL give the runs recorded as running, of every ticket, and of one ticket its latest run. Counting the running runs and recording a new one SHALL be possible in one transaction, so that two processes cannot both take the last free place.

#### Scenario: The last free place
- **WHEN** one place under the parallel limit is free, and two processes at the same moment admit an event of different tickets
- **THEN** exactly one of them records a run, and the other is told that the limit is reached

### Requirement: A Jira ticket has an issue and a repo
The state SHALL keep, for each Jira ticket, Jira's own id of its issue and the repo its code is in, which is empty until it is chosen. An issue SHALL belong to one ticket only. For a ticket on GitHub the repo SHALL be the one it is in.

#### Scenario: The repo is chosen
- **WHEN** triage chooses `github.com/acme/api` for `SHOP-4`
- **THEN** the repo is recorded in the same transaction as the route

#### Scenario: The same issue under another key
- **WHEN** the issue of `PLAT-7` is now `SHOP-31` and carries the trigger label
- **THEN** no second ticket is recorded

#### Scenario: Work before the choice
- **WHEN** a part of the factory asks for the repo of a ticket whose repo is not chosen
- **THEN** it gets an error that says so, and never the Jira site as a repo

### Requirement: Events from Jira are kept as events
An event from Jira SHALL be recorded with the Jira account id of who caused it, a key made of Jira's own ids, and the same kinds and rules as an event from GitHub. The state SHALL hold no text, name or email address of a person.

#### Scenario: A comment
- **WHEN** a comment event of `PLAT-7` is recorded
- **THEN** the state holds the comment's id, the author's account id and the time, and not the text or the author's name

### Requirement: Where reading Jira stopped is kept
The state SHALL keep, per Jira project and per open ticket, up to where Jira was read, by Jira's clock, and from when a project is read at all. It SHALL be changed in the same transaction as the events read up to there.

#### Scenario: Killed during a pass
- **WHEN** the poller is killed after recording a comment of `PLAT-7`, and starts again
- **THEN** it reads on from there, and records no second event

### Requirement: The linked issue of other work is kept
The state SHALL keep the Jira issue linked to a ticket that is not a Jira issue, at most one per ticket, and whether the factory is still about to create it. A linked issue SHALL NOT be a thread of the ticket.

#### Scenario: Linked
- **WHEN** an issue is created for the ticket of spec pull request 57
- **THEN** the state holds its site, id and key for that ticket, and a comment on it is no event

### Requirement: A ticket can have several worktrees
The state SHALL record for each worktree of a ticket its repo, its folder within the ticket's, its branch and base branch, how far its making, updating or removing got, and whether it is only for reading. A worktree recorded by the previous version SHALL count as the ticket's first.

#### Scenario: Brought up to date
- **WHEN** a state store of the previous version with a ticket in `review` is brought up to date
- **THEN** the ticket has its one worktree, with the same folder and branch, and its work goes on

#### Scenario: A branch in use
- **WHEN** a second ticket asks for a branch that a submodule's worktree of another ticket is on
- **THEN** it is refused, and names the other ticket

### Requirement: How a pull request ended is kept
The state SHALL record of each pull request of a ticket whether it is open, was merged, or was closed without a merge. One that is opened again SHALL count as open.

#### Scenario: Merged and closed
- **WHEN** one pull request of ticket 12 was merged and another closed, and the factory is started again
- **THEN** it still knows which was which

#### Scenario: From before
- **WHEN** a store of the previous version holds a pull request that is not open any more
- **THEN** how it ended is unknown, and nothing takes it for merged

### Requirement: What is known of the plan is kept
The state SHALL keep, for the five-hour and the weekly limit, how much is used, when it resets and when that was read, and for a run that met a limit until when it waits. It SHALL keep with each measurement of tokens the run it belongs to. It SHALL hold nothing else of the account: no plan, no name, no amount of money.

#### Scenario: After a restart
- **WHEN** the factory is restarted while runs are held until 15:00
- **THEN** they are still held until 15:00

#### Scenario: Usage from before
- **WHEN** a store of an earlier version is opened, with usage that names no run
- **THEN** the ticket's total is as it was, and no run is said to have used it

### Requirement: A run can end at a limit
The fixed list of reasons for the end of a run SHALL hold `usage-limit`, only for a run recorded as interrupted and together with until when it waits.

#### Scenario: Recorded
- **WHEN** a run ended at a limit that resets at 15:00
- **THEN** its record says interrupted, `usage-limit` and 15:00

### Requirement: Whether a sandbox has Codex is kept
The state SHALL keep with the work sandbox of a ticket whether it was made with Codex. It SHALL keep nothing of the OpenAI account: no key, no name and no amount of money.

#### Scenario: After a restart
- **WHEN** the factory is restarted, and a ticket whose sandbox has Codex gets a run without a step for it
- **THEN** the sandbox is kept

#### Scenario: A sandbox from before
- **WHEN** a store of an earlier version is opened
- **THEN** its sandboxes are said to have no Codex, and are otherwise as they were
