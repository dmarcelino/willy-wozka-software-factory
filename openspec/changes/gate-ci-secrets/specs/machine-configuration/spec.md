# Spec Delta

## MODIFIED Requirements

### Requirement: What it holds so far
The file SHALL hold a list `projects`, each with one `repo` of the form `github.com/<owner>/<name>`, or with a Jira `tracker` and a list `repos` of that form, with a `repo` an optional list `submodules` of that form, an optional `tracker` with `jira` and `project`, an optional list `people`, an optional list `inform`, an optional `tickets`, an optional `status` with `started` and `review`, an optional `triage` with `rules` and `default`, and an optional `ci_secrets`. It MAY hold `jira`, with the `email` of the account for each Jira site, `trigger` with `label` and `mode`, `labels` with `approved`, `interval` in seconds, `limits` with `runs` and `comments`, each with `hour` and `day`, `parallel`, `budget` with `five_hour`, `weekly` and `runs`, `author` with `name` and `email`, `codex`, and `apps`, with the `id` and an optional `spec_pull_requests` of the GitHub App for each owner. Defaults: the trigger label `wozka`, the mode `label+assignee`, the approval label `approved`, 30 seconds, per ticket 5 runs an hour, 20 runs a day, 10 comments an hour and 40 comments a day, 5 runs at a time, a budget of 80 percent of the five-hour limit, 80 percent of the weekly limit and 100 runs in 24 hours, no author, no app, no Codex, the statuses "In Progress" for `started` and "In Review", "Review" or "Code Review" for `review`, no triage rules, the default workflow `story`, and no accepted risk for secrets in CI.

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

#### Scenario: Secrets in CI accepted
- **WHEN** a project holds `ci_secrets: accepted`
- **THEN** runs start in its repos also when their CI gives secrets to the factory's branches without a gate

#### Scenario: A file without it
- **WHEN** a project does not hold `ci_secrets`
- **THEN** no run starts in a repo of it whose CI gives secrets to the factory's branches without a gate

## ADDED Requirements

### Requirement: Mistakes about secrets in CI are refused
A `ci_secrets` with another value than `accepted`, or outside a project, SHALL be refused with the key, the project and the one value that is allowed.

#### Scenario: Another value
- **WHEN** a project holds `ci_secrets: true`
- **THEN** the file is refused, and the message names the project and says to write `accepted` or to remove the key
