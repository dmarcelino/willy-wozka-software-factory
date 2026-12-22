# jira-events Specification

## Purpose

Defines what the factory reads from Jira and which events it records from it: which tickets are triggered, whose comments and answers count, when a ticket is closed, and how the factory knows its own comments.

## Requirements

### Requirement: Reading Jira changes nothing there
The poller SHALL read a project's issues from the Jira project its entry names, and SHALL NOT post, edit or move anything there. It SHALL read only issues that carry the trigger label and issues that are tickets of the factory.

#### Scenario: A pass with news
- **WHEN** the poller reads a Jira project in which `PLAT-7` was labelled and `PLAT-8` was commented on without a label
- **THEN** it records an event for `PLAT-7`, does not read the comments of `PLAT-8`, and makes no call that writes to Jira

### Requirement: A Jira issue is triggered as a GitHub issue is
A Jira issue SHALL be triggered by the trigger label and, in the mode label plus assignee, by its assignment to the developer, when each was set by someone who can start work. The event SHALL carry the later of the two and whose it was. An issue SHALL be triggered once, also after its ticket has ended.

#### Scenario: Labelled and assigned by the developer
- **WHEN** the developer adds the label `wozka` to `PLAT-7` and assigns it to themselves
- **THEN** one trigger event is recorded, and the ticket `PLAT-7` is in the stage `triage`

#### Scenario: Escape: labelled by someone else
- **WHEN** a person who is not on the list adds the label to an issue assigned to the developer
- **THEN** no event is recorded, and `wozka watch` says once that the label was ignored
- **AND** control: the same label by a person on the list triggers the issue

#### Scenario: Escape: assigned by someone else
- **WHEN** the developer adds the label, and a person who is not on the list assigns the issue to the developer
- **THEN** no event is recorded
- **AND** control: the developer's own assignment triggers the issue

#### Scenario: Label removed and added by someone else
- **WHEN** the developer added the label, and a person who is not on the list removed it and added it again before the poller read the issue
- **THEN** no event is recorded

### Requirement: An issue linked to other work is not triggered
An issue that is linked to other work of the factory SHALL NOT be triggered while that work is open, nor by a label and an assignment that were both set before it ended, and `wozka watch` SHALL say so once and name that work.

#### Scenario: Labelled while it is linked to a spec
- **WHEN** `PLAT-7` is linked to a spec that has not ended, and the developer adds the trigger label
- **THEN** no event is recorded, `wozka watch` says once which work has the issue, and nothing starts either when that work ends
- **AND** control: when the developer removes the label and adds it again after that, the issue is triggered

### Requirement: Who set a value comes from the change history
Who set a label or the assignee SHALL be the author of the last change that added it, from the issue's whole change history. When no change added it, it SHALL be the issue's creator, but only when the history agrees that the value was there from the start. Otherwise nobody SHALL count as having set it.

#### Scenario: Created with label and assignee
- **WHEN** the developer creates `PLAT-7` with the label and themselves as the assignee
- **THEN** one trigger event is recorded, as the developer's

#### Scenario: Escape: created with the label by someone else
- **WHEN** a person who is not on the list creates an issue with the label and the developer as the assignee
- **THEN** no event is recorded
- **AND** control: the same issue created by the developer triggers

#### Scenario: A history that does not add up
- **WHEN** an issue carries the label, and its history shows the label as removed and never added again
- **THEN** no event is recorded, and `wozka watch` says that Jira does not tell who added it

#### Scenario: A long history
- **WHEN** the label was added in a change that is on the second page of the history
- **THEN** its author is found

### Requirement: People are compared by account id
The factory SHALL decide who did something in Jira by the Jira account id only. Display names and email addresses SHALL NOT be compared when events are read. An account that Jira marks as an app or as a service desk customer SHALL NOT start work, also when it is listed.

#### Scenario: Escape: the same display name
- **WHEN** another account with the developer's display name adds the label
- **THEN** no event is recorded
- **AND** control: the developer's account triggers the issue

#### Scenario: A rule of Jira
- **WHEN** an automation rule that runs as an app adds the label
- **THEN** no event is recorded

### Requirement: Comments on a Jira ticket
A comment on the issue of a ticket SHALL be recorded as an event when its author can start work. An edit SHALL NOT be an event. A comment by an app SHALL be ignored. Any other comment SHALL be held back, except an answer to triage by someone who can inform.

#### Scenario: The developer comments
- **WHEN** the developer comments on `PLAT-7`, which waits for answers
- **THEN** one comment event is recorded, with Jira's id of the comment

#### Scenario: Escape: nothing is approved in Jira
- **WHEN** the developer comments `approved` on `PLAT-7`, whose spec waits for an approval
- **THEN** no approval event is recorded, and no build starts
- **AND** control: the same comment on the spec pull request on GitHub starts the build

#### Scenario: More comments than one page
- **WHEN** an issue has 130 comments and the last one is the developer's
- **THEN** the event for it is recorded

