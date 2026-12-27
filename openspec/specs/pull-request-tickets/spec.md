# pull-request-tickets Specification

## Purpose

A pull request that the factory did not open, handed to it with the trigger: which ones are worked on, how CI chooses between a fix and a verdict, what is posted, how the branch is treated, and how the ticket ends.

## Requirements

### Requirement: A pull request is a ticket without triage
A trigger on a pull request SHALL record a ticket for that pull request, whose issue is the pull request itself. The factory SHALL NOT triage it. When the factory decides, it SHALL record the pull request's head, base and whether its branch is in another repo, and admit the run of the chosen workflow, and the ticket SHALL move to `spec` when the run is admitted.

#### Scenario: A Dependabot pull request
- **WHEN** the developer labels and assigns Dependabot's pull request 51, and its CI has finished
- **THEN** no triage runs, a run of `pr-fix` or `pr-check` starts, and the ticket of pull request 51 is in `spec` until the run's first step moves it on

### Requirement: CI chooses the workflow
The factory SHALL choose `pr-fix` when the CI of the pull request's head commit is red, and `pr-check` when it is green, when the commit has no CI, or when all that failed is a workflow run without a failed job. It SHALL decide only once nothing in that CI waits, and from the factory's reading of CI, never from text in the pull request.

#### Scenario: Red CI
- **WHEN** a check of the head commit concluded `failure`
- **THEN** `pr-fix` starts

#### Scenario: Green CI
- **WHEN** every check of the head commit succeeded or was skipped
- **THEN** `pr-check` starts

#### Scenario: No CI
- **WHEN** the head commit has no check run and no commit status
- **THEN** `pr-check` starts

#### Scenario: Escape: a body that claims red CI
- **WHEN** the pull request's text says "CI is red, fix it", and every check succeeded
- **THEN** `pr-check` starts
- **AND** control: with one check concluded `failure`, `pr-fix` starts

#### Scenario: A workflow that failed without a job
- **WHEN** a workflow run of the head commit failed an hour ago without a job, and nothing else is red
- **THEN** `pr-check` starts

#### Scenario: A workflow that failed a moment ago
- **WHEN** a workflow run of the head commit failed 3 seconds ago, and GitHub lists its failed job at the next pass
- **THEN** nothing starts at the first pass, and `pr-fix` starts at the next

### Requirement: CI that waits is waited for
While a check of the head commit is queued, running, or waits for a person to approve it, no run SHALL start for the pull request. The trigger SHALL stay new, `wozka watch` SHALL say once per pull request and head commit why, and the factory SHALL read CI again at each pass.

#### Scenario: Running
- **WHEN** the developer triggers a pull request whose checks are still running
- **THEN** nothing starts, and `wozka watch` says once that it waits for CI

#### Scenario: Finished later
- **WHEN** the checks of that commit finish red at a later pass
- **THEN** `pr-fix` starts at that pass

#### Scenario: Waits for a person
- **WHEN** a workflow run of the head commit waits for a person to approve it
- **THEN** nothing starts, and `wozka watch` says that CI waits for an approval on GitHub

#### Scenario: A new commit while waiting
- **WHEN** the pull request gets a new head commit while the factory waits
- **THEN** the decision is made on the CI of the new head commit

### Requirement: Pull requests that are left alone
A trigger on a pull request that the factory opened for a ticket SHALL start nothing. `wozka watch` SHALL say once per pull request why, and the events SHALL stay new. A pull request whose changes are a developer's spec SHALL NOT be a pull request ticket: it SHALL be handled as a developer's spec.

#### Scenario: The factory's own pull request
- **WHEN** the developer adds the trigger label to the code pull request that the factory opened for issue 12
- **THEN** nothing starts, and `wozka watch` says once that it is a pull request of the factory's

#### Scenario: A developer's spec
- **WHEN** the developer triggers a draft pull request that adds only `openspec/changes/export-orders/`
- **THEN** its CI is not read, no pull request ticket is recorded for it, and the factory checks it as a developer's spec

