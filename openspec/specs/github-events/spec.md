# github-events Specification

## Purpose

Defines what the factory reads from GitHub, which events it makes of it, and whose actions count, so that only people the developer chose can make the factory work.

## Requirements

### Requirement: The poller is the only source of events
Every event that can make the factory work SHALL come from the factory's poller, or from the developer's own machine: a start of work or a spec handed over, from the terminal or through the MCP server. Archon's own triggers and waits SHALL NOT be used. The poller SHALL only read from GitHub and Jira and SHALL NOT post, label or change anything there.

#### Scenario: A pass with news
- **WHEN** the poller reads a repo in which a ticket was labelled and commented on
- **THEN** it records events in the state store and makes no call that writes to GitHub

#### Scenario: A start from the developer's machine
- **WHEN** the developer runs `wozka start` for an issue that has no label
- **THEN** a trigger is recorded without the poller having read one, and nothing is written to GitHub

### Requirement: An event is recorded once
Each event SHALL carry a key made of GitHub's own ids. An event with a key that is already recorded SHALL NOT be recorded again, also after a restart, when a page is read twice, or when two passes overlap.

#### Scenario: Restarted after reading
- **WHEN** the poller is killed after recording an event and before keeping where it stopped, and starts again
- **THEN** it reads the same comment again and records no second event

#### Scenario: Label and comment approve the same pull request
- **WHEN** someone who can start work sets the approval label and also comments `approved`
- **THEN** two approval events are recorded, each with its own key, and both name the same pull request and its head commit

### Requirement: Label plus assignee triggers
In the mode label plus assignee, a ticket or pull request of a repo that is no submodule in the machine configuration SHALL be triggered when it carries the trigger label and is assigned to the developer, and both the label and that assignment were set by someone who can start work. The event SHALL be recorded when the later of the two is seen.

#### Scenario: Labelled and assigned by the developer
- **WHEN** the developer adds the trigger label to issue 12 and assigns it to themselves
- **THEN** one trigger event is recorded for issue 12, and the ticket is recorded in the stage `triage`

#### Scenario: Labelled by someone else
- **WHEN** a person who is not on the list adds the trigger label to an issue assigned to the developer
- **THEN** no event is recorded, and the poller logs that it ignored the label and whose it was

#### Scenario: Assigned by someone else
- **WHEN** the developer adds the trigger label and a person who is not on the list assigns the issue to the developer
- **THEN** no event is recorded

#### Scenario: Assigned to another person
- **WHEN** the developer adds the trigger label to an issue assigned only to a colleague
- **THEN** no event is recorded

#### Scenario: A pull request
- **WHEN** the developer adds the trigger label to a pull request the factory did not open, and assigns it to themselves
- **THEN** one trigger event is recorded for that pull request

### Requirement: Label only triggers
In the mode label only, a ticket or pull request of a repo that is no submodule in the machine configuration SHALL be triggered when someone who can start work adds the trigger label. The assignee SHALL NOT matter.

#### Scenario: Labelled by a person on the list
- **WHEN** a person on the project's list adds the trigger label to an issue assigned to nobody
- **THEN** one trigger event is recorded

### Requirement: A ticket is triggered once
A ticket or pull request that is already recorded SHALL NOT be triggered again, also when it has ended, and also when its first trigger came from the developer's machine. Removing the trigger label SHALL NOT be an event.

#### Scenario: Label removed and added again
- **WHEN** the developer removes the trigger label from a ticket in the stage `build` and adds it again
- **THEN** no event is recorded

#### Scenario: An ended ticket
- **WHEN** the developer adds the trigger label again to an issue whose ticket has ended
- **THEN** no event is recorded, and the poller logs that the ticket has ended

#### Scenario: Labelled after a start from the machine
- **WHEN** the developer started an issue with `wozka start`, and then labels it and assigns it to themself
- **THEN** no event is recorded

### Requirement: Comments of people who can start work
A comment on a thread of a recorded ticket SHALL be recorded as an event only when its author can start work. A thread of a ticket is its issue and every pull request recorded for it. An edit of a comment SHALL NOT be an event.

#### Scenario: The developer answers
- **WHEN** the developer comments on a ticket that waits for answers
- **THEN** one comment event is recorded with the comment's id and author

