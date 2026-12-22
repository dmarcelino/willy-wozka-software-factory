# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: People are GitHub logins`
- TO: `### Requirement: People are named by their GitHub login`

## ADDED Requirements

### Requirement: Mistakes about Jira are refused
The factory SHALL refuse, naming the key and the project, a site that is not `<name>.atlassian.net`, a tracker whose site has no entry under `jira`, a project key that Jira would not allow, a Jira project named by two entries, `repos` without a tracker, `repo` and `repos` together, a repo in two entries, `inform` or `tickets` without a tracker, a rule whose `repo` is not one of the entry's, and a trigger label with a space when a tracker is configured.

#### Scenario: A site without an account
- **WHEN** a project names `acme.atlassian.net`, and `jira` has no entry for it
- **THEN** the file is refused, and the message names the site and the key `jira`

#### Scenario: A list without a tracker
- **WHEN** a project holds `repos` and no `tracker`
- **THEN** the file is refused, because an issue on GitHub belongs to its own repo

#### Scenario: A trigger label Jira cannot hold
- **WHEN** the trigger label is `start work`, and a project has a tracker
- **THEN** the file is refused, and the message says that a label in Jira has no spaces

### Requirement: Who can inform is configured per project
`inform` SHALL be a list of names of Jira project roles whose direct members can answer triage's questions. Without the key, those who can edit the issue can. An empty list SHALL mean that only people who can start work can.

#### Scenario: A role
- **WHEN** a project holds `inform: [Analysts]`
- **THEN** a direct member of the role "Analysts" can answer triage's questions, and a colleague who can edit issues and is not in it cannot

#### Scenario: Switched off
- **WHEN** a project holds `inform: []`
- **THEN** a colleague's answer is held back, and Jira is not asked for anyone's rights

### Requirement: Required tickets are configured per project
`tickets` SHALL hold `required`, which is true or false, the name of the issue type as `type`, and optional `components` and `fields`, a map of Jira's field ids to values as Jira takes them. `type` SHALL be there when `required` is true. `fields` SHALL be refused when it sets the project, type, summary, description, labels or assignee.

#### Scenario: Required
- **WHEN** a project holds `tickets: { required: true, type: Task, components: [Shop] }`
- **THEN** issues the factory creates there are of the type "Task" with the component "Shop"

#### Scenario: Labels by the back door
- **WHEN** a project holds `tickets: { required: true, type: Task, fields: { labels: [wozka] } }`
- **THEN** the file is refused, and the message names `tickets.fields.labels`

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, or with a Jira `tracker` and a list `repos` of that form, an optional `tracker` with `jira` and `project`, an optional list `people`, an optional list `inform`, an optional `tickets`, an optional `status` with `started` and `review`, and an optional `triage` with `rules` and `default`. It MAY hold `jira`, with the `email` of the account for each Jira site, `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, and `author` with `name` and `email`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, no author, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, and the default workflow `story`.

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

#### Scenario: A Jira project
- **WHEN** the file holds `jira: { acme.atlassian.net: { email: ana@acme.example } }`, and a project with `repo: github.com/acme/platform` and `tracker: { jira: acme.atlassian.net, project: PLAT }`
- **THEN** the issues of `PLAT` are read for that repo with the defaults, and the repo's own issues and pull requests are read as before

#### Scenario: Several repos
- **WHEN** a project holds `repos: [github.com/acme/api, github.com/acme/app]` and a tracker
- **THEN** both repos are read on GitHub, and triage chooses the repo of each Jira ticket

#### Scenario: A file of an earlier version
- **WHEN** the file holds none of the keys for Jira
- **THEN** it means what it meant before, and nothing is read from Jira

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds, a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, an hourly limit above the daily one, a `parallel` that is not a whole number of at least 1, an `author` without both a name and an email address on one line each, a status name that is empty, longer than 100 characters or holds a line break, or a triage rule without exactly one `when` of the kind `label`, `jira_type` or `component`, or without a `workflow` or a `repo`, or a workflow name that is not a plain name SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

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
- **WHEN** a project without a tracker holds `triage: { rules: [{ when: { jira_type: Bug }, workflow: bugfix }] }`
- **THEN** the file is refused, and the message names `triage.rules[0].when.jira_type`, the project's repo and the missing `tracker`

#### Scenario: A property no rule knows
- **WHEN** a project holds `triage: { rules: [{ when: { priority: High }, workflow: bugfix }] }`
- **THEN** the file is refused, and the message names `triage.rules[0].when.priority` and the project's repo

#### Scenario: A workflow name with a path
- **WHEN** a project holds `triage: { default: ../story }`
- **THEN** the file is refused, and the message names `triage.default` and the project's repo

### Requirement: People are named by their GitHub login
Each entry of `people` SHALL be a GitHub login, or a map with the login as `github` and, for a project with a Jira tracker, either `email` or the Jira account id as `jira`. An email address without a login SHALL be refused with a message that GitHub cannot look it up. The people on a project's list SHALL be able to start work on that project only.

#### Scenario: An email address
- **WHEN** `people` holds `ana@acme.example`
- **THEN** the file is refused, and the message asks for Ana's GitHub login

#### Scenario: Two projects
- **WHEN** `rui-acme` is on the list of one project only
- **THEN** a label that `rui-acme` adds in the other project does not count

#### Scenario: A person in both systems
- **WHEN** a project with a tracker holds `people: [{ github: rui-acme, email: rui@acme.example }]`
- **THEN** Rui can start work on that project's GitHub issues and pull requests and on its Jira issues

#### Scenario: A login only
- **WHEN** a project with a tracker holds `people: [rui-acme]`
- **THEN** Rui can start work on GitHub only, and `wozka watch` says at its start that no Jira account is known for `rui-acme`
