# superproject-pull-requests Specification

## Purpose
Defines how the work on a ticket of a superproject leaves the machine as one pull request per changed repo, how these are reviewed and fixed together, and how the ticket ends with the last of them.

## Requirements

### Requirement: One commit per changed repo
The step that commits SHALL make one commit in each repo of the ticket whose files changed, with the same author and message, and none in the others. When the commit of one repo is refused, none SHALL be made in any. Names in a refusal SHALL start with the folder of their repo.

#### Scenario: Two of three
- **WHEN** an agent changed `libs/api/src/orders.ts` and `docs/orders.md` of the superproject
- **THEN** `platform-api` and the superproject have one new commit each, and `platform-app` has none

#### Scenario: One refused
- **WHEN** an agent also changed `libs/app/.github/workflows/test.yml`
- **THEN** nothing is committed in any repo, and the refusal names `libs/app/.github/workflows/test.yml`

#### Scenario: Killed between two commits
- **WHEN** the factory is killed after the commit in one repo and before the next, and the step is repeated
- **THEN** each repo has its change in exactly one commit

### Requirement: The submodules' pointers are left alone
No commit of the factory SHALL change which commit of a submodule the superproject points to, or `.gitmodules`. What a merge of the base branch brings SHALL be kept.

#### Scenario: A submodule changed
- **WHEN** the work of ticket 12 is committed in `platform-api`
- **THEN** the superproject's commit names the same commit of `libs/api` as its base branch does

#### Scenario: Escape: a pointer set by an agent
- **WHEN** an agent runs `git add libs/api` and commits in the sandbox
- **THEN** the superproject's branch on the host still points to the base branch's commit
- **AND** control: a file the agent changed beside it is committed

### Requirement: The review sees one change
The files that `update` writes for the review SHALL cover all repos of the ticket: `change.diff` with the change of each, and `conflict.json` with every conflicting file, each named from the superproject's folder. The step SHALL print `conflict` when one repo conflicts, `updated` when a base branch was merged in one, and otherwise `current`.

#### Scenario: Two repos changed
- **WHEN** ticket 12 changed `src/orders.ts` in `platform-api` and `docs/orders.md` in the superproject
- **THEN** `change.diff` holds `libs/api/src/orders.ts` and `docs/orders.md`

### Requirement: Each changed repo is pushed
The step that pushes SHALL push, for each repo in which the ticket has a change against its base branch, that repo's branch with that repo's token. It SHALL first check every repo by the rules for a push. When one is refused or has moved on GitHub, nothing SHALL be pushed to any, and the repo SHALL be named.

#### Scenario: Unchanged repos
- **WHEN** ticket 12 changed only `platform-api`
- **THEN** only `platform-api` has the branch `wozka/12-export-orders` on GitHub

#### Scenario: Moved in one
- **WHEN** a colleague pushed a commit to the ticket's branch in `platform-app`, and the step runs with changes in both submodules
- **THEN** nothing is pushed to either, and the step fails and names `github.com/acme/platform-app`

#### Scenario: Escape: a secret in one repo
- **WHEN** the commit in `platform-app` holds the value of a level 4 secret
- **THEN** nothing is pushed to `platform-api` either
- **AND** control: without it both are pushed

### Requirement: One pull request per changed repo
The step that opens the pull request SHALL open one in each repo that has a pushed change, or find the one that is open there, with the agent's one title and text. It SHALL go through the submodules in the order of `.gitmodules` and end with the superproject. It SHALL fail when no repo has a change.

#### Scenario: Two pull requests
- **WHEN** ticket 12 changed `platform-api` and the superproject
- **THEN** each has one open pull request with the same title and text, and both are recorded for ticket 12

#### Scenario: Killed after the first
- **WHEN** the factory is killed after the first was opened, and the step is repeated
- **THEN** the first is found and the second is opened, and there are two

#### Scenario: Only a submodule changed
- **WHEN** ticket 12 changed only `platform-api`
- **THEN** there is one pull request, in `platform-api`, and none in the superproject

### Requirement: The pull requests of a ticket link each other
Each pull request of a ticket with several repos SHALL hold the factory's mark, a link to the ticket with no closing word, and links to the ticket's pull requests that were opened before it. The superproject's SHALL say that the pointers to the submodules are not changed. Text of an agent SHALL NOT be able to leave these out.

