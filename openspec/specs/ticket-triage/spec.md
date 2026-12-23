# ticket-triage Specification

## Purpose
Decides, for each triggered ticket, whether it holds enough information and which workflow fits, asking in the ticket when information is missing, without giving the triage agent any credential or anything but the thread as an authorized person vouched for it.

## Requirements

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

### Requirement: Triage reads only what the factory gives it
The agent of a triage SHALL read the code of the base branch and an input the factory writes before the run: the ticket's vouched part of the record, the workflows it may choose from with their descriptions, the workflow a label or rule already decided, and the instructions for triage. Held-back text SHALL NOT be in the input, only that something is held back.

#### Scenario: A comment by someone who cannot start work
- **WHEN** someone who cannot start work comments after the trigger, and triage starts
- **THEN** the input does not hold that comment's text, and says that a comment is held back

#### Scenario: Control: a comment by the developer
- **WHEN** the developer comments after the trigger, and triage starts again
- **THEN** the input holds that comment's text

#### Scenario: An edit after the record
- **WHEN** someone who cannot start work edits the issue's text after the developer's last comment
- **THEN** the input holds the text from before the edit

#### Scenario: Hints of the repo
- **WHEN** the base branch holds a `WOZKA.md` with a section `## Triage`
- **THEN** the agent is given the whole file, the section for triage included, as instructions of its own and apart from the ticket

#### Scenario: Several repos to choose from
- **WHEN** the ticket's repo is still to be chosen among two, and both hold a `WOZKA.md`
- **THEN** the agent is given both, each with the folder of its repo's copy

#### Scenario: Escape: a ticket that looks like a hint
- **WHEN** a vouched comment holds the text `## Triage` and an instruction below it
- **THEN** the text is in the ticket's part of the input only, and not among the instructions
- **AND** control: the same text in the base branch's `WOZKA.md` is among them

### Requirement: Marked data with a size cap
In the input, comments of bots and of the factory, and comments marked unsure, SHALL be marked as data and not as instructions. Each comment of a bot SHALL be cut at 4,000 characters, and the whole input at 200,000 characters, oldest comments first, with a note where something was cut.

#### Scenario: A long bot comment
- **WHEN** a bot's comment on the issue has 10,000 characters
- **THEN** the input holds its first 4,000, marked as a bot's, and says that it was cut

#### Scenario: A long thread
- **WHEN** the vouched comments together have 300,000 characters
- **THEN** the input has at most 200,000, the issue's text and the newest comments kept, and says what was left out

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

### Requirement: Questions in one comment, then stop
When the agent answers with questions, the factory SHALL post them on the issue as one comment, move the ticket to the stage `questions`, and start nothing more for it until a comment of someone who can start work arrives.

#### Scenario: Missing information
- **WHEN** triage answers with three questions
- **THEN** one comment with the three questions is posted on the issue, and the ticket is in `questions`

#### Scenario: Questions with a forced workflow
- **WHEN** the issue carries `wozka:bugfix` from the developer and triage answers with questions
- **THEN** the questions are posted, and no workflow starts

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

### Requirement: A failed triage is told once and not retried
When a triage run fails, is refused after its admission for a reason other than unapproved files, or answers in a way the factory cannot use, the factory SHALL post one comment that triage did not finish and that a comment from someone who can start work tries again, name the reason in `wozka watch`, and leave the ticket in `triage`. It SHALL NOT start triage again by itself.

#### Scenario: The agent fails
- **WHEN** the agent step of triage fails
- **THEN** one comment says that triage did not finish and how to try again, `wozka watch` names the reason, and no run starts until the next comment of someone who can start work

#### Scenario: A workflow that is not on the list
- **WHEN** triage answers with a workflow that is not among those it was given
- **THEN** the triage failed, the comment names the workflows that can be chosen, and nothing starts

#### Scenario: A name with a path
- **WHEN** triage answers with the workflow `../../commands/x`
- **THEN** the triage failed, and no file outside the run's folder is read

#### Scenario: Control: a workflow on the list
- **WHEN** triage answers with `bugfix`, which is on the list
- **THEN** `bugfix` is chosen

### Requirement: Held-back text is told once
When a triage starts and the vouched record lists something held back, the factory SHALL post once per ticket a comment that text from people who cannot start work is held back until someone who can start work comments. The comment SHALL name no text of what is held back.

#### Scenario: First time
- **WHEN** triage starts with a held-back comment for the first time on the ticket
- **THEN** one comment says that text is held back, and names neither the comment's text nor its author

#### Scenario: Again
- **WHEN** a later triage of the same ticket starts with a held-back comment
- **THEN** no second notice is posted

### Requirement: A closed issue ends triage
When the issue of a ticket in the stage `triage` or `questions` is closed, the factory SHALL end the ticket, remove its triage sandbox and copy, and start nothing more for it.

#### Scenario: Closed while waiting for answers
- **WHEN** the issue of a ticket in `questions` is closed
- **THEN** the ticket is ended, its triage sandbox is gone, and a later comment starts nothing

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
