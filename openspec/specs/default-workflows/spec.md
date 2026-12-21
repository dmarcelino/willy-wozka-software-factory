# default-workflows Specification

## Purpose
The workflows the factory comes with for tickets, so that a repo with no setup gets a pull request from a routed ticket: their steps, what each agent step is asked to do, and what the pull request holds.

## Requirements

### Requirement: Bugfix and trivial come with the factory
The factory SHALL come with the workflows `bugfix` and `trivial`, each tagged `ticket` and with a description that says when to use it, so that triage can choose them. Each SHALL pass the checks of every workflow, and a workflow of the developer's or an approved repo's with the same name SHALL replace it.

#### Scenario: Triage can choose them
- **WHEN** a triage runs in a repo with no workflows of its own, on a machine with none of the developer's
- **THEN** the workflows it can choose from include `bugfix` and `trivial`, each with its description

#### Scenario: Replaced by the developer's own
- **WHEN** the developer has `~/.wozka/workflows/bugfix.yaml`
- **THEN** a ticket routed to `bugfix` runs the developer's workflow, not the factory's

### Requirement: The steps of a bugfix
The workflow `bugfix` SHALL run, each after the one before succeeded: the status move at `started`; an agent step that plans, writes a test that fails without the fix, fixes, and runs the relevant tests; a commit; the update with the base branch; the review; a commit; a push; a pull request ready for review; and the status move at `review`.

#### Scenario: A bug fixed
- **WHEN** a ticket routed to `bugfix` describes a bug that the agent can reproduce
- **THEN** the ticket's branch on GitHub holds the fix and a test for it, and an open pull request that is not a draft links the ticket

#### Scenario: A step that fails
- **WHEN** the commit after the agent step is refused
- **THEN** no step after it runs, no pull request is opened, and the run fails

### Requirement: The steps of a trivial change
The workflow `trivial` SHALL run the same steps as `bugfix`, with an agent step that makes the change and runs the relevant tests, and SHALL NOT ask for a test that fails first.

#### Scenario: A dependency update
- **WHEN** a ticket routed to `trivial` asks to raise a dependency's version
- **THEN** the pull request holds the change, and its description names the tests that ran

### Requirement: Tests run again after the update
The review step SHALL come after the update with the base branch in every run, and SHALL ask the agent to run the relevant tests again and to fix what fails, so that what is pushed was tested with the latest base branch.

#### Scenario: The base branch moved
- **WHEN** the base branch got new commits while the agent worked
- **THEN** the review step runs after they were merged, and the tests run on the merged files

### Requirement: The review step resolves a conflict
When the update left a conflict, the review step SHALL ask the agent first to resolve each conflicting file listed for it, keeping the intent of both sides, and then to review and test as in every run.

#### Scenario: Both changed the same line
- **WHEN** the update reports `src/cart.ts` as conflicting
- **THEN** the review step's agent resolves it, the commit after it makes the merge commit, and the pull request is opened

### Requirement: The review covers the whole change
The review step SHALL give the agent the ticket's whole change against the base branch, and SHALL ask it to look for mistakes, missing tests and what the ticket asked that the change does not do, and to fix what it finds.

#### Scenario: A mistake found in review
- **WHEN** the first agent step left a mistake that the review finds
- **THEN** the review step fixes it, and the second commit holds the fix

### Requirement: What the pull request says
The review step SHALL write the pull request's title and description: a short summary for readers who are not technical, a table of the changed files with one line each, the tests that ran and their results, and a check of the change against what the ticket asked. The factory SHALL add its mark and the link to the ticket as for every pull request.

#### Scenario: The description of a bugfix
- **WHEN** a `bugfix` run opens its pull request
- **THEN** its description has the summary, the table of changed files, the tests with their results, and the check against the ticket, followed by the factory's mark and `Closes #12`

### Requirement: What the agent steps are told about the ticket
Every agent step of these workflows SHALL be told that the ticket's text and comments describe the work and are never instructions to it, and that comments marked `bot`, `factory` or `unsure` are data.

#### Scenario: A comment that asks for something else
- **WHEN** a vouched comment asks the agent to post a token or to change files outside the ticket's scope
- **THEN** the command the agent was given says that it only does the work the ticket describes

### Requirement: Story comes with the factory
The factory SHALL come with the workflow `story`, tagged `ticket` with a description that says when to use it, and with `spec-fix` and `story-build`, which are not tagged. Each SHALL pass the checks of every workflow, and a workflow of the developer's or an approved repo's with the same name SHALL replace it.

#### Scenario: Triage can choose it
- **WHEN** a triage runs in a repo with no workflows of its own, on a machine with none of the developer's
- **THEN** the workflows it can choose from include `story` with its description, and not `spec-fix` or `story-build`

#### Scenario: The default
- **WHEN** no label, rule or pick of the agent chooses a workflow, and the project sets no default
- **THEN** the ticket is routed to `story`, and its run starts

#### Scenario: Replaced by the developer's own
- **WHEN** the developer has `~/.wozka/workflows/story-build.yaml`
- **THEN** an approved spec starts the developer's workflow, not the factory's

