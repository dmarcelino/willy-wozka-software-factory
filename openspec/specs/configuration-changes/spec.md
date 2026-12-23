# configuration-changes Specification

## Purpose

Lets the developer show and change the machine configuration with a command, with every change checked, shown and logged, and with a confirmation for what protects the factory.

## Requirements

### Requirement: The configuration is shown
`wozka config show` SHALL show every setting with its value, and say which are defaults. `--json` SHALL give the same as JSON. It SHALL show no token.

#### Scenario: A small file
- **WHEN** the file names one project and nothing else
- **THEN** the project is shown with its defaults, and `interval` as the default 30

#### Scenario: A mistake in the file
- **WHEN** the file holds a key the factory does not know
- **THEN** the command fails with the message `wozka watch` gives

### Requirement: Settings are changed by their key
`wozka config set <key> <value>`, `add <key> <value>` and `remove <key> [value]` SHALL change one setting, named as in the file. With `--project`, named by a repo or the key of its Jira project, the key SHALL be one of that project. A key or value the factory does not know SHALL be refused, and the file left as it was.

#### Scenario: A status name
- **WHEN** the developer runs `wozka config set status.review "Code Review" --project github.com/acme/webshop`
- **THEN** the next move to `review` in that project looks for "Code Review"

#### Scenario: The first project
- **WHEN** there is no file, and the developer adds the project `{ repo: github.com/acme/webshop }` and confirms it
- **THEN** the file is made, and only the developer's account can read and change it

#### Scenario: A result that is not valid
- **WHEN** the developer sets `limits.runs.hour` to 50 and the daily limit is 20
- **THEN** it is refused with the message `wozka watch` would give, and the file is unchanged

#### Scenario: Two projects
- **WHEN** two projects are configured and the developer adds a person without `--project`
- **THEN** it is refused, and the message names the projects

#### Scenario: Setting what is there
- **WHEN** the setting has that value already
- **THEN** nothing is written, and the command says so with code 0

### Requirement: Security settings need a confirmation
Every setting SHALL be a security setting except `interval` and a project's `status`. A change of one SHALL be shown as the difference it makes to the file, and applied only on the answer `yes` at a terminal. A setting the list does not name SHALL count as a security setting.

#### Scenario: A person
- **WHEN** the developer adds `rui-acme` to the people of a project
- **THEN** the difference is shown, and the file changes only after the answer `yes`

#### Scenario: Escape: from a script
- **WHEN** a program without a terminal runs `wozka config add people mallory` and writes `yes` to its input
- **THEN** the file is unchanged, and the command says that it needs a terminal
- **AND** control: the same command sets `interval`

#### Scenario: Escape: a new key
- **WHEN** the factory learns a new setting and nobody said whether it protects something
- **THEN** changing it needs a confirmation
- **AND** control: `interval` does not

### Requirement: A person is looked up before being added
Before a person is added, the factory SHALL look up the GitHub login, and the Jira account when an email address or account id is given, and show whom it found. A person who is not found SHALL NOT be added. An email address SHALL count only when exactly one active person has exactly that address.

#### Scenario: Found
- **WHEN** the developer adds `{ github: rui-acme, email: rui@acme.example }`
- **THEN** the login with its id, and the name of the Jira account, are shown before the question

#### Scenario: Not found
- **WHEN** GitHub knows no such login
- **THEN** nothing is asked, and the file is unchanged

#### Scenario: Escape: a display name like the address
- **WHEN** Jira finds only an account whose display name is `rui@acme.example`
- **THEN** the person is not added
- **AND** control: an account with exactly that address is

### Requirement: The rest of the file stays
A change SHALL leave everything outside the changed part of the file as it was, its comments included. When comments in the changed part would be lost, the shown difference SHALL show that. What the file means SHALL differ by exactly the change asked for, and otherwise nothing SHALL be written.

#### Scenario: Comments elsewhere
- **WHEN** the file has a comment above `limits`, and the developer sets `interval`
- **THEN** that comment and the text of `limits` are unchanged

#### Scenario: A file written in another way
- **WHEN** the file is written as one line of JSON, which is valid YAML
- **THEN** the change is made and every other setting has the value it had

### Requirement: Written whole or not at all
The file SHALL hold either the old or the new content at every moment, also when the factory is killed. The content before SHALL be kept beside it. Two changes at the same moment SHALL NOT lose one of them. A file that is a link SHALL be refused.

#### Scenario: Killed while writing
- **WHEN** the command is killed at any moment
- **THEN** the file is valid, with the old or the new content

#### Scenario: Two changes at once
- **WHEN** two processes each set another setting
- **THEN** the file holds both, or one of them failed and said so

#### Scenario: A link
- **WHEN** `config.yaml` is a link to a file elsewhere
- **THEN** nothing is written, and the message says to edit that file by hand

### Requirement: Every change is logged with its source
The factory SHALL log each change with its time, what changed, and its source: the terminal, or the MCP server with the name its client gave and the request, if there was one. At the start of `wozka watch` and before each change of its own, it SHALL log when the file was changed by anything else. The log SHALL be readable by the developer only.

#### Scenario: Through a confirmed request
- **WHEN** the developer confirms a request that came through the MCP server
- **THEN** the log names the change, the MCP server, the name the client gave and the request's id

#### Scenario: Edited by hand
- **WHEN** the developer changed the file with an editor and starts `wozka watch`
- **THEN** the log says that the file was changed outside the factory's commands, and since when

#### Scenario: Escape: a name that forges a line
- **WHEN** a client gives itself a name with a line break and a made-up log entry
- **THEN** the log holds one entry, with the line break made visible
- **AND** control: an ordinary name is logged as it is

### Requirement: When a change counts is said
After a change, the command SHALL say from when it counts. While `wozka watch` runs, for a setting that it reads only at its start, it SHALL say that `wozka watch` has to be started again.

#### Scenario: A person while watching
- **WHEN** `wozka watch` runs and a person is added
- **THEN** the command says that it counts from the next start of `wozka watch`

#### Scenario: A limit
- **WHEN** `wozka watch` runs and `parallel` is changed
- **THEN** the command says that it counts from the next run

### Requirement: A file with a key twice is left alone
When a map in the file holds a key twice, at any level, the command and the MCP server SHALL neither show the settings nor change one. The answer SHALL be the message that `wozka watch` gives, and the file SHALL stay as it was: which of the two is meant is for the developer to say, in an editor.

#### Scenario: Another setting is changed
- **WHEN** a project holds `people` twice, and the developer sets `interval`
- **THEN** the file is unchanged, and the message names `people` and both lines

#### Scenario: Through the MCP server
- **WHEN** `limits` holds `runs` twice, and a session asks for the settings or for a change
- **THEN** it gets the same message, and no request is made
