# Spec Delta

## ADDED Requirements

### Requirement: The ticket of a developer's spec
Before each run of a developer's spec, the factory SHALL write `.wozka/in/ticket.json` from the spec pull request's vouched record, with the same marks and caps as for an issue. For a terminal spec it SHALL write no `ticket.json`, and SHALL remove one left in `.wozka/in/`.

#### Scenario: From a spec pull request
- **WHEN** a run of `story-build` starts for spec pull request 57
- **THEN** `.wozka/in/ticket.json` holds pull request 57's title, text and comments as last vouched

#### Scenario: Escape: a ticket file left in the worktree
- **WHEN** a file `.wozka/in/ticket.json` was written in the worktree of `spec-export-orders` before its handoff
- **THEN** it is gone when the agent of `story-build` starts
- **AND** control: a run of spec pull request 57 finds the factory's `ticket.json`

### Requirement: The spec input of a developer's spec
For a developer's spec, `.wozka/in/spec.json` SHALL name the change and the commit taken from the developer, from the factory's records and git, the spec pull request when there is one, and that the spec was written by the developer.

#### Scenario: From the terminal
- **WHEN** a run of `story-build` starts for `spec-export-orders`
- **THEN** `.wozka/in/spec.json` names `export-orders`, the handoff's commit and no pull request

### Requirement: A failed build of a developer's spec is told
When a run of a developer's spec fails or reaches its time limit before its code pull request exists, the factory SHALL post one comment on the spec pull request, or for a terminal spec say it in `wozka watch` only, with how to start it again: a comment from someone who can start work on GitHub, or `wozka spec hand-off` again from the terminal. Nothing SHALL be tried again by itself.

#### Scenario: On GitHub
- **WHEN** the apply step of the `story-build` run of spec pull request 57 fails
- **THEN** pull request 57 gets the comment once, and a comment from the developer starts `story-build` again in the same worktree

#### Scenario: From the terminal
- **WHEN** the apply step of the `story-build` run of `spec-export-orders` fails
- **THEN** nothing is posted on GitHub, `wozka watch` says why and that `wozka spec hand-off export-orders` starts it again
