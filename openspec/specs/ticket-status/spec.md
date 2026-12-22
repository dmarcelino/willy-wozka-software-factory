# ticket-status Specification

## Purpose

Moves a ticket's status in its tracker at the factory's own moments, starting work and opening the code pull request, so that people who plan with a board see where the factory is, without the factory ever moving a ticket backwards or to "Done".

## Requirements

### Requirement: Two moments, each mapped to a status
The factory SHALL know two moments of a ticket: `started`, when it starts executing the spec, and `review`, when it has opened the code pull request. Each moment SHALL be mapped to a list of status names per project. There SHALL be no moment that moves a ticket to "Done".

#### Scenario: The defaults
- **WHEN** a project's configuration names no statuses
- **THEN** `started` looks for "In Progress", and `review` looks for "In Review", "Review" and "Code Review", in that order

#### Scenario: Another moment
- **WHEN** the step is asked to move a ticket to `done`
- **THEN** it is refused as a usage error, and nothing is read from or sent to GitHub

### Requirement: Workflows ask for a move with a host step
A step of a workflow that runs on the host SHALL be able to ask for a move with the factory's own program, naming only the moment. The ticket SHALL be the one whose worktree the step is started in. The step SHALL take no text written by an agent, and SHALL print its result in a form for programs.

#### Scenario: From a workflow
- **WHEN** a workflow's host step asks for `started` in the worktree of the ticket for issue 12
- **THEN** issue 12's Status is moved, and the result names each Project and what happened there

#### Scenario: Outside a ticket's worktree
- **WHEN** the step is started in a folder that is not the worktree of an open ticket
- **THEN** it fails, and nothing is read from or sent to GitHub

### Requirement: The Status field of each Project the issue is on
For a ticket that is a GitHub issue, the step SHALL set, on every GitHub Project the issue is on and the token can see, the single-select field named `Status` to the first name of the moment's list that the field has as an option. Names SHALL be compared without regard to case or surrounding spaces.

#### Scenario: One Project
- **WHEN** issue 12 is on one Project whose Status has the options "Todo", "In Progress", "In Review" and "Done", and its Status is "Todo", and `started` is asked for
- **THEN** its Status becomes "In Progress"

#### Scenario: The second name fits
- **WHEN** the field has "Review" but not "In Review", and `review` is asked for with the default names
- **THEN** its Status becomes "Review"

#### Scenario: Two Projects
- **WHEN** issue 12 is on two Projects that both have "In Progress"
- **THEN** both items are moved, each by the rules on its own

### Requirement: Never backwards
The step SHALL move an item only when its Status is empty, or when its current option comes before the target option in the order of the field's options. Otherwise it SHALL leave the item as it is. Asking again for the same moment SHALL change nothing.

#### Scenario: A person moved it further
- **WHEN** an item's Status is "Done", which comes after "In Progress", and `started` is asked for
- **THEN** its Status stays "Done", and the result says that it was further already

#### Scenario: Review before started
- **WHEN** `review` was set and then `started` is asked for
- **THEN** the Status stays at the review option

#### Scenario: Asked twice
- **WHEN** `started` is asked for twice
- **THEN** the second time no change is sent to GitHub

#### Scenario: A status the configuration does not name
- **WHEN** an item's Status is "Blocked", placed between "Todo" and "In Progress" on the board, and `started` is asked for
- **THEN** its Status becomes "In Progress"

### Requirement: Nothing fits is not a failure
When the issue is on no Project the token can see, a Project has no single-select field named `Status`, or the field has none of the moment's names, the step SHALL change nothing there, post no comment, and succeed. Its result SHALL name each such Project and the names it looked for.

#### Scenario: No Project
- **WHEN** issue 12 is on no Project
- **THEN** the step succeeds, changes nothing, and says that the issue is on no Project the token can see

#### Scenario: No such column
- **WHEN** the Project's Status has only "Todo" and "Done", and `review` is asked for
- **THEN** nothing changes, no comment is posted, and the result names the Project and the three names looked for

#### Scenario: A moment switched off
- **WHEN** the project's configuration has an empty list for `started`
- **THEN** the step reads nothing from GitHub and says that `started` is switched off for the project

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

### Requirement: Only the ticket's own issue is changed
The step SHALL change only Project items whose content is the ticket's own issue, found from the factory's records. Nothing in the worktree, the repo or the output of an agent SHALL choose the issue, the Project, the field or the option.

#### Scenario: Escape: an item of another issue
- **WHEN** issue 13 is on the same Project as issue 12, and the step runs for the ticket of issue 12
- **THEN** issue 13's item is not changed

#### Scenario: Escape: a mapping in the repo
- **WHEN** the worktree holds a file `.wozka/status.yaml` that maps `started` to "Done"
- **THEN** the file is ignored and the configured or default names are used

### Requirement: A failed call fails the step
When GitHub refuses a call or gives no answer, the step SHALL fail with GitHub's message and the Project concerned. Items moved before the failure SHALL stay moved, and repeating the step SHALL finish the rest.

#### Scenario: GitHub refuses the update
- **WHEN** GitHub refuses the change of the item's field
- **THEN** the step fails, and its message names the Project and what GitHub said

#### Scenario: Repeated after a failure
- **WHEN** the step failed on the second of two Projects and is repeated
- **THEN** the first is left as it is and the second is moved

### Requirement: A developer's spec moves its spec pull request
For a developer's spec on GitHub, the step SHALL move the Project items whose content is the spec pull request, at `started` and at `review`, as for a pull request that is a ticket. It SHALL NOT move the items of the code pull request or of an issue the spec names.

#### Scenario: Started
- **WHEN** spec pull request 57 is on a Project with a Status field, and `story-build` moves the status at `started`
- **THEN** the item of pull request 57 moves to "In Progress"

#### Scenario: Escape: an issue named in the spec
- **WHEN** the description of spec pull request 57 says `Closes #13`, and issue 13 is on the same Project
- **THEN** issue 13's item is not changed
- **AND** control: the item of pull request 57 is changed

### Requirement: A terminal spec has no status to move
For a terminal spec without a linked Jira issue, the step SHALL succeed, send nothing to GitHub, and say that the ticket has no issue. `status --to review` SHALL still move the ticket from `build` to `review`.

#### Scenario: From the terminal
- **WHEN** `story-build` of `spec-export-orders` moves the status at `started`
- **THEN** nothing is sent, the step succeeds, and its result says that the ticket has no issue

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
