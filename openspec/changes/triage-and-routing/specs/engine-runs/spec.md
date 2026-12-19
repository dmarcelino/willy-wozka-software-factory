# Spec Delta

## ADDED Requirements

### Requirement: A triage run in the triage sandbox
A start for triage SHALL run the workflow in the ticket's triage sandbox, with its copy of the base branch as the folder Archon works in, after the same checks and admission as any run. It SHALL make no worktree and no sandbox for work, and give the run the places of the factory's input and of the agent's answer, and nothing else. Host steps SHALL refuse to act from a triage's copy.

#### Scenario: A triage start
- **WHEN** a triage of issue 12 is started through the engine
- **THEN** Archon works in the copy of the triage sandbox, the run is recorded for the trigger event with the workflow `triage`, and no worktree exists for the ticket

#### Scenario: Escape: a triage that reaches for a host step
- **WHEN** the developer's `triage.yaml` has a step that runs `wozka host-step comment` in the copy
- **THEN** the step fails, because the copy is not the worktree of a ticket, and nothing is posted

#### Scenario: Control: the same step in a worktree
- **WHEN** the same step runs in the worktree of a routed ticket
- **THEN** the comment is posted

### Requirement: Unapproved content is told on the ticket
When a run is refused because the repo has content the developer has not approved, the factory SHALL post one comment on the ticket that it waits for the developer to approve the repo's files on their machine, once per ticket and content, and `wozka watch` SHALL name the command that approves. A comment from someone who can start work SHALL then start the ticket again.

#### Scenario: Not approved at triage
- **WHEN** the base branch holds `.archon/config.yaml` that the developer has not approved, and a ticket is triggered
- **THEN** one comment on the issue says that the factory waits for the developer's approval on their machine, and `wozka watch` names `wozka approve github.com/acme/webshop`

#### Scenario: The same content again
- **WHEN** the developer comments without approving, and the run is refused for the same content
- **THEN** no second comment is posted

#### Scenario: Approved, then a comment
- **WHEN** the developer approves the content and comments on the issue
- **THEN** triage starts