#### Scenario: The second
- **WHEN** pull request 7 of `platform-api` is open, and that of the superproject is opened for issue 12
- **THEN** the superproject's holds links to `acme/platform#12` and `acme/platform-api#7`, and no `Closes`

#### Scenario: A story
- **WHEN** `story-build` opens the pull requests of a ticket whose spec pull request is 40 of the superproject
- **THEN** each links `acme/platform#40`, and the comment that closes pull request 40 links each of them

### Requirement: The spec is in the superproject
The spec of a story SHALL be pushed to the superproject's repo only. The push of a spec SHALL be refused, and name the repo, when a submodule of the ticket has a change, committed or not.

#### Scenario: A story
- **WHEN** `story` of ticket 12 proposes its change
- **THEN** the spec pull request is in `github.com/acme/platform`, and no submodule's repo has a new branch

#### Scenario: Escape: code beside the spec
- **WHEN** the proposing agent also changed `libs/api/src/orders.ts`
- **THEN** no spec is pushed, and the step names `github.com/acme/platform-api`
- **AND** control: without that change the spec is pushed

### Requirement: A developer's spec builds in every repo
A developer's spec of a superproject, from a pull request or from the terminal, SHALL be built with the worktrees of all listed submodules, and SHALL give one pull request per changed repo. `wozka spec start` SHALL refuse a repo that is listed as a submodule, and name its superproject.

#### Scenario: From the terminal
- **WHEN** the developer runs `wozka spec start github.com/acme/platform export-orders`
- **THEN** the folder it prints holds the code of the listed submodules

#### Scenario: A submodule's repo
- **WHEN** the developer runs `wozka spec start github.com/acme/platform-api export-orders`
- **THEN** the command makes nothing, and names `github.com/acme/platform`

### Requirement: A handoff keeps submodules out of the spec
The first handoff of a spec SHALL be refused when a submodule has a change. A handoff after a failed build SHALL leave the changes in the submodules for the next build, commit none of them, and name them.

#### Scenario: The first handoff
- **WHEN** the developer changed a file in `libs/api` and runs `wozka spec hand-off export-orders` for the first time
- **THEN** nothing is handed over, and the command names the submodule

#### Scenario: After a failed build
- **WHEN** the build failed and left changes in `libs/api`, and the developer runs `wozka spec hand-off export-orders` again
- **THEN** the spec is handed over, the command names `libs/api`, and the next build finds the changes there

### Requirement: One fix run for all pull requests
A fix run SHALL be given the vouched reviews and comments of all open pull requests of the ticket, each with its repo and number, and SHALL do the waiting reviews and comments of all of them. Two pull requests with the same number in two repos SHALL never be taken for one.

#### Scenario: Two reviews
- **WHEN** a review waits on `acme/platform-api#7` and another on `acme/platform-app#7`
- **THEN** one run of `review-fix` starts, its input holds both with their repos, and both events are done with it

### Requirement: Replies go to the right pull request
For a ticket with several repos, each reply SHALL name the repo of its review comment, and SHALL be posted there only when the record has that comment in that repo. The general answer SHALL be posted on each open pull request with a review or comment that the run was given, and when none has one, on the oldest open pull request.

#### Scenario: Escape: the same id in another repo
- **WHEN** a reply names a comment's id with a repo in which the record has no such comment
- **THEN** nothing is posted anywhere, and the step names the id and the repo
- **AND** control: with the comment's own repo the reply is posted

#### Scenario: No repo named
- **WHEN** a reply of such a ticket names no repo
- **THEN** nothing is posted, and the step fails and says so

### Requirement: A fix run can open a missing pull request
After its push, a fix run SHALL open a pull request in each repo of the ticket that has a pushed change and no open pull request. It SHALL take the agent's text when there is one, and otherwise the ticket's vouched title and a sentence of the factory's. In every other case the step SHALL succeed and change nothing.

#### Scenario: Another repo
- **WHEN** a review on `platform-api` leads the agent to change `platform-app` for the first time
- **THEN** `platform-app` gets a pull request that links the ticket and the open one

#### Scenario: A ticket with one repo
- **WHEN** a fix run of such a ticket reaches the step
- **THEN** nothing is asked of GitHub, and the step succeeds with `nothing`

