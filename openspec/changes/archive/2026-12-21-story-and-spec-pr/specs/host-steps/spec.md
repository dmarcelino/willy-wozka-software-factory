# Spec Delta

## MODIFIED Requirements

### Requirement: Only the ticket's branch is pushed
The factory SHALL push the commits of a ticket only to the branch recorded for it, or, when the step asks for the spec, only to the ticket's spec branch. It SHALL push no other branch, tag or internal reference, and SHALL NOT use force. It SHALL refuse the ticket's base branch and the branch that is the default on GitHub at that moment.

#### Scenario: First push
- **WHEN** the branch of a ticket is pushed for the first time
- **THEN** GitHub has that branch with the ticket's commits, and nothing else is new there

#### Scenario: An agent left another branch name
- **WHEN** files in the worktree name another branch or another repo
- **THEN** the push goes to the recorded branch of the recorded repo

#### Scenario: The default branch
- **WHEN** a ticket works on an existing branch that has become the default branch on GitHub
- **THEN** the push is refused

#### Scenario: Nothing new
- **WHEN** GitHub already has the last commit of the ticket
- **THEN** nothing is pushed, and the caller is told so

#### Scenario: The spec
- **WHEN** a workflow pushes the spec of ticket 12, whose branch is `wozka/12-export-orders`
- **THEN** only `wozka/12-export-orders-spec` changes on GitHub, and the last commit pushed to it is recorded

## ADDED Requirements

### Requirement: The step for the spec pull request
A host step SHALL open the ticket's spec pull request, with the text of an agent from a file in `.wozka/out/`, and SHALL take the workflow that its approval starts as an argument of the workflow, never from a file of the agent. It SHALL fail when the spec branch was not pushed.

#### Scenario: From a workflow
- **WHEN** `story` calls the step with `--then story-build`
- **THEN** a draft pull request from the spec branch is open, and `story-build` is recorded as the workflow its approval starts

#### Scenario: Not pushed
- **WHEN** the step runs before the spec branch was pushed
- **THEN** the step fails with what GitHub says, and no pull request is opened

### Requirement: The step that closes the spec pull request
A host step SHALL close the ticket's recorded spec pull request once the ticket's code pull request is recorded, with one comment that links the code pull request. It SHALL fail when no code pull request is recorded, and SHALL succeed with nothing when the ticket has no open spec pull request.

#### Scenario: No code pull request yet
- **WHEN** the step runs before the ticket's code pull request was opened
- **THEN** the step fails, and the spec pull request stays open

#### Scenario: A ticket without a spec
- **WHEN** a workflow of the developer's calls the step for a ticket routed to `bugfix`
- **THEN** the step succeeds with `nothing`

### Requirement: A commit with a fixed message
The step that commits SHALL take a message from the workflow instead of a file of the agent, when the workflow gives one, and SHALL follow the same rules as any commit.

#### Scenario: The setup of OpenSpec
- **WHEN** `story` commits the setup with `--message`
- **THEN** the commit has exactly that message, and a `commit.md` the agent left is not used

### Requirement: Replies on the spec pull request
The step `reply` SHALL post on the ticket's open spec pull request, with the same rules as on the code pull request, when the workflow asks for the spec. The ids it may answer SHALL be the vouched review comments of that spec pull request.

#### Scenario: Escape: a reply to a comment of the code pull request
- **WHEN** a `spec-fix` agent writes a reply to a review comment of another pull request of the ticket
- **THEN** the step posts nothing and fails
- **AND** control: a reply to a vouched review comment of the spec pull request is posted

### Requirement: The check whether OpenSpec is set up
A host step SHALL say whether the ticket's worktree has an `openspec/` folder, without following a link, as a result a workflow can test. A link or any other file in the place of the folder SHALL fail the step.

#### Scenario: Set up
- **WHEN** the worktree has the folder `openspec/`
- **THEN** the step answers that it is set up

#### Scenario: Escape: a link in its place
- **WHEN** an earlier agent step replaced `openspec` with a link to a folder of the developer's
- **THEN** the step fails and names the link, and nothing of the developer's folder is read
- **AND** control: a real folder answers that it is set up
