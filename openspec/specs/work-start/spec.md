# work-start Specification

## Purpose

Lets the developer start work on an issue or a pull request from their machine, with the same result as the trigger label.

## Requirements

### Requirement: Work starts from the developer's machine
`wozka start <what>` SHALL record a trigger of the developer for an open issue or pull request on GitHub, or an open issue in Jira, that belongs to a project of the machine configuration. From then on it SHALL be a ticket like one triggered by label. The command SHALL change nothing on GitHub or in Jira.

#### Scenario: An issue on GitHub
- **WHEN** the developer runs `wozka start github.com/acme/webshop/12` while `wozka watch` runs, and issue 12 has no trigger label
- **THEN** issue 12 is triaged as if the developer had labelled it and assigned it to themself

#### Scenario: A pull request
- **WHEN** the developer starts pull request 30
- **THEN** its head commit at that moment is recorded with the trigger, and it is handled as a pull request handed to the factory

#### Scenario: An issue in Jira
- **WHEN** the developer runs `wozka start PLAT-7`, and `PLAT` is the Jira project of a configured project
- **THEN** `PLAT-7` is triaged as if it had been triggered in Jira

#### Scenario: `wozka watch` is not running
- **WHEN** work is started while no `wozka watch` runs
- **THEN** the event is recorded, and the command says that work begins when `wozka watch` runs

### Requirement: How the work is named
The command SHALL take `github.com/<owner>/<repo>/<number>`, the web address of an issue or pull request, the key of a Jira issue, and a number alone when one repo is configured. What could mean several things SHALL be refused with the names that are clear.

#### Scenario: A web address
- **WHEN** the developer gives `https://github.com/acme/webshop/issues/12`
- **THEN** it means the same as `github.com/acme/webshop/12`

#### Scenario: A number with two repos
- **WHEN** two repos are configured and the developer runs `wozka start 12`
- **THEN** nothing is recorded, and the message shows both full names

### Requirement: What cannot be started
The command SHALL refuse, recording nothing and saying why: a repo or Jira project that is not configured, an issue or pull request that is closed or done, one whose ticket has ended, a pull request the factory opened, and a Jira issue that is linked to open work.

#### Scenario: Escape: a repo that is not configured
- **WHEN** work on `github.com/mallory/trap/1` is asked for
- **THEN** no call is made for that repo, and nothing is recorded
- **AND** control: an issue of a configured repo is started

#### Scenario: Ended
- **WHEN** the ticket of issue 12 has ended
- **THEN** it is refused, as the trigger label would be

#### Scenario: A pull request of the factory
- **WHEN** pull request 40 belongs to ticket 12
- **THEN** it is refused, and the message names ticket 12

### Requirement: Started once
Work that is started twice, or started and triggered by label, SHALL be one ticket with one trigger. For a ticket that is open already, the command SHALL say its stage and change nothing.

#### Scenario: Labelled afterwards
- **WHEN** the developer started issue 12 and then adds the trigger label and assigns it to themself
- **THEN** no second trigger is recorded

#### Scenario: At the same moment
- **WHEN** the poller reads the label while the developer starts the same issue
- **THEN** there is one ticket and one trigger

### Requirement: The start vouches for what was there
A start SHALL vouch for the ticket as it stood when the developer started it. What others write or change afterwards SHALL be held back as after a trigger by label.

#### Scenario: Escape: a comment after the start
- **WHEN** someone who cannot start work comments on issue 12 after the start and before `wozka watch` reads it
- **THEN** that comment is held back and never reaches an agent
- **AND** control: a comment from before the start is in the record

### Requirement: The developer sees what they start
In a terminal the command SHALL show the title and author of what it starts, with characters that mislead made visible. `--json` SHALL give the ticket, its web address and whether `wozka watch` runs.

#### Scenario: Started
- **WHEN** issue 12 is started
- **THEN** its title, its author and its web address are shown

### Requirement: Whose start it is
The trigger SHALL carry the id of the developer whose token the factory uses there, and say whether it came from the terminal or through the MCP server.

#### Scenario: From the terminal
- **WHEN** the developer starts issue 12 with the command
- **THEN** the event names the developer's id and the terminal