#### Scenario: Someone else answers
- **WHEN** a person who is not on the list comments on that ticket
- **THEN** no event is recorded, and the comment is listed as held back in the ticket's vouched thread

#### Scenario: A thread that is not a ticket's
- **WHEN** the developer comments on an issue the factory has not recorded
- **THEN** no event is recorded

### Requirement: The factory's own comments start nothing
A comment that the state store knows as the factory's own SHALL NOT be an event and SHALL NOT be held back. This holds for replies in the threads of review comments too, and for the review that GitHub records for such a reply. A comment whose author GitHub marks as a bot SHALL NOT be an event. When the factory confirms a comment as its own after the poller recorded an event that the comment or its review caused, whatever its kind, that event SHALL be set aside in the same transaction.

#### Scenario: The factory's question
- **WHEN** the poller reads a comment the factory posted under the developer's account
- **THEN** no event is recorded for it

#### Scenario: A bot comments
- **WHEN** a bot comments on a ticket's pull request
- **THEN** no event is recorded

#### Scenario: Recognised after the poller saw it
- **WHEN** GitHub gives a comment of the factory back with a changed text, the poller records an event of it as the developer's, and then the host step that posted it records its id
- **THEN** the event is set aside, and starts nothing

#### Scenario: Escape: the review of a reply
- **WHEN** the factory replies in the thread of a review comment, and GitHub lists a new review by the developer's account for that reply
- **THEN** no review event is recorded for it, and no fix run starts
- **AND** control: a review that the developer submits on the pull request outside the unsure window is an event

#### Scenario: Escape: recognised after the poller saw the review
- **WHEN** the poller records a review event for the review of a reply before the host step recorded the reply's ids, because the computer's clock is wrong
- **THEN** the step sets that event aside when it records them, and it starts nothing

### Requirement: The approval rule
An approval event SHALL be recorded for a pull request of a recorded ticket when someone who can start work adds the approval label to it, writes a comment on it that is exactly `approved`, apart from white space at its start and end, or submits an approving review on it when it is the spec pull request the factory opened for that ticket. The event SHALL name the pull request's head commit at the time it is read, and for a review the commit that GitHub names as reviewed.

#### Scenario: The approval label by the developer
- **WHEN** the developer adds the label `approved` to a ticket's draft pull request
- **THEN** one approval event is recorded with the head commit of that pull request

#### Scenario: The approval label by someone else
- **WHEN** a person who is not on the list adds the approval label
- **THEN** no approval event is recorded, and the poller logs that it ignored it

#### Scenario: The word in a sentence
- **WHEN** the developer comments "looks approved to me"
- **THEN** a comment event is recorded and no approval event

#### Scenario: The exact word
- **WHEN** the developer comments `approved` followed by a line break
- **THEN** one approval event is recorded, and no comment event for the same comment

#### Scenario: An approving review of the spec
- **WHEN** someone on the project's list submits an approving review on a ticket's spec pull request
- **THEN** one approval event is recorded with the commit that was reviewed, and no review event for the same review

#### Scenario: Escape: an approving review of a colleague
- **WHEN** a colleague with write access who is not on the list submits an approving review on the spec pull request
- **THEN** a review event is recorded and no approval event
- **AND** control: the same review by someone on the list is an approval

#### Scenario: An approving review of the code
- **WHEN** someone who can start work submits an approving review on a code pull request
- **THEN** a review event is recorded, as before

#### Scenario: A review that asks for changes
- **WHEN** the developer submits a review on the spec pull request that asks for changes or only comments, also with the text `approved`
- **THEN** a review event is recorded and no approval event

#### Scenario: Dismissed before it was read
- **WHEN** an approving review was dismissed on GitHub before the poller read it
- **THEN** no approval event is recorded

### Requirement: Reviews from people with write access
A submitted review on a pull request of a recorded ticket SHALL be recorded as an event when GitHub says its author has write or admin rights on the repo, or the author can start work. A review that is pending SHALL NOT be an event. One that is an approval by the approval rule SHALL be recorded as that and not as a review. The event SHALL name the review's commit and state.

#### Scenario: A colleague with write access
- **WHEN** a colleague who is not on the list and has write access submits a review with comments
- **THEN** one review event is recorded with that colleague as its author

#### Scenario: Someone with read access
- **WHEN** a person with read or triage rights submits a review
- **THEN** no event is recorded

