# Spec Delta

## ADDED Requirements

### Requirement: The code pull request of a developer's spec
The step that opens the pull request SHALL, for a developer's spec, open it from the factory's own branch, ready for review, with the factory's mark and, for a spec pull request, the link to it, and SHALL add no closing words. It SHALL NOT take the spec pull request for the code pull request.

#### Scenario: Escape: the spec pull request found by its branch
- **WHEN** `story-build` of spec pull request 57 opens its pull request
- **THEN** a new pull request from `wozka/57-export-orders` is opened, and pull request 57 is not recorded as the code pull request
- **AND** control: a second call for the same ticket finds the code pull request it opened

### Requirement: The push of a developer's spec goes to the factory's branch
The step `push` SHALL push a developer's spec ticket only to the factory's own branch of its worktree, also when the spec pull request comes from a fork, and never to the spec's branch.

#### Scenario: Escape: a fork's spec
- **WHEN** `story-build` pushes for spec pull request 58 from a fork
- **THEN** GitHub has the factory's branch `wozka/58-<title>` in the repo, and nothing is sent to the fork
- **AND** control: a pull request ticket of piece 18 from a fork is still refused before the push connects

### Requirement: The spec pull request of a developer's spec is closed
The step that closes the spec pull request SHALL, for a developer's spec on GitHub, close that pull request once the code pull request is recorded, with one comment that links the code pull request, and SHALL leave its branch. For a terminal spec it SHALL succeed with nothing.

#### Scenario: Closed
- **WHEN** `story-build` of spec pull request 57 opened code pull request 61
- **THEN** pull request 57 is closed without a merge with one comment linking 61, and its branch `ana/export-orders` is on GitHub

#### Scenario: From the terminal
- **WHEN** `story-build` of `spec-export-orders` calls the step
- **THEN** it succeeds with `nothing`

### Requirement: Comments of a developer's spec go on its spec pull request
For a developer's spec on GitHub, the factory's notices SHALL go on the spec pull request until the code pull request exists, and on the code pull request after.

#### Scenario: A notice before the code
- **WHEN** a notice of the factory concerns spec pull request 57 before its code pull request exists
- **THEN** pull request 57 gets it
