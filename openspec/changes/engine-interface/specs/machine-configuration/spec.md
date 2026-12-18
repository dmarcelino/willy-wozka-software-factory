# Spec Delta

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>` and an optional list `people`. It MAY hold `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, and `author` with `name` and `email`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, and no author.

#### Scenario: Only a repo
- **WHEN** the file names one project with `repo: github.com/acme/webshop` and nothing else
- **THEN** that repo is watched with the defaults, and only the developer can start work there

#### Scenario: One limit
- **WHEN** the file holds `limits: { comments: { hour: 20 } }`
- **THEN** a ticket may get 20 comments an hour, and the other three limits are the defaults

#### Scenario: An author
- **WHEN** the file holds `author: { name: Ana Lima, email: ana@acme.example }`
- **THEN** the commits of runs have that name and email

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, an hourly limit above the daily one, a `parallel` that is not a whole number of at least 1, or an `author` without both a name and an email address on one line each SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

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

#### Scenario: No runs at a time
- **WHEN** the file holds `parallel: 0`
- **THEN** the file is refused, and the message names `parallel`

#### Scenario: An author without an email address
- **WHEN** the file holds `author: { name: Ana Lima }`
- **THEN** the file is refused, and the message names `author.email`

## ADDED Requirements

### Requirement: Read at each start
The factory SHALL read `parallel` and `author` from the machine configuration at each start of a run, so that a change counts from the next run without a restart. When the file has a mistake, no run SHALL start, and the error SHALL name the mistake as when `wozka watch` starts.

#### Scenario: The limit is raised
- **WHEN** two runs are active under `parallel: 2`, and the developer saves the file with `parallel: 3`
- **THEN** the next start for another ticket is not refused for the limit
