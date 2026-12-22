# required-tickets Specification

## Purpose

Defines how work that did not start from a Jira ticket gets one in a project that requires tickets: which work, when, how the factory creates the issue once, and how the developer links an existing one.

## Requirements

### Requirement: Work without a ticket gets one
In a project whose configuration requires tickets, the factory SHALL link a Jira issue to each change that did not start from one, before the first run that can change code: a developer's spec by either route, and a pull request that `pr-fix` works on. A GitHub issue is a ticket already. A run that changes no code SHALL NOT create one.

#### Scenario: A developer's spec
- **WHEN** the developer triggers a spec pull request in a project that requires tickets, and its check passes
- **THEN** a Jira issue is created, and then `story-build` starts

#### Scenario: A spec from the terminal
- **WHEN** the developer runs `wozka spec start github.com/acme/webshop export-orders` in such a project
- **THEN** a Jira issue is created, and the command prints its key

#### Scenario: A verdict only
- **WHEN** a run of `pr-check` starts for a pull request
- **THEN** no issue is created

#### Scenario: Control: work with a ticket
- **WHEN** the work started from `PLAT-7`, or from issue 12 of the repo
- **THEN** no issue is created

#### Scenario: A project that does not require tickets
- **WHEN** the project has a Jira tracker and does not require tickets
- **THEN** no issue is created

### Requirement: An issue is created once
The factory SHALL record that it is about to create an issue before it does. When it does not know whether an earlier attempt succeeded, it SHALL first look for that issue in Jira, and SHALL create another only when enough time has passed for Jira's search to show it.

#### Scenario: Killed after creating
- **WHEN** the factory is killed after Jira created the issue and before its key was recorded
- **THEN** the next attempt finds that issue and links it, and no second one is created

#### Scenario: The issue did not arrive
- **WHEN** the connection ended before Jira created the issue
- **THEN** a later attempt creates it once

### Requirement: What a created issue holds
A created issue SHALL have the type and the fields of the machine configuration, a summary from the change's title, and a description that says that the factory created it and links the pull request when there is one. It SHALL NOT carry the trigger label. Its text SHALL go through the rules for outgoing text.

#### Scenario: Created for a pull request
- **WHEN** an issue is created for spec pull request 57, titled "Export orders"
- **THEN** its summary is "Export orders", and its description links pull request 57

#### Scenario: It triggers nothing
- **WHEN** the poller reads the created issue
- **THEN** no event is recorded for it

### Requirement: Without a ticket the work does not start
When a project requires tickets and the issue cannot be created, the factory SHALL NOT start the work. The event SHALL stay new and be tried again at a later pass, and `wozka watch` SHALL say once why, naming the fields Jira asks for.

#### Scenario: A field is missing
- **WHEN** Jira requires a field that the configuration does not name
- **THEN** no run starts, and `wozka watch` names the field and the key of the configuration where it goes

#### Scenario: Corrected
- **WHEN** the developer adds the field to the configuration
- **THEN** the issue is created at a later pass, and the work starts for the same event

### Requirement: Linking an existing issue
`wozka spec start` SHALL take `--ticket <key>` to link an existing issue of the project's Jira tracker, whether or not the project requires tickets. It SHALL refuse a key that Jira does not show to the developer's account or that belongs to another Jira project, before anything is made. It SHALL also refuse an issue that open work of the factory has already, as its ticket or as its linked issue, and name that work. Once that work has ended, the issue can be linked.

#### Scenario: Linked
- **WHEN** the developer runs `wozka spec start github.com/acme/webshop export-orders --ticket PLAT-7`
- **THEN** the work is linked to `PLAT-7`, and no issue is created

#### Scenario: An unknown key
- **WHEN** `PLAT-999` does not exist
- **THEN** the command ends with an error, and there is no ticket, worktree or sandbox

#### Scenario: An issue that is worked on
- **WHEN** `PLAT-7` is an open ticket of the factory, or is linked to another spec that has not ended, and the developer names it with `--ticket`
- **THEN** the command ends with an error that names that work, and there is no new ticket, worktree or sandbox
- **AND** control: after that work has ended, the same command links `PLAT-7`

#### Scenario: No tracker
- **WHEN** the repo's project has no Jira tracker
- **THEN** the command ends with an error that says so

### Requirement: What a linked issue is for
The code pull request and the commits of the work SHALL name the linked issue, the pull request SHALL be added to it as a link, and its status SHALL move at `started` and `review`. Comments on the linked issue and its close SHALL NOT start or end anything. No text of a pull request SHALL choose which issue is linked.

#### Scenario: The commits and the pull request
- **WHEN** `story-build` opens the code pull request of a spec linked to `PLAT-7`
- **THEN** its commits and its description name `PLAT-7`

#### Scenario: Escape: an issue named in a pull request
- **WHEN** the title of a triggered spec pull request says `PLAT-9`, in a project that requires tickets
- **THEN** `PLAT-9` is not linked and not moved
- **AND** control: the issue the factory created is linked and moved

#### Scenario: A comment on the linked issue
- **WHEN** the developer comments on the linked issue
- **THEN** no event is recorded
