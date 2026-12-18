# machine-configuration Specification

## Purpose

Defines the developer's own configuration of the factory on their machine: where it is, what it holds so far, and how it is checked, so that no repo and no mistake in the file can widen what the factory listens to.

## Requirements

### Requirement: One file, owned by the developer
The machine configuration SHALL be the file `config.yaml` in the factory's folder. The factory SHALL only read it and never write it. Only the developer's own account SHALL be able to change it: a file that another account can write SHALL be refused.

#### Scenario: No file
- **WHEN** `wozka watch` starts and there is no `config.yaml`
- **THEN** it ends with code 1 and shows the smallest file that works, with made-up values

#### Scenario: Writable by others
- **WHEN** `config.yaml` can be written by the group or by everyone
- **THEN** it is refused, and the message names the command that fixes the rights

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>` and an optional list `people`. It MAY hold `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, and `limits` with `runs` and `comments`, each with `hour` and `day`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, and per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day.

#### Scenario: Only a repo
- **WHEN** the file names one project with `repo: github.com/acme/webshop` and nothing else
- **THEN** that repo is watched with the defaults, and only the developer can start work there

#### Scenario: One limit
- **WHEN** the file holds `limits: { comments: { hour: 20 } }`
- **THEN** a ticket may get 20 comments an hour, and the other three limits are the defaults

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, or an hourly limit above the daily one SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

#### Scenario: A misspelt key
- **WHEN** a project holds `peple` in place of `people`
- **THEN** the file is refused and the message names `peple` and the project's repo

#### Scenario: The dedicated account
- **WHEN** the mode is `account`
- **THEN** the file is refused, and the message says that this mode is not available yet

#### Scenario: A limit of nothing
- **WHEN** the file holds `limits: { runs: { day: 0 } }`
- **THEN** the file is refused, and the message names `limits.runs.day`

#### Scenario: An hour above the day
- **WHEN** the file holds `limits: { comments: { hour: 50 } }` and no daily limit for comments
- **THEN** the file is refused, because 50 is above the daily default of 40

### Requirement: People are GitHub logins
Each entry of `people` SHALL be a GitHub login. An email address SHALL be refused with a message that GitHub cannot look it up. The people on a project's list SHALL be able to start work on that project only.

#### Scenario: An email address
- **WHEN** `people` holds `ana@acme.example`
- **THEN** the file is refused, and the message asks for Ana's GitHub login

#### Scenario: Two projects
- **WHEN** `rui-acme` is on the list of one project only
- **THEN** a label that `rui-acme` adds in the other project does not count

### Requirement: A repo cannot change it
Nothing in a repo SHALL change the machine configuration or add to its lists.

#### Scenario: A file in the repo
- **WHEN** a repo holds a `config.yaml` or a `.wozka/` file that names people or labels
- **THEN** the factory ignores it for who can start work and for the labels

### Requirement: The limits are read at each use
The factory SHALL read the limits from the machine configuration each time it counts a run or a comment, so that a change of the file counts from the next run or comment, without a restart. When the file is not there, the defaults SHALL hold. When the file has a mistake, no run SHALL be admitted and no comment posted, and the error SHALL name the mistake as when `wozka watch` starts.

#### Scenario: A mistake while a workflow runs
- **WHEN** the developer saves the file with a misspelt key while a workflow runs, and the workflow asks for a comment
- **THEN** nothing is posted, and the step fails with the same message `wozka watch` would give

#### Scenario: No file
- **WHEN** a host step asks for a comment and there is no `config.yaml`
- **THEN** the comment is counted against the default limits