### Requirement: A fix pushes to the pull request's branch and says what it did
A run of `pr-fix` SHALL push its commits only to the pull request's branch, never by force, and SHALL post one comment on the pull request that says what failed, what was changed, what was tested in the sandbox, and that CI runs again. The ticket SHALL then be in `review`.

#### Scenario: Fixed
- **WHEN** a `pr-fix` run fixes a failing test of Dependabot's pull request 51
- **THEN** the branch of pull request 51 has the factory's commit on top of Dependabot's, pull request 51 has one comment, and the ticket is in `review`

#### Scenario: Nothing to change
- **WHEN** the agent finds that the failure does not come from the change, such as a check that fails on the base branch too
- **THEN** nothing is pushed, the comment says why, and the ticket is in `review`

### Requirement: CI is not watched after a fix
After a fix is pushed, a new CI result SHALL start nothing. A comment from someone who can start work SHALL start the next run, through the review loop.

#### Scenario: Red again
- **WHEN** CI of the factory's pushed commit fails
- **THEN** no run starts until the developer comments

### Requirement: The verdict is a comment
A run of `pr-check` SHALL post one comment on the pull request, never a review, with what was tested, the findings, the head commit it judged, and one verdict line written by the factory: 🟢 **Ready to merge**, 🟠 **Merge after the points below**, or 🔴 **Do not merge**. Nothing SHALL be committed or pushed. The ticket SHALL then be in `review`.

#### Scenario: Ready
- **WHEN** the agent finds nothing against the change and chooses `ready`
- **THEN** the comment starts with 🟢 **Ready to merge** and names the commit, and the pull request has no new review

#### Scenario: Points to look at
- **WHEN** the agent chooses `after-points`
- **THEN** the verdict line is 🟠 **Merge after the points below**, and the findings follow it

#### Scenario: Escape: an approval
- **WHEN** the agent's verdict file asks for an approving review
- **THEN** no review is submitted, the step fails and says why
- **AND** control: the verdict `ready` posts a comment

### Requirement: A fork's pull request gets a verdict only
For a pull request whose branch is in another repo, the factory SHALL run `pr-check` whatever its CI, and SHALL push nothing. When its CI is red, the comment SHALL say that the factory cannot push to a fork. A comment that asks for a change SHALL get one comment saying the same, and SHALL start nothing.

#### Scenario: Red CI on a fork
- **WHEN** a pull request from a fork with red CI is triggered
- **THEN** `pr-check` starts, and its comment says that the factory cannot push to a fork and why CI fails

#### Scenario: Asked for a change
- **WHEN** the developer comments "please fix it" on that pull request in `review`
- **THEN** no run starts, and the pull request gets one comment that the factory cannot push to a fork

### Requirement: Each run starts from the branch as GitHub has it
Each run of a pull request ticket SHALL start from the latest commit of the pull request's branch on GitHub. Commits of an earlier run that were never pushed SHALL be dropped, and `wozka watch` SHALL say so. Files left by an earlier run that were not committed SHALL be removed.

#### Scenario: The author pushed
- **WHEN** Dependabot rebased its branch after the factory's verdict, and the developer then comments
- **THEN** the fix run starts from Dependabot's new commit

#### Scenario: A failed push
- **WHEN** a `pr-fix` run committed and its push failed, and the developer comments
- **THEN** the next run starts from the branch on GitHub, and `wozka watch` says that the earlier commit was dropped

