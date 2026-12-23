# Spec Delta

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, or with a Jira `tracker` and a list `repos` of that form, with a `repo` an optional list `submodules` of that form, an optional `tracker` with `jira` and `project`, an optional list `people`, an optional list `inform`, an optional `tickets`, an optional `status` with `started` and `review`, and an optional `triage` with `rules` and `default`. It MAY hold `jira`, with the `email` of the account for each Jira site, `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, and `author` with `name` and `email`. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, no author, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, and the default workflow `story`.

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

#### Scenario: A superproject
- **WHEN** a project holds `repo: github.com/acme/platform` and `submodules: [github.com/acme/platform-api, github.com/acme/platform-app]`
- **THEN** tickets of `github.com/acme/platform` work on the three repos, by the one list `people` of that project

## ADDED Requirements

### Requirement: Mistakes about submodules are refused
The factory SHALL refuse, naming the project, `submodules` beside `repos`, a submodule that is not of the form `github.com/<owner>/<name>`, one that is the project's own `repo`, and one that is named twice or in another project, as its `repo`, in its `repos` or in its `submodules`. An empty list SHALL mean the same as none.

#### Scenario: A repo with a project of its own
- **WHEN** `github.com/acme/platform-api` is in the `submodules` of one project and the `repo` of another
- **THEN** the file is refused, and the message names both

#### Scenario: Beside a list of repos
- **WHEN** a project holds `repos` and `submodules`
- **THEN** the file is refused, because the factory could not know which repo has the submodules

### Requirement: The list of submodules is a security setting
A change of `submodules` through a command SHALL need the confirmation of a security setting, because it decides which code agents read and change.

#### Scenario: Escape: a session adds a repo
- **WHEN** a session asks through the MCP server to add `github.com/acme/secrets` to a project's `submodules`
- **THEN** the file is unchanged, and a request waits for the developer
- **AND** control: once the developer confirms it in a terminal, the repo is in the list
