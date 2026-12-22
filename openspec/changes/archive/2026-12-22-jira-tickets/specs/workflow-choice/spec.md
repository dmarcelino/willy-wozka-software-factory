# Spec Delta

## ADDED Requirements

### Requirement: Rules on issue types and components
A rule on `jira_type` SHALL apply when the issue's type has that name, and a rule on `component` when one of its components has it, both as the vouched record holds them. Names SHALL be compared without regard to case. Such a rule SHALL never apply to a ticket on GitHub.

#### Scenario: Escape: a type set by someone else after the trigger
- **WHEN** the rule maps the type "Task" to `trivial`, and someone who cannot start work changes a triggered "Story" to "Task"
- **THEN** the rule does not apply
- **AND** control: when the issue was a "Task" at the trigger, the rule applies

#### Scenario: A GitHub issue of the same project
- **WHEN** issue 12 of the project's repo is triaged
- **THEN** a rule on `component` does not apply, and a rule on a label does

### Requirement: The choice of the repo
The repo of a Jira ticket SHALL be the project's only repo, or else the one of the first rule that names a repo and applies, or else the one triage answered. It SHALL be recorded with the route. Everything that works on code for the ticket SHALL use that repo only.

#### Scenario: One rule for both
- **WHEN** the first rule that applies holds `repo: github.com/acme/api` and `workflow: bugfix`
- **THEN** both are chosen, and triage judges only whether the ticket is complete

#### Scenario: Two rules
- **WHEN** a rule on a component names only a repo, and a later rule on a type names only a workflow, and both apply
- **THEN** the repo comes from the first and the workflow from the second

#### Scenario: The work
- **WHEN** `github.com/acme/app` is chosen for `SHOP-4`
- **THEN** its worktree, branch and pull request are in `github.com/acme/app`, and the comment on the issue names that repo

## MODIFIED Requirements

### Requirement: The layers of the choice
The factory SHALL choose the workflow in this order: a forcing label; otherwise the first rule of the project that names a workflow and whose label, issue type or component the ticket has; otherwise the workflow triage picked; otherwise the project's default. A label or rule SHALL win over triage's pick, also when triage answers with another workflow.

#### Scenario: A forcing label
- **WHEN** the developer added `wozka:bugfix` and triage picks `story`
- **THEN** `bugfix` is chosen

#### Scenario: A rule
- **WHEN** the project has the rule `when: { label: bug }, workflow: bugfix`, the developer added `bug`, and no forcing label is there
- **THEN** `bugfix` is chosen

#### Scenario: Triage picks
- **WHEN** no forcing label and no rule applies, and triage picks `trivial`
- **THEN** `trivial` is chosen

#### Scenario: Nothing fits
- **WHEN** no label or rule applies, and triage answers that no workflow fits
- **THEN** the project's default is chosen, `story` unless the project names another

#### Scenario: A rule on an issue type
- **WHEN** the project has the rule `when: { jira_type: Bug }, workflow: bugfix`, and `PLAT-7` is a "Bug" as last vouched
- **THEN** `bugfix` is chosen, and the comment says that the issue type chose it

### Requirement: Only labels added by someone who can start work count
A forcing label, and a label that a rule names, SHALL count only when its latest addition was by someone who can start work, compared by GitHub's numeric user id or the Jira account id, as the vouched record holds it. A label added after the record SHALL count from the next record.

#### Scenario: Escape: a forcing label by someone else
- **WHEN** someone who cannot start work adds `wozka:trivial` to a ticket and the developer comments
- **THEN** `trivial` is not forced

#### Scenario: Control: a forcing label by the developer
- **WHEN** the developer adds `wozka:trivial` and comments
- **THEN** `trivial` is forced

#### Scenario: Escape: a rule's label by someone else
- **WHEN** the rule maps `bug` to `bugfix` and someone who cannot start work adds `bug`
- **THEN** the rule does not apply

#### Scenario: Control: a rule's label by a listed person
- **WHEN** a person on the project's `people` adds `bug`
- **THEN** the rule applies

#### Scenario: A label added after the record
- **WHEN** the developer adds `wozka:bugfix` while triage runs, without commenting
- **THEN** the running triage is not changed, and the label counts at the next triage

#### Scenario: Escape: a forcing label in Jira by someone else
- **WHEN** someone who cannot start work adds `wozka:trivial` to `PLAT-7`, and the developer comments
- **THEN** `trivial` is not forced
- **AND** control: the same label added by the developer forces it
