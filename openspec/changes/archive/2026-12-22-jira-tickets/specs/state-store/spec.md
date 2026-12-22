# Spec Delta

## ADDED Requirements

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