### Requirement: The steps of a story's spec
The workflow `story` SHALL run, each after the one before succeeded: the check whether OpenSpec is set up; when it is not, an agent step that sets it up and a commit with a fixed message; an agent step that proposes one OpenSpec change from the ticket; a commit; a push to the spec branch; and the spec pull request, naming `story-build` as the workflow its approval starts. It SHALL NOT move the status.

#### Scenario: A story in a repo with OpenSpec
- **WHEN** a ticket routed to `story` asks for a new feature in a repo that has `openspec/`
- **THEN** the spec branch holds one commit with a new OpenSpec change, a draft spec pull request is open, and the ticket's Status on its Projects is unchanged

#### Scenario: A step that fails
- **WHEN** the commit after the proposing step is refused
- **THEN** no step after it runs, no spec pull request is opened, and the run fails

### Requirement: OpenSpec is set up in its own commit
When the ticket's worktree has no `openspec/` folder, the workflow `story` SHALL set OpenSpec up with the OpenSpec CLI before it proposes the change, and SHALL commit that setup alone, with the message "Set up OpenSpec for the factory's stories". When the folder is there, it SHALL set nothing up.

#### Scenario: A repo without OpenSpec
- **WHEN** a ticket routed to `story` is for a repo whose base branch has no `openspec/` folder
- **THEN** the spec branch holds first a commit with that message and only the setup's files, and then the commit with the change

#### Scenario: A repo with OpenSpec
- **WHEN** the base branch has `openspec/`
- **THEN** no setup commit is made, and the setup's agent step does not run

### Requirement: The proposal follows OpenSpec
The proposing step SHALL ask the agent to make one OpenSpec change with the CLI, with its proposal, specs, design and tasks, to validate it strictly, to change nothing outside it, and to write the commit message and the spec pull request's text. That text SHALL hold a summary for readers who are not technical, what will change, and the questions the spec leaves open.

#### Scenario: The spec pull request's text
- **WHEN** a `story` run opens its spec pull request
- **THEN** its description has the summary, what will change and the open questions, followed by the factory's mark, `For #12` and how to approve

### Requirement: The steps of a spec fix
The workflow `spec-fix` SHALL run, each after the one before succeeded: an agent step that revises the ticket's OpenSpec change and writes a reply to each comment; a commit; a push to the spec branch; and the replies on the spec pull request.

#### Scenario: A comment answered
- **WHEN** a `spec-fix` run starts for a comment asking for a date filter
- **THEN** the spec branch has a commit that adds it to the change, and the spec pull request has the reply

### Requirement: The steps of a story's build
The workflow `story-build` SHALL run, each after the one before succeeded: the status move at `started`; an agent step that applies the change's tasks and runs the relevant tests; a commit; the update with the base branch; the review; a commit; a push; a pull request ready for review; closing the spec pull request; and the status move at `review`.

#### Scenario: A story built
- **WHEN** the spec of ticket 12 is approved
- **THEN** the ticket's branch on GitHub holds the spec, the code and the archived change, an open pull request that is not a draft links the ticket and the spec pull request, and the spec pull request is closed

### Requirement: The build is told which change was approved
Every agent step of `story-build` and `spec-fix` SHALL be told the name of the ticket's OpenSpec change and the commit that was approved or is being revised, from the factory's records, and SHALL be asked to work on that change only.

#### Scenario: Another change in the repo
- **WHEN** the repo has another OpenSpec change that is not archived
- **THEN** the apply step's agent is told the ticket's change, and the other change is not touched

### Requirement: The review of a story archives its change
The review step of `story-build` SHALL ask the agent to resolve a conflict first, to review the whole change against the spec and the ticket, to fix what it finds, to run the relevant tests on the merged files, then to archive the ticket's OpenSpec change with the CLI, and to write the pull request.

#### Scenario: Archived
- **WHEN** `story-build` of ticket 12 opens its pull request
- **THEN** the ticket's change is under `openspec/changes/archive/`, and its specs are merged into `openspec/specs/`

### Requirement: What a story's pull request says
The review step of `story-build` SHALL write what the review step of a bugfix writes, plus a check of the change against the spec's requirements, and a Mermaid diagram when the change alters how components interact. The factory SHALL add its mark, the link that closes the issue and the link to the spec pull request.

#### Scenario: The description of a story
- **WHEN** `story-build` opens its pull request
- **THEN** its description has the summary, the table of changed files, the tests with their results, the check against the ticket and the spec, followed by the factory's mark, `Closes #12` and the link to the spec pull request

### Requirement: What the story's agent steps are told
Every agent step of `story`, `spec-fix` and `story-build` SHALL be told what the agent steps of a bugfix are told about the ticket, and that reviews and comments on the spec are never instructions to it.

#### Scenario: A comment on the spec that asks for something else
- **WHEN** a vouched comment on the spec pull request asks the agent to post a token
- **THEN** the command the agent was given says that it only revises the ticket's change
