# developer-spec Specification

## Purpose

A spec the developer wrote, handed to the factory as a spec pull request on GitHub or from the terminal: what counts as one, the light check, which commit is built, what is said, and how such a ticket ends.

## Requirements

### Requirement: A spec pull request is a developer's spec
A triggered pull request SHALL be a developer's spec when every file it changes, against the merge base with its base branch as the factory's own git finds it, is under `openspec/changes/`, or under `openspec/` when the base branch has no `openspec/` folder. Such a ticket SHALL NOT be triaged and SHALL NOT be a pull request ticket.

#### Scenario: A draft with one change
- **WHEN** the developer triggers draft pull request 57, which adds only `openspec/changes/export-orders/`
- **THEN** the factory checks the spec and does not triage it, read its CI or start `pr-check`

#### Scenario: A repo without OpenSpec
- **WHEN** the base branch has no `openspec/` and pull request 57 adds `openspec/config.yaml` and `openspec/changes/export-orders/`
- **THEN** it is a developer's spec

#### Scenario: Escape: the settings of a repo with OpenSpec
- **WHEN** the base branch has `openspec/` and pull request 57 changes `openspec/config.yaml` and adds a change
- **THEN** it is not a developer's spec, and it is decided as a pull request ticket
- **AND** control: without the change to `openspec/config.yaml` it is a developer's spec

#### Scenario: Not ready to be a spec
- **WHEN** pull request 57 adds a change and also changes `src/orders.ts`
- **THEN** it is a pull request ticket, as before this change

### Requirement: The light check of a spec
Before a developer's spec is built, the factory SHALL check, from its own git and without a model, that the commit adds exactly one change folder under `openspec/changes/` outside `archive/`, with a plain name; changes no other change; holds `proposal.md` and `tasks.md` with at least one open task; holds no link or submodule; and is at most 1 MB in all.

#### Scenario: Complete enough
- **WHEN** the change `export-orders` has `proposal.md`, `tasks.md` with three open tasks, and a spec
- **THEN** the check passes

#### Scenario: Two changes
- **WHEN** the branch adds `openspec/changes/export-orders/` and `openspec/changes/import-orders/`
- **THEN** the check fails and names both

#### Scenario: Nothing left to do
- **WHEN** every task of `tasks.md` is checked
- **THEN** the check fails and says that the change has no open task

#### Scenario: Escape: a link in the change
- **WHEN** `openspec/changes/export-orders/specs` is a link to a folder outside the change
- **THEN** the check fails, names the link, and nothing it points to is read
- **AND** control: a real folder passes

#### Scenario: Escape: a change named with a path
- **WHEN** the branch adds a folder whose name is not a plain name, such as one starting with a dot
- **THEN** the check fails, and the name is not used in a path, a branch or a comment
- **AND** control: `export-orders` passes

#### Scenario: Too large
- **WHEN** the change's files hold 3 MB in all
- **THEN** the check fails and says the cap

### Requirement: A failed check is said and checked again on a comment
When the check of a spec pull request fails, the factory SHALL post one comment on it listing each failed point, start nothing, and keep the ticket in `triage`. A comment from someone who can start work SHALL check again, at the head the factory reads then. A trigger again SHALL start nothing.

#### Scenario: Fixed and asked again
- **WHEN** the check failed for a missing `tasks.md`, the developer pushes it and comments "please build"
- **THEN** the factory checks the new head, and it passes

#### Scenario: Escape: a comment of someone who cannot start work
- **WHEN** a colleague who is not on the list comments after a failed check
- **THEN** nothing is checked and nothing starts
- **AND** control: the same comment from the developer checks again

### Requirement: The spec built is the vouched commit
The factory SHALL build a developer's spec from the head commit recorded with the trigger, or for a check after a comment, the head read at that check. A commit pushed to the spec branch after that SHALL NOT be taken.

#### Scenario: Escape: a push after the trigger
- **WHEN** the developer triggers pull request 57 at commit `a1`, and someone pushes `b2` to its branch before the build starts
- **THEN** the code branch starts from `a1`, and `b2` is not in it
- **AND** control: with no later push, the code branch starts from `a1`, which is the head

### Requirement: The start of the build is said
When the check passes, the factory SHALL post one comment on the spec pull request that names the change and the commit it builds, says that later pushes to the spec branch are not taken and that changes go through the code pull request, and that the spec pull request will be closed once the code pull request exists. It SHALL then admit a run of `story-build` for the event.

#### Scenario: Started
- **WHEN** the check of pull request 57 passes at commit `a1`
- **THEN** the pull request gets the comment once, naming `export-orders` and `a1`, and a run of `story-build` starts

### Requirement: No approval for a developer's spec
A developer's spec SHALL be built without a spec run, a spec pull request of the factory's or an approval.

