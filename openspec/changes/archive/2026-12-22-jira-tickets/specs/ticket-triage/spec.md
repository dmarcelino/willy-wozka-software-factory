# Spec Delta

## ADDED Requirements

### Requirement: Triage among several repos
When a project has several repos and no rule names the ticket's repo, the triage agent SHALL read a copy of the base branch of each of them, and an input that names them. It SHALL be able to choose only among the factory's and the developer's own workflows. When it cannot tell the repo, it SHALL ask.

#### Scenario: Two repos
- **WHEN** `SHOP-4` is triaged in a project with the repos `github.com/acme/api` and `github.com/acme/app`
- **THEN** the agent finds a folder with the code of each, and the input names both and which folder is which

#### Scenario: A rule named the repo
- **WHEN** a rule maps the component "Billing" to `github.com/acme/api`, and `SHOP-4` has that component
- **THEN** the agent reads only that repo, and that repo's approved workflows can be chosen too

#### Scenario: Files that wait for approval
- **WHEN** one of the two repos holds `.archon/` content that the developer has not approved
- **THEN** no triage runs, the ticket is told once that the factory waits, and `wozka watch` names that repo and the command

#### Scenario: Unclear
- **WHEN** triage answers with the question which application is meant
- **THEN** the question is posted, and no repo is recorded

## MODIFIED Requirements

### Requirement: A trigger starts triage
When a ticket that is a GitHub issue or a Jira issue is triggered, the factory SHALL start a run of the workflow `triage` for the trigger event, through the engine, in the ticket's triage sandbox. No worktree and no sandbox for work SHALL be made for it.

#### Scenario: A labelled and assigned issue
- **WHEN** the developer adds the trigger label to issue 12 and assigns it to themselves
- **THEN** a run of `triage` starts for the trigger event in a triage sandbox, and the ticket has no worktree

#### Scenario: The developer's own triage
- **WHEN** the developer's `workflows` folder holds a `triage.yaml`
- **THEN** that workflow runs in place of the factory's

#### Scenario: A Jira issue
- **WHEN** the developer triggers `PLAT-7` of a project with one repo
- **THEN** a run of `triage` starts for the trigger event, with a copy of that repo's base branch

### Requirement: The answer is a fixed form, read as data
The agent SHALL answer with files in the folder of the triage sandbox that it can write to: either questions, or a workflow with why. When the ticket's repo is still to be chosen, the workflow SHALL come with one of the repos the agent was given, and otherwise with none. The factory SHALL read only those named files, as data, refuse a link or a file larger than 64 KB, and treat any other answer as a failed triage.

#### Scenario: Questions
- **WHEN** the agent answers with questions
- **THEN** the factory takes the questions' text from the answer and posts it, and runs nothing it says

#### Scenario: A link as the answer
- **WHEN** the answer file is a link to a file outside the folder
- **THEN** the factory does not follow it, and the triage failed

#### Scenario: Control: a plain answer file
- **WHEN** the same answer is a plain file in the folder
- **THEN** the factory reads it

#### Scenario: Both or neither
- **WHEN** the answer holds both questions and a workflow, or neither
- **THEN** the triage failed

#### Scenario: Escape: a repo that is not on the list
- **WHEN** triage among `github.com/acme/api` and `github.com/acme/app` answers with `github.com/acme/secrets`
- **THEN** the triage failed, and no worktree is made of any repo
- **AND** control: the answer `github.com/acme/api` is taken

#### Scenario: No repo named
- **WHEN** triage among two repos answers with a workflow and no repo
- **THEN** the triage failed

### Requirement: An answer starts triage again
On a ticket in the stage `triage` or `questions` with no active run, a comment event, also one of a person who can inform, SHALL start triage again, on the thread as the record of that comment holds it. Several comment events that wait SHALL start one triage, for the newest, and the earlier ones SHALL be done with it.

#### Scenario: The developer answers
- **WHEN** the ticket is in `questions` and the developer answers in a comment
- **THEN** triage starts again, and its input holds the answer

#### Scenario: Someone else answers
- **WHEN** the ticket is in `questions` and someone who cannot start work answers
- **THEN** nothing starts, and the factory says once that it holds text back

#### Scenario: Two answers
- **WHEN** the developer comments twice before the next pass
- **THEN** one triage starts, for the second comment, and both comment events are done

#### Scenario: A colleague answers in Jira
- **WHEN** the ticket `PLAT-7` is in `questions` and a colleague who can edit the issue answers
- **THEN** triage starts again, and its input holds that answer
