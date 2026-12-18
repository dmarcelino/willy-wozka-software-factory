# Spec Delta

## ADDED Requirements

### Requirement: A paused ticket is named
`wozka watch` SHALL say on standard error, once per pause while it runs, which ticket of a watched repo is paused, whether for runs or for comments, and the command that ends the pause. It SHALL say it for a pause that began while it was not running, at its first pass.

#### Scenario: Paused during a pass
- **WHEN** a host step pauses ticket 12 while `wozka watch` runs
- **THEN** within one interval a line on standard error names the repo, ticket 12, that it was paused for comments, and `wozka resume`, and no later pass of that `wozka watch` repeats it

#### Scenario: Paused before the start
- **WHEN** `wozka watch` starts while a ticket is paused
- **THEN** the line is printed at its first pass
