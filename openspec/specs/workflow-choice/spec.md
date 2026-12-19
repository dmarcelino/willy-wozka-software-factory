# workflow-choice Specification

## Purpose
Chooses the workflow for a triaged ticket in layers (a forcing label, the project's rules, the triage agent's pick, a default), says in the ticket what was chosen and why, and starts the chosen workflow.

## Requirements

### Requirement: The workflows that can be chosen
The workflows that can be chosen for a ticket SHALL be those in the folder of the triage run that are tagged `ticket` and have a `description`. The description SHALL be the "use this when" text that triage reads. A workflow without the tag SHALL NOT be chosen by a label, a rule, triage or the default.

#### Scenario: A worker
- **WHEN** the developer's folder holds a one-step workflow `reviewer` without the tag `ticket`
- **THEN** it is not on triage's list, and a label `wozka:reviewer` is a failed triage

#### Scenario: The developer's own workflow
- **WHEN** the developer adds `hotfix.yaml` tagged `ticket` with a description
- **THEN** triage's list holds `hotfix` with that description

### Requirement: The layers of the choice
The factory SHALL choose the workflow in this order: a forcing label; otherwise the first rule of the project whose label the ticket carries; otherwise the workflow triage picked; otherwise the project's default. A label or rule SHALL win over triage's pick, also when triage answers with another workflow.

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

### Requirement: A forcing label is the trigger label, a colon, and the workflow
A label of the form `<trigger label>:<workflow>`, such as `wozka:bugfix`, SHALL force that workflow when someone who can start work added it. The trigger label SHALL be that of the machine configuration. Two such labels SHALL make the triage fail with both named.

#### Scenario: Another trigger label
- **WHEN** the trigger label is `ana-bot` and the developer added `ana-bot:bugfix`
- **THEN** `bugfix` is forced

#### Scenario: Two forcing labels
- **WHEN** the developer added `wozka:bugfix` and `wozka:story`
- **THEN** the triage failed, and the comment names both labels

#### Scenario: A workflow that cannot be chosen
- **WHEN** the developer added `wozka:nothing`, and no workflow `nothing` is tagged `ticket`
- **THEN** the triage failed, and the comment names the workflows that can be chosen

### Requirement: Only labels added by someone who can start work count
A forcing label, and a label that a rule names, SHALL count only when its latest addition was by someone who can start work, compared by GitHub's numeric user id, as the vouched record holds it. A label added after the record SHALL count from the next record.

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

### Requirement: The choice is said in the ticket
When a workflow is chosen, the factory SHALL post one comment on the issue that names the workflow and why: the label, the rule, triage's reason, or that nothing fitted and the default was taken. Triage's reason SHALL go through the rules for outgoing text.

#### Scenario: Chosen by triage
- **WHEN** triage picks `bugfix` with a reason that mentions `@ana`
- **THEN** one comment names `bugfix` and the reason, and the mention notifies nobody

#### Scenario: Chosen by a label
- **WHEN** `bugfix` is forced by `wozka:bugfix`
- **THEN** the comment says that the label chose it

### Requirement: The chosen workflow starts
After the comment, the factory SHALL record the workflow and how it was chosen, move the ticket to the stage `spec`, end its triage sandbox, and start the chosen workflow for the same event in the ticket's worktree, with a branch named from the issue's vouched title.

#### Scenario: Routed
- **WHEN** `bugfix` is chosen for issue 12 titled "Cart total wrong"
- **THEN** the ticket is in `spec`, its triage sandbox is gone, and a run of `bugfix` starts in a worktree on `wozka/12-cart-total-wrong`

#### Scenario: The run is not admitted at once
- **WHEN** the routed run finds the machine full
- **THEN** it starts at a later pass, for the same event, and no second comment is posted
