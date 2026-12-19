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
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, an optional list `people`, an optional `status` with `started` and `review`, and an optional `triage` with `rules` and `default`. It MAY hold `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, and `author` with `name` and `email`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, no author, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, and the default workflow `story`.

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

#### Scenario: Triage rules of a project
- **WHEN** a project holds `triage: { rules: [{ when: { label: bug }, workflow: bugfix }], default: trivial }`
- **THEN** a ticket with the label `bug` from someone who can start work gets `bugfix`, and one where nothing fits gets `trivial`

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, an hourly limit above the daily one, a `parallel` that is not a whole number of at least 1, an `author` without both a name and an email address on one line each, a status name that is empty, longer than 100 characters or holds a line break, or a triage rule without exactly one `when` of the kind `label` and a `workflow`, or a workflow name that is not a plain name SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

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

#### Scenario: A rule on a Jira issue type
- **WHEN** a project holds `triage: { rules: [{ when: { jira_type: Bug }, workflow: bugfix }] }`
- **THEN** the file is refused, and the message names `triage.rules[0].when.jira_type` and the project's repo

#### Scenario: A workflow name with a path
- **WHEN** a project holds `triage: { default: ../story }`
- **THEN** the file is refused, and the message names `triage.default` and the project's repo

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

### Requirement: Read at each start
The factory SHALL read `parallel` and `author` from the machine configuration at each start of a run, so that a change counts from the next run without a restart. When the file has a mistake, no run SHALL start, and the error SHALL name the mistake as when `wozka watch` starts.

#### Scenario: The limit is raised
- **WHEN** two runs are active under `parallel: 2`, and the developer saves the file with `parallel: 3`
- **THEN** the next start for another ticket is not refused for the limit

### Requirement: Statuses are read at each move
The factory SHALL read a project's `status` from the machine configuration at each move, so that a change counts from the next move without a restart. Without a file, the defaults SHALL hold. When the file has a mistake, no status SHALL be moved, and the error SHALL name the mistake as when `wozka watch` starts.

#### Scenario: Changed between two moves
- **WHEN** the developer changes `review` to "Code Review" after a ticket was moved to `started`
- **THEN** the move to `review` of that ticket looks for "Code Review"

#### Scenario: A mistake in the file
- **WHEN** the file holds `status: { started: 7 }` and a move is asked for
- **THEN** the step fails with the message that names `status.started`, and nothing is sent to GitHub

### Requirement: Triage settings are read at each triage
The factory SHALL read a project's `triage` from the machine configuration at each triage, so that a change counts from the next triage without a restart. A rule or default naming a workflow that cannot be chosen SHALL make that triage fail, with the name in the comment and in `wozka watch`.

#### Scenario: Changed while watching
- **WHEN** `wozka watch` runs and the developer adds a rule for the label `bug`
- **THEN** the next triage applies the rule

#### Scenario: A default that does not exist yet
- **WHEN** nothing fits and the default `story` is not among the workflows that can be chosen
- **THEN** the triage failed, and the comment and `wozka watch` name `story`
