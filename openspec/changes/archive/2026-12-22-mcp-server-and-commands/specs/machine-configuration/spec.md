# Spec Delta

## MODIFIED Requirements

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