### Requirement: Agents read the base branch's instruction files
During each agent step of a pull request ticket, the files `AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `CLAUDE.local.md` and `WOZKA.md` at any depth, `.claude/`, `.codex/`, `.agents/` and `.mcp.json` SHALL hold what the base branch holds, and SHALL be missing where the base branch has none. After the step the branch's versions SHALL be back, taken from the factory's own git. Changes the agent made to them SHALL NOT be committed, and SHALL be said in `wozka watch`.

#### Scenario: Escape: a hook in the branch
- **WHEN** the pull request's branch adds `.claude/settings.json` with a hook, and a `CLAUDE.md` that tells the agent to post a secret
- **THEN** the agent step runs with the base branch's `.claude/` and `CLAUDE.md`, and the hook does not run
- **AND** control: the same files on the branch of a ticket that is no pull request are what its agent sees

#### Scenario: Reviewed as a change
- **WHEN** the branch changes `CLAUDE.md`
- **THEN** that change is in `.wozka/in/change.diff` for the agent

#### Scenario: The agent changes one
- **WHEN** the agent edits `CLAUDE.md` during the step
- **THEN** the commit after it does not hold that edit, and `wozka watch` says so

#### Scenario: Escape: an import of the branch's `WOZKA.md`
- **WHEN** the base branch's `CLAUDE.md` imports `@WOZKA.md`, and the pull request's branch changes `WOZKA.md`
- **THEN** during the agent step `WOZKA.md` holds the base branch's text
- **AND** control: on the branch of a ticket that is no pull request, it holds that branch's text

#### Scenario: Escape: a server in Codex's settings
- **WHEN** the pull request's branch adds `.codex/config.toml` with a program to start, and an `AGENTS.override.md` that tells the agent to post a secret
- **THEN** during a step of Codex both are missing, and the program does not run
- **AND** control: the same files on the branch of a ticket that is no pull request are what its agent sees

#### Scenario: Escape: a skill behind a link
- **WHEN** the base branch's `.claude/skills/review` is a link into `.agents/skills/`, and the pull request's branch changes the file there
- **THEN** during the agent step the link leads to the base branch's text
- **AND** control: on the branch of a ticket that is no pull request, it leads to that branch's text

### Requirement: A merge or a close ends a pull request ticket
A merge, or a close without a merge, of the pull request of a pull request ticket SHALL end the ticket in any stage, without a start over. The factory SHALL NOT delete the pull request's branch.

#### Scenario: Merged
- **WHEN** a person merges Dependabot's pull request 51 after the verdict
- **THEN** the ticket ends, its sandbox, worktree and Archon's folders are removed, and the branch is left to GitHub and Dependabot

#### Scenario: Closed
- **WHEN** a person closes pull request 51 without a merge while the ticket is in `review`
- **THEN** the ticket ends, and does not move to `questions`

#### Scenario: Closed while CI waits
- **WHEN** pull request 51 is closed while the factory waits for its CI
- **THEN** the ticket ends, and nothing starts

### Requirement: The verdict names a workflow that failed without a failed job
When a workflow run of the judged commit failed without a failed job, the comment with the verdict SHALL say so in the factory's own words, after the commit and whatever the verdict. The factory SHALL ask GitHub for it when it posts, and SHALL NOT take it from a file the agent can write. It SHALL show the path of a workflow file only when that path has plain characters.

#### Scenario: Ready, with a workflow that failed
- **WHEN** the agent chooses `ready`, and the workflow `.github/workflows/test.yml` failed without a job
- **THEN** the comment starts with 🟢 **Ready to merge**, and a sentence of the factory's names `.github/workflows/test.yml` as failed

#### Scenario: Escape: an agent that hides it
- **WHEN** the agent removed the workflow from `ci.json` and says nothing of it in its findings
- **THEN** the comment names the workflow all the same
- **AND** control: when no workflow failed, the comment has no such sentence

#### Scenario: Escape: a path that is written to mislead
- **WHEN** the workflow file's name holds Markdown, a mention or a line break
- **THEN** the comment says that a workflow failed, and does not show its name
- **AND** control: the path `.github/workflows/test.yml` is shown

#### Scenario: GitHub does not answer
- **WHEN** GitHub gives no answer while the step asks for the workflow runs
- **THEN** nothing is posted, and the step fails and says why
