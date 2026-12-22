# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: Only tickets that are GitHub issues`
- TO: `### Requirement: Which tickets are moved`

## ADDED Requirements

### Requirement: A Jira issue moves by a transition
For a Jira issue the step SHALL take one transition, to the first name of the moment's list that a transition available to the developer's account leads to. Names SHALL be compared with the name of the status, without regard to case or surrounding spaces. It SHALL NOT go through another status to get there.

#### Scenario: Started
- **WHEN** `PLAT-7` is in "To Do", a transition named "Start work" leads to "In Progress", and `started` is asked for
- **THEN** that transition is taken, and `PLAT-7` is in "In Progress"

#### Scenario: Asked twice
- **WHEN** `started` is asked for again
- **THEN** no change is sent to Jira

#### Scenario: A linked issue
- **WHEN** a terminal spec is linked to `PLAT-7`, and its run asks for `started`
- **THEN** `PLAT-7` is moved

### Requirement: A Jira issue never moves backwards
The step SHALL move a Jira issue only from a status of an earlier category to one of a later, in the order "To do", "In Progress", "Done", or, at `review`, from a status that `started` names to one of the same category. It SHALL never move an issue to a status of the category "Done". In every other case it SHALL leave the status and say so in its result.

#### Scenario: From started to review
- **WHEN** `PLAT-7` is in "In Progress", "In Review" is in the same category, and `review` is asked for
- **THEN** `PLAT-7` moves to "In Review"

#### Scenario: A person moved it further
- **WHEN** a person moved `PLAT-7` to "Testing", which is in the category "In Progress" and in no list of the configuration, and `review` is asked for
- **THEN** `PLAT-7` stays in "Testing", nothing is posted, and the result says so

#### Scenario: Escape: a name that means done
- **WHEN** the configuration holds `status: { review: Released }`, and "Released" is in the category "Done"
- **THEN** the issue is not moved, and the comment names "Released" and says that the factory does not move a ticket to done
- **AND** control: a status "Released" of the category "In Progress" is taken

### Requirement: Without a fitting transition Jira is told
When a move would be allowed and no available transition leads to a status of the moment's list, or it asks for a field, the step SHALL leave the status, post one comment on the issue that names the statuses it looked for, and succeed. It SHALL post it once per ticket and moment. The ticket's stage SHALL move as if the status had.

#### Scenario: No such status
- **WHEN** the workflow of `PLAT-7` has no "In Review", "Review" or "Code Review", and `review` is asked for
- **THEN** one comment names the three, the step succeeds, and the ticket is in the stage `review`

#### Scenario: Repeated
- **WHEN** the step is repeated
- **THEN** no second comment is posted

#### Scenario: A transition that asks for a field
- **WHEN** the only fitting transition needs a field without a default
- **THEN** it is not taken, and the comment names the field

#### Scenario: Jira gives no answer
- **WHEN** Jira refuses the call for the transitions, or gives no answer
- **THEN** the step fails with Jira's reason, and repeating it does the rest

## MODIFIED Requirements

### Requirement: Which tickets are moved
The step SHALL move statuses only for a ticket that is an issue or a pull request on GitHub, a Jira issue, or work with a linked Jira issue. For a pull request ticket it SHALL move the items whose content is that pull request, as it does for an issue. For any other ticket it SHALL succeed, change nothing, and say so.

#### Scenario: A Jira ticket
- **WHEN** the step is asked for on the worktree of `PLAT-7`
- **THEN** the issue `PLAT-7` is moved in Jira, and nothing is sent to GitHub

#### Scenario: A pull request on a Project
- **WHEN** Dependabot's pull request 51 is on a Project with a Status field, and a `pr-check` run moves the status at `started`
- **THEN** the item of pull request 51 moves to "In Progress"

#### Scenario: Escape: the issue a pull request closes
- **WHEN** pull request 51 says `Closes #13`, and issue 13 is on the same Project
- **THEN** issue 13's item is not changed
- **AND** control: the item of pull request 51 is changed

### Requirement: A terminal spec has no status to move
For a terminal spec without a linked Jira issue, the step SHALL succeed, send nothing to GitHub, and say that the ticket has no issue. `status --to review` SHALL still move the ticket from `build` to `review`.

#### Scenario: From the terminal
- **WHEN** `story-build` of `spec-export-orders` moves the status at `started`
- **THEN** nothing is sent, the step succeeds, and its result says that the ticket has no issue