#### Scenario: GitHub does not say
- **WHEN** GitHub refuses to say what rights the author has
- **THEN** no event is recorded, and the poller logs why

### Requirement: Merges and closes
The poller SHALL record an event when a pull request of a recorded ticket is merged, when it is closed without a merge, and when the issue of a recorded ticket is closed. Whoever did it SHALL NOT matter.

#### Scenario: The code pull request is merged
- **WHEN** a person merges a ticket's pull request
- **THEN** one merge event is recorded for that ticket and pull request

#### Scenario: Closed without a merge
- **WHEN** a person closes a ticket's pull request without merging it
- **THEN** one close event is recorded, and no merge event

### Requirement: Whose action it is, by id
Who did something SHALL be decided by GitHub's numeric user id, compared with the ids of the developer and of the people on the project's list. A login SHALL never be compared. An action whose author or actor GitHub does not give SHALL be ignored.

#### Scenario: A person renamed their account
- **WHEN** a person on the list changed their login after `wozka watch` started
- **THEN** their actions still count

#### Scenario: A deleted account
- **WHEN** GitHub gives no actor for a label
- **THEN** the label does not count

### Requirement: Nothing from before
A repo that is read for the first time SHALL be read from that moment on. Events from before SHALL NOT be recorded.

#### Scenario: A ticket labelled before
- **WHEN** a repo is added to the configuration and one of its issues was labelled and assigned to the developer the day before
- **THEN** no event is recorded for it until the label is removed and added again

### Requirement: Nothing is missed between two runs
Where reading stopped SHALL be kept per repo in the state store, so that what happened while `wozka watch` was not running is read at its next start. When GitHub's lists no longer reach back to where reading stopped, the poller SHALL say so, name the repo and the time since which events may be missing, and go on.

#### Scenario: Stopped overnight
- **WHEN** `wozka watch` was stopped, the developer labelled and assigned a ticket, and `wozka watch` starts again
- **THEN** the trigger event is recorded

#### Scenario: Too much happened
- **WHEN** more happened in a repo than the poller reads back in one pass
- **THEN** it records what it read, and says since when events may be missing

### Requirement: Few calls, and GitHub's limits respected
A pass over a repo SHALL make a fixed number of calls plus one per open pull request of a recorded ticket, and the calls SHALL be conditional where GitHub allows it. When GitHub asks to wait, the poller SHALL make no call to that repo's token until the time GitHub named.

#### Scenario: Nothing new
- **WHEN** nothing happened in a repo since the last pass
- **THEN** GitHub answers every call of the pass with "not modified"

#### Scenario: Too many requests
- **WHEN** GitHub answers that the limit is reached and names a time
- **THEN** the poller reads that repo again only after that time, and says so once

### Requirement: No text of GitHub decides anything but its own rules
Of what GitHub sends, only ids, numbers, times, label names, review states and the exact text `approved` SHALL decide what the poller does. Events SHALL hold no text of tickets or comments.

#### Scenario: A comment with commands
- **WHEN** a comment from someone who can start work holds text that looks like a command or a label name
- **THEN** one comment event is recorded, with its id and author only

### Requirement: An event says what caused it
Each event SHALL record how it came: a label, an assignment, a comment, a review, a merge, a close, a pull request marked ready, the developer's terminal or the MCP server. An event that a comment caused SHALL record that comment's id, and a review event that review's id, in the form the factory knows its own comments and reviews by. Code that acts on events SHALL be able to tell an approval by label from one by comment without reading the event's key.

#### Scenario: Two approvals
- **WHEN** the developer adds the approval label to a ticket's pull request and later comments `approved` there
- **THEN** two approval events are recorded, one that came by a label and one that came by a comment, and the second names the comment

#### Scenario: A trigger
- **WHEN** a ticket is triggered by the developer assigning it to themself after the label was added
- **THEN** the trigger event records that it came by an assignment

#### Scenario: A review
- **WHEN** a colleague with write access submits a review
- **THEN** the review event records that it came by a review, and names that review

#### Scenario: Through the MCP server
- **WHEN** a session starts work or hands over a spec through the MCP server
- **THEN** the event records that it came through the MCP server, and not from the terminal

