# Spec Delta

## ADDED Requirements

### Requirement: Mistakes about apps are refused
A name under `apps` that is no GitHub login, an owner that is there twice in any case, an `id` that is not a whole number of at least 1, a `spec_pull_requests` that is not `true` or `false`, and any other key there SHALL be refused with the key. A private key or token in the file SHALL be refused without showing it, with the command that stores a key.

#### Scenario: No id
- **WHEN** the file holds `apps: { acme: {} }`
- **THEN** it is refused, and the message names `apps.acme.id`

#### Scenario: A repo in place of an owner
- **WHEN** the file holds `apps: { acme/webshop: { id: 123456 } }`
- **THEN** it is refused, and the message says that an owner is expected

#### Scenario: The key in the file
- **WHEN** an entry holds `key: "-----BEGIN RSA PRIVATE KEY-----..."`
- **THEN** the file is refused, the message names `wozka app-key`, and no part of the value is shown

### Requirement: The apps are a security setting
A change of `apps` SHALL wait for the developer's confirmation, as every security setting.

#### Scenario: Escape: a session names an app
- **WHEN** a session asks through the MCP server to set `apps.acme` to another app
- **THEN** the file stays as it was, and a request waits for the developer
- **AND** control: once the developer confirms the request, the file holds the app

### Requirement: The apps are read at each use
The factory SHALL read `apps` again for each step that posts and before each run, so that a change counts from the next one.

#### Scenario: Taken out
- **WHEN** the developer removes the app of `acme` while `wozka watch` runs
- **THEN** the next comment in a repo of `acme` is posted under the developer's account

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, or with a Jira `tracker` and a list `repos` of that form, with a `repo` an optional list `submodules` of that form, an optional `tracker` with `jira` and `project`, an optional list `people`, an optional list `inform`, an optional `tickets`, an optional `status` with `started` and `review`, and an optional `triage` with `rules` and `default`. It MAY hold `jira`, with the `email` of the account for each Jira site, `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, `author` with `name` and `email`, and `apps`, with the `id` and an optional `spec_pull_requests` of the GitHub App for each owner. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, no author, no app, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, and the default workflow `story`.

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

#### Scenario: An app
- **WHEN** the file holds `apps: { acme: { id: 123456 } }`
- **THEN** that app posts the factory's comments in every repo of `github.com/acme`, and does not open spec pull requests

#### Scenario: A file without an app
- **WHEN** the file does not hold `apps`
- **THEN** it means what it meant before, and the factory posts under the developer's account