### Requirement: A merge of one leaves the others open
A merge of one of several pull requests, while another is open, SHALL NOT end the ticket and SHALL cancel no run. Once no run is active, the factory SHALL delete the merged branch on GitHub and set that repo's worktree to the latest base commit, unless the ticket's branch got commits after the merge. Then it SHALL keep them for the next pull request there.

#### Scenario: The first merge
- **WHEN** `acme/platform-api#7` is merged while the superproject's pull request is open
- **THEN** the ticket stays in `review`, the branch in `platform-api` is deleted, and `wozka watch` says which one is still open

#### Scenario: Merged during a fix run
- **WHEN** `acme/platform-api#7` is merged while a fix run works, and the run then pushes another commit to `platform-api`
- **THEN** the run opens a new pull request there, and the commit is not lost

### Requirement: A close of one leaves the others open
A close without a merge of one of several pull requests, while another is open or was merged, SHALL NOT start the ticket over. The factory SHALL cancel an active run, delete that branch on GitHub, and set that repo's worktree to the latest base commit. The others SHALL stay as they are.

#### Scenario: One rejected
- **WHEN** a person closes `acme/platform-app#9` without a merge while `acme/platform-api#7` is open
- **THEN** the ticket stays in `review`, the change in `platform-app` is gone, and a later review on `acme/platform-api#7` starts a fix run

#### Scenario: Closed during a fix run
- **WHEN** that close comes while a fix run is active
- **THEN** the run is cancelled, no pull request is opened in `platform-app` again by it, and `wozka watch` says that a comment starts the fix again

### Requirement: The ticket ends with its last pull request
When no pull request of a ticket with several repos is open any more, the ticket SHALL end if at least one was merged, and SHALL start over if none was. Other pull requests than the ticket's SHALL NOT count. A merge while a pull request is still to be opened is the exception that the next requirement names.

#### Scenario: All merged
- **WHEN** the last open pull request of ticket 12 is merged
- **THEN** the ticket ends, and its worktrees, sandbox and branches in all repos are removed

#### Scenario: The last one closed after a merge
- **WHEN** `acme/platform-api#7` was merged, and the superproject's pull request, the last open one, is closed without a merge
- **THEN** the ticket ends, and does not move to `questions`

#### Scenario: None merged
- **WHEN** both pull requests of ticket 12 are closed without a merge
- **THEN** the ticket starts over, with one comment on the issue that links both

### Requirement: A merge does not end work without a pull request
While a ticket with several repos is in `build` and one of them has a change for which no pull request was opened, a merge of another repo's pull request SHALL NOT end the ticket and SHALL cancel no run. The merged one SHALL be settled as if another were open. `wozka watch` SHALL name the repo and say how the work goes on. A close of the issue SHALL still end the ticket.

#### Scenario: Merged before the second was opened
- **WHEN** the `bugfix` run of ticket 12 opened `acme/platform-api#7` and failed before it opened the superproject's pull request, and a person merges `acme/platform-api#7`
- **THEN** the ticket stays in `build`, the change in the superproject and the issue stay, `wozka watch` names the superproject, and a comment starts `bugfix` again

#### Scenario: Merged while the run works
- **WHEN** `acme/platform-api#7` is merged while the run that has yet to open the superproject's pull request is active
- **THEN** the run is not cancelled

#### Scenario: The issue closed
- **WHEN** a person then closes issue 12
- **THEN** the ticket ends, and the change without a pull request is removed

### Requirement: The issue is closed when all are merged
When a ticket with several repos ends and every pull request of it was merged, the factory SHALL close its GitHub issue as completed. When some were closed without a merge, it SHALL leave the issue open and post one comment that links each with how it ended and says that the factory's work on the ticket ended. It SHALL move no Jira issue.

#### Scenario: All merged
- **WHEN** the last pull request of issue 12 is merged
- **THEN** issue 12 is closed, and `wozka watch` says so

#### Scenario: One rejected
- **WHEN** ticket 12 ends with one pull request merged and one closed
- **THEN** issue 12 stays open and gets one comment with both

#### Scenario: GitHub refuses
- **WHEN** GitHub refuses to close the issue
- **THEN** the ticket ends, and `wozka watch` says that the issue is still open and why
