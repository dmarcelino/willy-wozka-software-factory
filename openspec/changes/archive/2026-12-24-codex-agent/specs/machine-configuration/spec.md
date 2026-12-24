# Spec Delta

## ADDED Requirements

### Requirement: Mistakes about Codex are refused
A `codex` other than `chatgpt` and `api-key` SHALL be refused, and the message SHALL name the key and both values. There SHALL be no default sign-in: without the key, Codex is off.

#### Scenario: Another value
- **WHEN** the file holds `codex: true`
- **THEN** the file is refused, and the message names `codex`, `chatgpt` and `api-key`

### Requirement: Codex is a security setting
A change of `codex` SHALL wait for the developer's `yes`, because it lets the code of the repos go to OpenAI and uses the developer's plan or money. It SHALL be read again at each start of a run and each step of Codex, so that a change counts without a restart.

#### Scenario: Escape: a session switches Codex on
- **WHEN** a session asks through the MCP server to set `codex` to `chatgpt`
- **THEN** the file is unchanged, and a request waits
- **AND** control: after the developer confirms it in a terminal, the file holds `codex: chatgpt`

#### Scenario: From the plan to the key
- **WHEN** a session asks to change `codex` from `chatgpt` to `api-key`
- **THEN** the file is unchanged, and a request waits

#### Scenario: Switched off during a run
- **WHEN** the developer removes `codex` while a run is at work, and its next step is for Codex
- **THEN** that step fails and names the key, and nothing is sent to OpenAI

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, or with a Jira `tracker` and a list `repos` of that form, with a `repo` an optional list `submodules` of that form, an optional `tracker` with `jira` and `project`, an optional list `people`, an optional list `inform`, an optional `tickets`, an optional `status` with `started` and `review`, and an optional `triage` with `rules` and `default`. It MAY hold `jira`, with the `email` of the account for each Jira site, `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, `budget` with `five_hour`, `weekly` and `runs`, `author` with `name` and `email`, `codex`, and `apps`, with the `id` and an optional `spec_pull_requests` of the GitHub App for each owner. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, a budget of 80 percent of the five-hour limit, 80 percent of the weekly limit and 100 runs in 24 hours, no author, no app, no Codex, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, and the default workflow `story`.

#### Scenario: Only a repo
- **WHEN** the file names one project with `repo: github.com/acme/webshop` and nothing else
- **THEN** that repo is watched with the defaults, and only the developer can start work there

#### Scenario: One limit
- **WHEN** the file holds `limits: { comments: { hour: 20 } }`
- **THEN** a ticket may get 20 comments an hour, and the other three limits are the defaults

#### Scenario: A budget
- **WHEN** the file holds `budget: { weekly: 50 }`
- **THEN** no new run starts from 50% of the weekly limit, and the other two are the defaults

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

#### Scenario: Codex
- **WHEN** the file holds `codex: chatgpt`
- **THEN** workflows can have steps for Codex, which use the ChatGPT plan that the developer signed in to in sbx

#### Scenario: A file without Codex
- **WHEN** the file does not hold `codex`
- **THEN** it means what it meant before, and nothing is sent to OpenAI