### Requirement: Answers of people who can inform
In the stage `questions`, a comment by someone who can inform SHALL be recorded as a comment event. By default a person can inform when Jira says that they can edit the issue. When the project names roles, a person SHALL count only as a direct member of one of them. Apps and service desk customers SHALL NOT count. When Jira does not tell, the person SHALL NOT count.

#### Scenario: A colleague answers
- **WHEN** triage asked questions on `PLAT-7`, and a colleague who can edit the issue answers
- **THEN** a comment event is recorded, and triage starts again

#### Scenario: Escape: someone who can only comment
- **WHEN** a person who can comment on the issue and not edit it answers
- **THEN** no event is recorded, and the comment is held back
- **AND** control: the same answer from someone who can edit the issue is an event

#### Scenario: Escape: a service desk customer
- **WHEN** a service desk customer answers, and the project's rights let everyone edit issues
- **THEN** no event is recorded
- **AND** control: a colleague's answer under the same rights is an event

#### Scenario: Outside the questions
- **WHEN** a colleague who can edit the issue comments while the ticket is in `build`
- **THEN** no event is recorded, and the comment is held back

#### Scenario: The developer does not administer the project
- **WHEN** Jira refuses to tell the developer's account who can edit the issue
- **THEN** a colleague's answer is held back, and the developer's own answer starts triage

### Requirement: A done issue is a closed ticket
When the issue of a ticket moves to a status of Jira's category "Done", the poller SHALL record that the ticket was closed, whoever moved it. A move to any other status SHALL NOT be an event. What a close does SHALL be the same as for a GitHub issue.

#### Scenario: Done while questions wait
- **WHEN** a person moves `PLAT-7` to "Done" while the ticket is in `questions`
- **THEN** the ticket ends, and a later comment starts nothing

#### Scenario: Another name
- **WHEN** a person moves `PLAT-7` to "Won't do", which is in the category "Done"
- **THEN** the ticket was closed

#### Scenario: The factory's own move
- **WHEN** the factory moves `PLAT-7` to "In Review"
- **THEN** no event is recorded

### Requirement: The factory's own comments in Jira
The poller SHALL recognise the factory's comments in Jira by their id, or by the text the factory announced before posting. A comment from the developer's account that was created around an announcement nobody resolved SHALL be ignored, and `wozka watch` SHALL say so.

#### Scenario: A question of the factory
- **WHEN** the factory posted its questions on `PLAT-7` under the developer's account
- **THEN** no event is recorded for that comment

#### Scenario: No answer from Jira
- **WHEN** the connection ended before Jira answered, and the comment did arrive
- **THEN** no event is recorded for it, and the repeated step takes it as its own and posts no second one

#### Scenario: Control: the developer's own comment
- **WHEN** the developer writes a comment while no announcement is open
- **THEN** a comment event is recorded

### Requirement: Restricted comments are not read
A comment that Jira shows only to a role, a group or the agents of a service desk SHALL NOT be an event, and its text SHALL NOT be recorded or given to an agent. `wozka watch` SHALL say that it was left out.

#### Scenario: Escape: an internal comment
- **WHEN** the developer writes a comment on `PLAT-7` that only the role "Administrators" can see
- **THEN** no event is recorded, and the text is in no file of the factory
- **AND** control: the same comment without the restriction is an event, and its text is in the record

### Requirement: A new Jira project is read from now on
A Jira project that is read for the first time SHALL be read from that moment on. A trigger set before SHALL NOT be recorded until the label or the assignee is set again.

#### Scenario: Labelled the day before
- **WHEN** a tracker is added to the configuration, and `PLAT-3` was labelled and assigned the day before
- **THEN** no event is recorded for it, also when someone edits it later

### Requirement: Nothing in Jira is missed
What happened in Jira while `wozka watch` was not running SHALL be read at its next start. An event SHALL be recorded once, also when a search shows a change late, when two passes overlap, or after a restart. The factory's search SHALL NOT depend on the time zone of the developer's Jira account.

#### Scenario: Stopped overnight
- **WHEN** `wozka watch` was stopped, the developer labelled and assigned `PLAT-7`, and it starts again
- **THEN** the trigger event is recorded

#### Scenario: A search that is behind
- **WHEN** Jira's search shows a new label only two minutes after it was added
- **THEN** the trigger event is recorded once

#### Scenario: A comment on a known ticket
- **WHEN** the search is behind, and the developer comments on an open ticket
- **THEN** the comment event is recorded in the next pass

### Requirement: A ticket follows its issue
The factory SHALL know the issue of a ticket by Jira's own id. When the issue gets another key, by a move to another project, the ticket SHALL keep its name and SHALL be read, answered and moved as before. An issue that cannot be read any more SHALL be named once in `wozka watch`, and SHALL end nothing.

#### Scenario: Moved
- **WHEN** `PLAT-7` is moved to another project and is now `SHOP-31`, and the developer comments there
- **THEN** a comment event is recorded for the ticket `PLAT-7`

#### Scenario: Deleted
- **WHEN** the issue of a ticket is deleted
- **THEN** `wozka watch` says once that `PLAT-7` cannot be read, and other tickets are read as before
