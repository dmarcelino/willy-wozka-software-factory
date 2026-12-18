# Spec Delta

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, an optional list `people`, and an optional `status` with `started` and `review`. It MAY hold `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, and `author` with `name` and `email`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, no author, and the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`.

#### Scenario: Only a repo
- **WHEN** the file names one project with `repo: github.com/acme/webshop` and nothing else
- **THEN** that repo is watched with the defaults, and only the developer can start work there

#### Scenario: One limit
- **WHEN** the file holds `limits: { comments: { hour: 20 } }`
- **THEN** a ticket may get 20 comments an hour, and the other three limits are the defaults

#### Scenario: An author
- **WHEN** the file holds `author: { name: Ana Lima, email: ana@acme.example }`
- **THEN** the commits of runs have that name and email

#### Scenario: Statuses of a project
- **WHEN** a project holds `status: { review: Code Review }`
- **THEN** `review` looks for "Code Review" only, and `started` for the default "In Progress"

#### Scenario: A list of names
- **WHEN** a project holds `status: { started: [Doing, In Progress] }`
- **THEN** `started` looks for "Doing" first and then "In Progress"

#### Scenario: A moment switched off
- **WHEN** a project holds `status: { started: [] }`
- **THEN** no status is moved for `started` in that project

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, an hourly limit above the daily one, a `parallel` that is not a whole number of at least 1, an `author` without both a name and an email address on one line each, or a status name that is empty, longer than 100 characters or holds a line break SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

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

#### Scenario: A moment the factory does not know
- **WHEN** a project holds `status: { done: Done }`
- **THEN** the file is refused, and the message names `status.done` and the project's repo

#### Scenario: An empty status name
- **WHEN** a project holds `status: { review: [""] }`
- **THEN** the file is refused, and the message names `status.review` and the project's repo

## ADDED Requirements

### Requirement: Statuses are read at each move
The factory SHALL read a project's `status` from the machine configuration at each move, so that a change counts from the next move without a restart. Without a file, the defaults SHALL hold. When the file has a mistake, no status SHALL be moved, and the error SHALL name the mistake as when `wozka watch` starts.

#### Scenario: Changed between two moves
- **WHEN** the developer changes `review` to "Code Review" after a ticket was moved to `started`
- **THEN** the move to `review` of that ticket looks for "Code Review"

#### Scenario: A mistake in the file
- **WHEN** the file holds `status: { started: 7 }` and a move is asked for
- **THEN** the step fails with the message that names `status.started`, and nothing is sent to GitHub
