# Spec Delta

## ADDED Requirements

### Requirement: The checks of a Jira site at the start
At its start `wozka watch` SHALL check each Jira site's token, ask Jira whose it is, and find the Jira account of each listed person. An email address SHALL count only when exactly one active person has exactly that address in Jira's answer. A person who is not found SHALL stop the start, with a message that asks for the account id. A site that cannot be used SHALL be named, and its repos SHALL still be read on GitHub.

#### Scenario: Found
- **WHEN** a project lists `{ github: rui-acme, email: rui@acme.example }`, and Jira shows one person with that address
- **THEN** that person's account id counts for the project

#### Scenario: Escape: a display name that looks like the address
- **WHEN** Jira answers the search for `rui@acme.example` with a person whose display name is that address and whose own address is hidden
- **THEN** the start stops, and the message asks for Rui's account id
- **AND** control: a person whose address Jira shows as `rui@acme.example` is taken

#### Scenario: An account id
- **WHEN** the entry holds the account id as `jira`
- **THEN** no address is looked up, and an id that Jira does not know stops the start

#### Scenario: A project that Jira does not show
- **WHEN** the developer's account cannot see the Jira project `PLAT`
- **THEN** the message names `PLAT` and the site, and other projects are read

### Requirement: What the start says about Jira
At its start `wozka watch` SHALL say, for each project with a tracker, whether Jira tells the developer's account who can edit its issues, and what follows when it does not. It SHALL name each configured role that Jira does not know or whose members are in groups, and each field that a required ticket still needs.

#### Scenario: No right to administer the project
- **WHEN** the developer's account does not administer `PLAT`, and `inform` is not switched off
- **THEN** one line says that only people who can start work can answer triage's questions there, and why

#### Scenario: A role with groups
- **WHEN** `inform: [Developers]` is configured, and the role holds a group
- **THEN** one line says that members of the group do not count

### Requirement: Lines for a Jira ticket
Lines about a Jira ticket SHALL name the site and the key, such as `acme.atlassian.net PLAT-7`, and the person by their display name, and never the text of an issue or comment. In the JSON document a Jira ticket SHALL be its key as text, and a GitHub ticket its number as before.

#### Scenario: A trigger
- **WHEN** the developer triggers `PLAT-7`
- **THEN** one line names `acme.atlassian.net PLAT-7`, the kind `triggered` and the developer

#### Scenario: A failed read
- **WHEN** Jira does not answer during a pass
- **THEN** the error names the site and the project, GitHub is read as before, and the next pass reads on from where reading stopped