### Requirement: When unsure whose a comment is, it is ignored
A comment from the developer's account that is not known as the factory's own SHALL be ignored when it was created from 1 minute before to 5 minutes after the factory recorded a comment, to be posted under that account, for the same thread whose posting has neither been confirmed nor withdrawn. The same SHALL hold for a review from the developer's account, by the time it was submitted. It SHALL NOT be an event and SHALL NOT be held back, and the poller SHALL say on standard error, without its text, that it ignored it.

#### Scenario: Escape: the factory's comment changed by GitHub
- **WHEN** the factory is killed while posting a comment that GitHub stores with a changed text, and the poller then reads it
- **THEN** no event is recorded for it, and a line names the comment as ignored because it may be the factory's

#### Scenario: Control: the developer comments later
- **WHEN** the developer comments in that thread 10 minutes after that announcement
- **THEN** an event is recorded

#### Scenario: Someone else in that time
- **WHEN** a person on the project's list, who is not the developer, comments within that time
- **THEN** an event is recorded, because the factory posts as nobody on the list

#### Scenario: Escape: killed while replying
- **WHEN** the factory is killed after posting a reply in a review comment's thread and before recording its ids, and the poller then reads the review GitHub made of it
- **THEN** no event is recorded for that review, and a line names it as ignored because it may be the factory's

#### Scenario: The app posts
- **WHEN** the factory was killed while posting a comment with an app, and the developer comments in that thread a minute later
- **THEN** an event is recorded, because that comment of the factory's cannot be from the developer's account

#### Scenario: Escape: the app was configured in between
- **WHEN** the factory was killed while posting under the developer's account, an app is then configured, and the poller reads the comment that GitHub stored with a changed text
- **THEN** no event is recorded for it
- **AND** control: a comment of the developer's 10 minutes after that announcement is an event

### Requirement: A thread counts from when it was recorded
On an issue or pull request recorded for a ticket after the ticket's trigger, comments created and reviews submitted before it was recorded SHALL NOT be events. A comment created before it was recorded and edited afterwards by someone who cannot start work SHALL be held back, as on the ticket's own issue.

#### Scenario: A pull request found already open
- **WHEN** a host step finds a pull request already open from the ticket's branch, with a comment of the developer from before, and records it for the ticket
- **THEN** no event is recorded for that comment, and the developer's next comment there is an event

#### Scenario: A pull request the factory opens
- **WHEN** the factory opens a ticket's pull request and the developer comments on it a minute later
- **THEN** an event is recorded

### Requirement: A pull request marked ready
The poller SHALL record an event when a pull request of a recorded ticket is marked ready for review, whoever did it. Converting a pull request to a draft SHALL NOT be an event.

#### Scenario: Marked ready
- **WHEN** the developer marks ticket 12's draft pull request ready for review
- **THEN** one event is recorded that the pull request was marked ready

#### Scenario: Back to a draft
- **WHEN** a person converts that pull request to a draft
- **THEN** no event is recorded

### Requirement: Nothing is triggered in a submodule's repo
In a repo that the machine configuration lists as a submodule, the factory SHALL record events only for the pull requests of its tickets. An issue or pull request there that carries the trigger SHALL NOT become a ticket, and `wozka watch` SHALL say so once and name the superproject. A submodule that is only for reading SHALL NOT be watched.

#### Scenario: Escape: an issue in a submodule's repo
- **WHEN** the developer adds the trigger label to an issue of `github.com/acme/platform-api`, a submodule of `github.com/acme/platform`, and assigns it to themselves
- **THEN** no event is recorded, and `wozka watch` says once that tickets for it belong in `github.com/acme/platform`
- **AND** control: the same on an issue of `github.com/acme/platform` triggers it

#### Scenario: A review there
- **WHEN** a colleague with write access to `github.com/acme/platform-api` reviews the pull request that ticket 12 of `github.com/acme/platform` has there
- **THEN** a review event of ticket 12 is recorded

### Requirement: Who can act on a submodule's pull request
On a pull request in a submodule's repo, who can start work SHALL be decided by the people of the superproject's project, and who can review by the rights in the repo of that pull request.

#### Scenario: Escape: write access to the superproject only
- **WHEN** a person who can write to `github.com/acme/platform` but not to `github.com/acme/platform-api` reviews the pull request in `platform-api`
- **THEN** the review does not count
- **AND** control: the same person's review of the superproject's pull request counts