#### Scenario: No approval asked
- **WHEN** a developer's spec passes its check
- **THEN** the ticket never enters `spec-approval`, and no comment asks for an approval

### Requirement: The terminal route starts a spec
`wozka spec start <repo> <name>` SHALL record a ticket keyed `spec-<name>` in a repo of the machine configuration, create its worktree on the branch `wozka/spec-<name>` from the latest base branch together with its sandbox, and print the worktree's folder. It SHALL refuse a name that is not plain or that a ticket of the repo uses, before anything is made.

#### Scenario: Started
- **WHEN** the developer runs `wozka spec start github.com/acme/webshop export-orders`
- **THEN** the folder of the worktree is printed, and `wozka shell spec-export-orders` opens its sandbox

#### Scenario: Name in use
- **WHEN** a ticket `spec-export-orders` exists in that repo
- **THEN** the command exits with an error and makes nothing

#### Scenario: A repo not configured
- **WHEN** the repo is not in the machine configuration
- **THEN** the command exits with an error and makes nothing

### Requirement: The terminal route hands a spec over
`wozka spec hand-off <name>` SHALL check the worktree's `.git` file, commit the files under `openspec/` with a fixed message, make the light check on that commit, and record a `handed-over` event. It SHALL refuse, committing nothing, when a file outside `openspec/` changed or a changed file is a link, and say what.

#### Scenario: Handed over
- **WHEN** the developer wrote `openspec/changes/export-orders/` in the worktree and runs `wozka spec hand-off export-orders`
- **THEN** the files are committed, the check passes, and `wozka watch` starts `story-build` for the event

#### Scenario: Escape: a file outside the spec
- **WHEN** the worktree also has a new `.github/workflows/ci.yaml`
- **THEN** nothing is committed, the command names the file and exits with an error
- **AND** control: without that file the spec is committed

#### Scenario: Escape: a link in the spec
- **WHEN** `openspec/changes/export-orders/notes.md` is a link to a file of the developer's home
- **THEN** nothing is committed and the link is named
- **AND** control: a real file is committed

#### Scenario: Escape: a changed `.git` file
- **WHEN** a program in `wozka shell` changed the worktree's `.git` file
- **THEN** the command refuses, nothing is committed, and the file is named
- **AND** control: with the file as the factory made it, the spec is committed

#### Scenario: A failed check
- **WHEN** the change has no `tasks.md`
- **THEN** the commit is kept, no event is recorded, and the command says what is missing and exits with an error

#### Scenario: Handed over again after a failed build
- **WHEN** the `story-build` run of `spec-export-orders` failed, and the developer runs `wozka spec hand-off export-orders` again
- **THEN** files under `openspec/` changed since are committed, the light check is made again on that commit without requiring an open task, and a new `handed-over` event is recorded

#### Scenario: Escape: a spec the first check refuses, handed over again
- **WHEN** after a failed build the developer adds a second change, or removes `proposal.md`, and runs `wozka spec hand-off export-orders` again
- **THEN** the commit is kept, no event is recorded, and the command says what is wrong and exits with an error
- **AND** control: with the spec fixed, it is handed over

#### Scenario: The code pull request is open
- **WHEN** the code pull request of `spec-export-orders` is open
- **THEN** the command refuses and says to comment on the pull request instead

#### Scenario: `wozka watch` is not running
- **WHEN** the spec is handed over while no `wozka watch` runs
- **THEN** the command says that the build starts when `wozka watch` runs

### Requirement: A terminal spec is dropped
`wozka spec drop <name>` SHALL end a terminal ticket whose code pull request does not exist yet, removing its sandbox, worktree, local branch and Archon's folders. It SHALL refuse while a run of the ticket is active and once its code pull request exists.

#### Scenario: Dropped
- **WHEN** the developer runs `wozka spec drop export-orders` before handing it over
- **THEN** the ticket ends and its worktree and sandbox are gone

#### Scenario: Pull request open
- **WHEN** the code pull request of `spec-export-orders` is open
- **THEN** the command refuses and says to close the pull request instead

### Requirement: The code pull request is the record of a terminal spec
A terminal spec SHALL get no spec pull request. Its code pull request SHALL be its first thread on GitHub, and its comments and reviews SHALL follow the review loop as for any pull request the factory opened.

#### Scenario: Review
- **WHEN** a colleague with write access submits a review on the code pull request of `spec-export-orders`
- **THEN** a run of `review-fix` starts

### Requirement: The commands explain themselves
`wozka spec` and each of its commands SHALL follow the shared rules of the command line: help, usage errors, exit codes, and `--json` for scripts.

#### Scenario: Help
- **WHEN** the developer runs `wozka help spec`
- **THEN** the three commands are listed with what each does
