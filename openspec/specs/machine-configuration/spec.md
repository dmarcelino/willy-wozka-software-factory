# machine-configuration Specification

## Purpose

Defines the developer's own configuration of the factory on their machine: where it is, what it holds so far, and how it is checked, so that no repo and no mistake in the file can widen what the factory listens to.

## Requirements

### Requirement: One file, owned by the developer
The machine configuration SHALL be the file `config.yaml` in the factory's folder. The factory SHALL write it only for a change that `wozka config` or a confirmed request makes, or that the MCP server makes to a setting that is no security setting. Only the developer's own account SHALL be able to change it: a file that another account can write SHALL be refused.

#### Scenario: No file
- **WHEN** `wozka watch` starts and there is no `config.yaml`
- **THEN** it ends with code 1 and shows the smallest file that works, with made-up values

#### Scenario: Writable by others
- **WHEN** `config.yaml` can be written by the group or by everyone
- **THEN** it is refused, and the message names the command that fixes the rights

#### Scenario: Escape: a run changes nothing
- **WHEN** `wozka watch` handles tickets from the trigger to the merge
- **THEN** `config.yaml` is the same file with the same content as before
- **AND** control: `wozka config set interval 60` changes it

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

### Requirement: Mistakes are refused, not guessed
A key the factory does not know, a value of the wrong kind, a repo named twice, an empty label, the same name for the trigger and the approval label, an interval under 10 seconds or over one day (86,400 seconds), a mode other than `label+assignee` and `label`, a limit that is not a whole number of at least 1, an hourly limit above the daily one, a `parallel` that is not a whole number of at least 1, an `author` without both a name and an email address on one line each, a status name that is empty, longer than 100 characters or holds a line break, or a triage rule without exactly one `when` of the kind `label`, `jira_type` or `component`, or without a `workflow` or a `repo`, or a workflow name that is not a plain name SHALL be refused with the key and where it is, such as the project's repo. Nothing SHALL be watched then.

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

#### Scenario: Escape: an interval that nearly stops the factory
- **WHEN** a session asks through the MCP server to set `interval` to 86401
- **THEN** it is refused, the message names the highest value, and the file stays as it was
- **AND** control: 86400 is accepted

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

### Requirement: A key that is there twice is refused
A file in which one map holds the same key twice SHALL be refused at every level, wherever the factory reads it. Two spellings of the same key, such as with and without quotes, SHALL count as the same. The message SHALL name the key and the line of each, and SHALL NOT show their values. Nothing SHALL be watched then.

#### Scenario: At the top
- **WHEN** the file holds `interval: 30` in line 3 and `"interval": 60` in line 9
- **THEN** it is refused, and the message names `interval` and the lines 3 and 9

#### Scenario: Escape: a second list of people
- **WHEN** a project holds `people: [rui-acme]` and further down `people: [mallory]`
- **THEN** the file is refused, and `mallory` cannot start work
- **AND** control: with one `people` that holds both names, the file is accepted

#### Scenario: The same owner twice
- **WHEN** `apps` holds `acme` twice, in the same spelling and with two ids
- **THEN** the file is refused, and the factory posts with neither app

#### Scenario: One line of JSON
- **WHEN** the file is one line of JSON in which `limits` holds `runs` twice
- **THEN** it is refused, and the message names `runs`

#### Scenario: Added while the watcher runs
- **WHEN** `wozka watch` runs and the developer saves a file with `limits` twice
- **THEN** no run starts and no comment is posted until the file is corrected, and the message says why

### Requirement: The same key in different places is allowed
The factory SHALL refuse a key only when the same map holds it twice. The same key in two maps, text that looks like a key, and a key that overrides a merged value SHALL NOT count as double.

#### Scenario: Two projects
- **WHEN** two projects each hold `people`, and `runs` and `comments` each hold `hour`
- **THEN** the file is accepted

#### Scenario: Text that looks like a key
- **WHEN** a comment, a quoted text or a text over several lines holds `interval: 60`, and the file sets `interval` once
- **THEN** the file is accepted, with that one value

#### Scenario: A merged value
- **WHEN** a project takes over another one with `<<: *shop` and sets its own `repo`
- **THEN** the file is accepted, and its own `repo` counts

### Requirement: A key that cannot be checked is refused
When a key is written in a form in which the factory cannot tell whether it is there twice, the file SHALL be refused. The message SHALL say that a key has to be written as `name: value`, and SHALL name the key when the factory knows it.

#### Scenario: Another form for a key
- **WHEN** a project holds `people: [rui-acme]`, and further down the form with a question mark, `? people`
- **THEN** the file is refused, and the message asks to write each key as `name: value`

### Requirement: Mistakes about the budget are refused
A share of the budget SHALL be a whole number from 1 to 100, and `runs` a whole number from 1. Another value or an unknown key under `budget` SHALL be refused with its place in the file.

#### Scenario: A share of nothing
- **WHEN** the file holds `budget: { five_hour: 0 }`
- **THEN** it is refused, and the message names `budget.five_hour` and what it can be

#### Scenario: A fraction
- **WHEN** the file holds `budget: { weekly: 0.8 }`
- **THEN** it is refused, and the message says that it is a percentage from 1 to 100

### Requirement: The budget is a security setting
A change of `budget` SHALL wait for the developer's `yes`. It SHALL be read again at each start of a run and each agent step, so that a change counts without a restart.

#### Scenario: Escape: a session raises the budget
- **WHEN** a session asks through the MCP server to set `budget.weekly` to 100
- **THEN** the file is unchanged, and a request waits
- **AND** control: after the developer confirms it in a terminal, the file holds 100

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

### Requirement: Mistakes about secrets in CI are refused
A `ci_secrets` with another value than `accepted`, or outside a project, SHALL be refused with the key, the project and the one value that is allowed.

#### Scenario: Another value
- **WHEN** a project holds `ci_secrets: true`
- **THEN** the file is refused, and the message names the project and says to write `accepted` or to remove the key
