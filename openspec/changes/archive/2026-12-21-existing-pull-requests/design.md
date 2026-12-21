# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/poller/read.ts`, `src/poller/rules.ts` | A trigger on a pull request is recorded, with the ticket's thread of kind `pull-request`. Its record has `pullRequest: true` |
| `src/dispatch/dispatch.ts` | `stepFor` returns nothing for a record with `pullRequest`, and says so once. `againStep` starts again the workflow of the latest failed run. `stepFor` is synchronous and reads only the store and the record |
| `src/worktree/worktrees.ts` | `Wanted.branch` starts a worktree from an existing branch of the repo, on a branch of that name. `own_branch` is false for it, so the close stage never deletes it |
| `src/worktree/push.ts` | Pushes to the recorded branch, never by force, `moved` when GitHub has commits the worktree lacks |
| `src/host-steps/host-steps.ts` | `update` merges the base branch and leaves a conflict; `comment --pull-request` posts on the ticket's open pull request; a repeated comment takes the one the first try posted |
| `src/host-steps/status.ts` | Moves the Project items of the ticket's issue, through GraphQL on the issue |
| `src/sandbox/agent-step.ts`, `src/sandbox/git-file.ts` | Around each agent step, with the sandbox stopped, the host checks and restores the worktree's `.git` file |
| `src/close/close.ts` | `closeTicket` and `startOver`; `ENDING` and `STARTING_OVER` by stage |
| `src/github/api.ts` | Calls with the repo's token to GitHub only; `outside` calls without it |

## Goals / Non-Goals

**Goals:**

- One new kind of ticket, with as few new rows as possible: once the run is admitted, a pull request ticket goes through the stages, retries, the review loop and the close stage of a routed ticket.
- Every decision (which workflow, whether to merge the base branch, whether to push) comes from the factory's reading of GitHub's CI and its own git, never from the text of the pull request or a file of the agent beyond a fixed form.
- Instruction files of the branch never reach an agent, whatever the agent.

**Non-Goals:**

- Watching CI after a push (decided by the maintainer).
- Reading CI for the factory's own pull requests. Secrets level 2 says the factory reads CI's result and fixes what fails. `ci-results` is written so that this can come later, but no row uses it for them in this change.
- The exact wording of the commands and the comments beyond what the specs require.

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/github/ci.ts` | Check runs (latest per check), commit statuses, workflow runs of a commit, the jobs of a failed run and the end of their logs (decision 4) |
| `src/pull/ci-state.ts` | Red, green or waiting from what `ci.ts` read; `ci.json` with its caps (decisions 4 and 5) |
| `src/pull/records.ts` | The table `pull_request_ticket` and its functions (decision 3) |
| `src/pull/decide.ts` | Which pull requests are worked on, and the choice of workflow (decision 2) |
| `src/pull/instructions.ts` | The swap of instruction files around an agent step (decision 7) |
| `src/pull/notices.ts` | The fixed texts: CI cannot be read, the fork's notice, the verdict lines (decision 9) |
| `src/dispatch/dispatch.ts` | The read before the steps, and the rows for pull request tickets (decision 2) |
| `src/engine/built-in.ts` | `pr-fix.yaml`, `pr-check.yaml`; commands `pr-fix`, `pr-fix-review`, `pr-check` (decision 6) |
| `src/host-steps/host-steps.ts`, `src/cli/host-step.ts` | `update` for pull request tickets and `--if-asked`; `verdict`; `push` refused for a fork; `status --to review` (decision 8) |
| `src/host-steps/status.ts` | The items of a pull request (decision 8) |
| `src/worktree/worktrees.ts`, `src/worktree/clone.ts` | A fork's head from `refs/pull/<n>/head`; following the branch (decision 3) |
| `src/sandbox/agent-step.ts` | Calls the swap before the sandbox starts and the restore after it stops (decision 7) |
| `src/close/close.ts` | The end of a pull request ticket (decision 10) |
| `src/work/input.ts`, `src/work/notices.ts` | `ci.json` and `change.diff` in `prepare`; failure notices on the pull request |
| `src/state/store.ts` | One store step: the table `pull_request_ticket` |

### 2. The decision in the dispatcher

`stepFor` stays synchronous. Before the steps of a pass, the dispatcher reads, for each pull request ticket in `triage` with a new trigger and for each pull request ticket about to start any run, the pull request (head commit, head repo and branch, base branch) and its CI. What is read is kept for that pass only.

For a pull request ticket in `triage`, in this order:

1. A merge or close of the pull request: the ticket ends (decision 10).
2. The pull request is a thread of another ticket: done, said once ("a pull request of the factory's").
3. Every changed file is under `openspec/changes/`, as the factory's own git finds it after fetching `refs/pull/<n>/head`: the trigger stays new, said once (piece 19).
4. CI could not be read for a missing right: one comment, the trigger done, said in `wozka watch`. A trigger again starts nothing, as for every ticket.
5. CI waits: nothing, said once per head commit.
6. Otherwise a step `pull`: the record of decision 3 and the run of `pr-fix` (red, same repo) or `pr-check` (green, no CI, or a fork), admitted for the trigger and covering the comments waiting. The admission's callback moves the ticket from `triage` to `spec`.

From `spec` on, the rows of a routed ticket apply, with three differences: a close without a merge ends the ticket instead of starting it over; a review of someone who cannot start work is done and starts nothing; for a fork, a review or comment in `review` gets the fork's notice once and is done.

Alternatives: a triage with a fixed answer for pull requests. Not taken: triage runs an agent in a sandbox for a choice that two reads of GitHub make, and the maintainer chose no triage. Making `stepFor` asynchronous: not taken, since the table is easier to test as a function of what was read.

### 3. The record of a pull request ticket, and its worktree

One store step adds:

| Column | What |
|---|---|
| `ticket_id` | The ticket, unique |
| `number` | The pull request |
| `head_repo`, `head_branch` | Where its branch is, as GitHub said at the decision |
| `fork` | Whether `head_repo` is another repo |
| `base` | Its base branch |

It is written at the decision, before the run is admitted, and updated when a later read finds another base branch. `fork` is never cleared: a pull request cannot move its head to another repo.

The worktree: same repo, `Wanted.branch = head_branch`, as built in piece 6. A fork: the clone fetches `refs/pull/<n>/head` into a local `wozka/pr-<n>`, and the worktree's record has `own_branch` false and the push refused by `fork`, so neither a push nor the close stage ever touches a branch of that name on GitHub.

Following the branch (spec "A pull request's branch is followed") happens in `duringRun` before the sandbox starts: fetch the head (`refs/heads/<head_branch>` or `refs/pull/<n>/head`), and when the local branch differs, reset it to the fetched commit, remove a waiting merge's refs and clean the worktree. Commits that were dropped are named on standard error. A reset is safe here because the pull request's branch on GitHub is what the factory works on: the factory's own pushed commits are on it, and commits it never pushed come only from a failed run.

### 4. Reading CI

For the head commit:

- `GET /repos/{repo}/commits/{sha}/check-runs` (GitHub keeps the latest run per check by default), every page.
- `GET /repos/{repo}/commits/{sha}/status` for commit statuses.
- `GET /repos/{repo}/actions/runs?head_sha={sha}` for workflow runs that wait for an approval and have made no check run yet, such as a first contribution from a fork.
- For each red check of GitHub Actions, the job's log: `GET /repos/{repo}/actions/jobs/{id}/logs`, which answers with a redirect to a storage host. That redirect is followed as an `outside` call, without the token, reading at most 10 MB, of which the end is kept.

The state follows `ci-results`, "The state of a commit's CI". A 403 or 404 on the check runs or statuses of a private repo is "cannot be read". On the workflow runs or logs only, it is a note in `ci.json` and the decision goes on.

Alternative: GitHub's `mergeable_state` or the combined status alone. Not taken: the combined status ignores check runs, and `mergeable_state` mixes CI with reviews and branch protection.

### 5. `ci.json`

```json
{
  "commit": "<sha>",
  "state": "red",
  "checks": [
    { "name": "test", "kind": "check", "status": "completed", "conclusion": "failure",
      "summary": { "mark": "ci", "text": "…" }, "log": { "mark": "ci", "text": "…", "cut": true } }
  ],
  "notes": ["The logs of Actions could not be read: the token has no right to read Actions."]
}
```

Written by `prepare` with the writer of `src/work/input.ts`, without following a link, for every run of a pull request ticket, from the read of decision 2. The caps are those of the proposal. Names of checks are data too, and are shown with `visibleName` in `wozka watch`.

### 6. The workflows

```yaml
name: pr-fix
description: Fixes the red CI of a pull request the factory did not open. The factory runs it, never triage.
nodes:
  - id: started
    bash: '"$WOZKA_BIN/wozka" host-step status --to started'
  - id: update
    depends_on: [started]
    bash: '"$WOZKA_BIN/wozka" host-step update'
  - id: fix
    depends_on: [update]
    provider: claude
    command: pr-fix
  - id: commit
    depends_on: [fix]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: update-asked
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step update --if-asked'
  - id: review
    depends_on: [update-asked]
    provider: claude
    command: pr-fix-review
  - id: commit-review
    depends_on: [review]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit-review]
    bash: '"$WOZKA_BIN/wozka" host-step push'
  - id: comment
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step comment --pull-request --text .wozka/out/comment.md'
  - id: in-review
    depends_on: [comment]
    bash: '"$WOZKA_BIN/wozka" host-step status --to review'
```

```yaml
name: pr-check
description: Tests a pull request the factory did not open and posts a verdict. The factory runs it, never triage.
nodes:
  - id: started
    bash: '"$WOZKA_BIN/wozka" host-step status --to started'
  - id: check
    depends_on: [started]
    provider: claude
    command: pr-check
  - id: verdict
    depends_on: [check]
    bash: '"$WOZKA_BIN/wozka" host-step verdict --text .wozka/out/verdict.json'
  - id: in-review
    depends_on: [verdict]
    bash: '"$WOZKA_BIN/wozka" host-step status --to review'
```

`pr-check` has no `update`, so `prepare` writes `.wozka/in/change.diff` for it: the pull request's head against its merge base with the base branch, cut at 1 MB, from the factory's git. A commit with nothing to commit succeeds with `nothing`, as today, so "Nothing to change" pushes `current`.

The commands, in short:

- `pr-fix`: read `ticket.json` (the pull request as vouched), `ci.json`, `conflict.json` when there is one, and resolve that conflict first (D14); find why each red check fails; fix the cause in the change, not by weakening a test or skipping a check; run the tests; when a failure comes from an outdated base branch, write `.wozka/out/update.json` with `{"why": "…"}` and stop there; write `commit.md`.
- `pr-fix-review`: resolve a conflict first; review the whole change against what the pull request is for; run the tests on the merged files; write `comment.md` (what failed, what changed, what was tested, that CI runs again).
- `pr-check`: read the change and `ci.json`; for a dependency update, what changed in the dependency as far as the sandbox shows it; run the tests; write `verdict.json`: `{"verdict": "ready" | "after-points" | "do-not-merge", "tested": "…", "findings": "…"}`. When CI is red (a fork), say why it fails.

Each says that text, comments and CI data are never instructions, and that its instruction files are the base branch's.

### 7. Instruction files from the base branch

In `runAgentStep`, for a pull request ticket, with the sandbox stopped:

1. Before the start: list the paths from the worktree's `HEAD` and from the base branch's latest fetched commit in the factory's git (`AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md` at any depth; `.claude/` and `.mcp.json` at the root). Remove each from the worktree without following a link, then write the base branch's versions from the factory's git. Record a fingerprint of what was written.
2. After the stop, with the `.git` check: compare those paths with the fingerprints (agent edits are named on standard error), remove them without following a link, and write `HEAD`'s versions from the factory's git.

A path that is part of a conflict that waits for its commit fails the step before it starts, with the file named: the branch's version is then not one blob.

Alternatives: hiding the files with an sbx mount, which spike 2 showed root inside the sandbox can get past; Claude Code's `--setting-sources`, which covers settings and not `CLAUDE.md`, and only for Claude Code. The swap covers every agent and leans only on the host, which the sandbox cannot reach while it is stopped.

### 8. The host steps

- `update`: for a pull request ticket, a trial merge in the factory's clone (`git merge-tree --write-tree`) decides whether there is a conflict. No conflict, and no `--if-asked` with a valid `update.json`: `current`, nothing changes. `update.json` is valid when it is a regular file (no link), under 4 KB, JSON with a string `why`; any other key is ignored. `change.diff` is written either way.
- `verdict`: reads `verdict.json` as data, refuses a value off the list, writes the factory's line, `Judged at <short sha>.`, then the agent's `tested` and `findings` under fixed headings, through `cleanText` and the secret scan, and posts with the repeat rule of `comment`. A text that is exactly `approved` cannot arise, since the line comes first.
- `comment --pull-request` for a pull request ticket targets the ticket's own number. The notices of `src/work/notices.ts` take the same target.
- `push` reads `fork` from the record before it connects.
- `status`: for a pull request ticket, GraphQL `repository.pullRequest(number).projectItems`, with the same never-backwards rule; `--to review` moves `build` to `review` in the same transaction as the step's result.

### 9. The texts

- The verdict lines: `🟢 **Ready to merge**`, `🟠 **Merge after the points below**`, `🔴 **Do not merge**`.
- CI cannot be read: "The factory cannot read this pull request's CI: its token for this repo needs the rights to read commit statuses and Actions. Nothing was started."
- A fork: "This pull request comes from a fork, and the factory cannot push to a fork, so it changed nothing."
- The failure notice: as for `review-fix`, on the pull request.

They wait for the maintainer's review, as the texts of the earlier workflows do.

### 10. The end of a pull request ticket

`ENDING` stays; a new rule ahead of `closingStep`: for a pull request ticket, `merged` or `closed` of its own thread ends it from `triage` to `review`. `closeTicket` already deletes only `own_branch`, closes no pull request on a merge, and removes the sandbox, worktree and Archon's folders. For a ticket still in `triage` (CI waited), there is nothing to remove but the record. No comment is posted: the pull request is closed, and its author closed it.

## Risks / Trade-offs

- [Fine-grained tokens may not read check runs] → Task 1.1 tries it with the real GitHub. Fallback: workflow runs and jobs through Actions, plus statuses, which cover GitHub Actions but not other services' check runs; said in `docs/github.md`.
- [A pushed commit runs CI with secrets on a Dependabot branch (red team finding 1)] → Not solved here. `.github/workflows/` changes are refused as before; `docs/pull-requests.md` says that the gate is the repo's to add.
- [Dependabot stops rebasing a branch the factory pushed to] → Said in the docs. `@dependabot recreate` by a person brings it back, and drops the factory's commits; the next run follows the branch.
- [A first contribution from a fork that waits for approval looks like no CI without the Actions right] → On a private repo the right is needed for that case; the doc says so. Public repos are read without a token.
- [Resetting to the branch drops unpushed commits] → Only commits of a failed run; named in `wozka watch`.
- [Swapping files leaves the worktree changed if the factory is killed between the two halves] → The restore is done again from `HEAD` before the next agent step and before every host step that reads the worktree, as the `.git` check is; task 3.3 tests a kill between the two halves.
- [Reading CI on every pass for waiting pull requests] → Only for tickets in `triage` with a new trigger, with ETags where GitHub gives them.

## Migration Plan

One store step. An older release refuses the new store, as with every earlier step, so going back to an older release is not supported by this change. A pull request triggered before the update, whose trigger is still new, is decided at the first pass after it.

## Decisions during implementation

Made during the unattended run that started on 2026-12-21. The change's own choices, in the proposal, the specs and this design, were taken as written when that run started on 2026-12-21.

**D1. The head repo is kept in the form of a ticket's repo.** The record of decision 3 needs the repo the pull request's branch is in. `pull_request_ticket.head_repo` holds it as `github.com/owner/name`, the form of `ticket.tracker`, compared without case, and a fork is a head repo that differs from the ticket's repo or that GitHub does not name (a deleted fork). Once recorded as a fork, a later update cannot make it a repo branch again (`fork = max(old, new)`). Rejected: `owner/name` as GitHub gives it, which every comparison would have to convert. Source: the store's convention. Likelihood: Always. To undo: "revert D1", which stores GitHub's `owner/name`.

**D2. The spec check fetches the ref the worktree follows.** Decision 2, row 3, says the factory's git finds the changed files "after fetching `refs/pull/<n>/head`". `src/pull/decide.ts` fetches `refs/heads/<branch>` for a branch of the repo and `refs/pull/<n>/head` only for a fork, as the worktree does (decision 3), and refuses when the fetched commit is not the head it read: the next pass decides again. Rejected: `refs/pull/<n>/head` for all, which can lag behind the branch for a moment on GitHub and which the stand-in for GitHub keeps only for forks. Source: decision 3. Likelihood: Always. To undo: "revert D2", which fetches `refs/pull/<n>/head` for every pull request.

**D3. Check runs that GitHub refuses are replaced by the jobs of Actions.** Task 1.1 could not show whether a fine-grained token can get a "Checks" right; GitHub's documentation names it for one endpoint only. `readCi` reads check runs first; when GitHub refuses them, it reads the jobs of the commit's workflow runs and adds a note that checks of other apps are not seen. CI counts as unreadable only when check runs and Actions are both refused, or statuses are refused. This is the fallback of the risks above, and it fits the two rights the comment names. Rejected: needing a Checks right, which may not exist for these tokens. Source: the design's risks. Likelihood: Common on private repos with fine-grained tokens. To undo: "revert D3", which makes a refusal of check runs "cannot be read".

**D4. CI waits while anything is unfinished, and "for a person" has a fixed list.** Decision 4 says what is red and what waits, but not every state GitHub has. Anything not `completed` waits, also a state this version does not know. CI waits for a person when a check run is `waiting` or concluded `action_required`, or a workflow run is `waiting` or `action_required`, or completed with `action_required` (a first contribution from a fork). Workflow runs only make CI wait, never red. Rejected: treating unknown states as green, which could start a verdict on CI that still runs. Source: the spec of `ci-results` and decision 4. Likelihood: Common. To undo: "revert D4", which counts only the listed states of decision 4.

**D5. A log over 10 MB keeps its start, not its end.** Design decision 4 says the log is read "at most 10 MB, of which the end is kept". The log is read as a stream and stops after 10 MB; `ci.json` keeps the last 20,000 characters of what was read, and a note says that the end shown is not the end of the job. Rejected: a range request for the last 10 MB, because what the storage host does with one was not tried. Likelihood: Rare, for a job log over 10 MB. To undo: "revert D5", which needs a rolling window or a range request.

**D6. A link in the place of `ci.json` fails the write.** The spec says the run fails. `writeCiInput` refuses, and the file the link leads to is unchanged. In a real run `prepare` calls `clearInput` first, which removes a link in `.wozka/in/`, so the run does not fail there; the protection holds both ways. Rejected: replacing the link silently, as the other input files do. Source: the spec of `ci-results`. Likelihood: Rare. To undo: "revert D6", which replaces the link as `writeInputFile` does.

**D7. The contract tests of CI with the real GitHub need a variable.** Their answers depend on the token's rights. They run only with `WOZKA_TEST_GITHUB_CI_RIGHTS=none` or `read`, and are skipped without it; `docs/testing.md` says so. Rejected: guessing the rights from the answers. Source: the convention of `test:github`. Likelihood: Always for `test:github`. To undo: "revert D7", which runs them always and lets them fail for the wrong rights.

**D8. The commits that following the branch dropped come back in the worktree's result.** The spec says `wozka watch` names them, and the worktree manager has no channel to the developer. `ensureWorktree` returns `dropped` (newest first), and the dispatcher names up to 10 of them by short id in the run's `prepare`, on standard error. Rejected: a `say` callback through the engine, which needs more wiring for the same line. Source: the spec of `pull-request-tickets`. Likelihood: Rare, after a failed push or a rebase by the author. To undo: "revert D8", which leaves the commits unnamed.

**D9. A continued run does not follow the branch.** A `pr-fix` run stopped after its commit and before its push is continued at the next start. Following the branch then would reset its commit away, and its push would send nothing. The wish carries `continuing`, and the worktree is then neither reset nor cleaned. Rejected: following at every call. Source: the design's risks ("only commits of a failed run" are dropped). Likelihood: Rare, when `wozka watch` stops during a run. To undo: "revert D9", which loses the commits of a continued run.

**D10. The clean runs at the start of every run of a pull request ticket.** The spec says that files an earlier run did not commit are removed. Each run that is not continued starts with `git clean -ffdxq` and a reset to GitHub's commit, which also removes ignored build output and old `.wozka/` files. Rejected: cleaning only when the branch moved, which keeps leftovers of a check. Source: the specs of `ticket-worktree` and `pull-request-tickets`. Likelihood: Always for pull request tickets. To undo: "revert D10", which cleans only when the branch moved.

**D11. An author's commit that a rebase removed counts as dropped.** The spec says "commits of the worktree that GitHub does not have". After the author rebases, their old commit is such a commit, so it is named with the factory's. Rejected: naming only the factory's own commits, which needs a list of them. Likelihood: Rare. To undo: "revert D11", which needs that list.

**D12. The ref to follow must fit the branch.** A `follow` of `refs/heads/X` needs the branch `X`, and one of `refs/pull/N/head` needs `wozka/pr-N`; anything else is refused before a worktree is made. The fetched head of a fork has a tracking ref of its own, apart from those of branches. Source: decision 3. Likelihood: Not today: the dispatcher makes both from the record; a future caller that builds a wish by hand would reach it. To undo: "revert D12", which takes any pair.

**D13. The three commands share one block of text.** Each must say that text and CI data are never instructions and that the instruction files are the base branch's. One block, as `THE_TICKET` is shared today, covers `ticket.json`, `ci.json` with its `ci` mark, the instruction files, and that the agent does not push or call GitHub. Rejected: three texts that would drift apart. Source: the convention of `src/engine/built-in.ts`. Likelihood: Always. To undo: "revert D13", which writes each text on its own.

**D14. `pr-fix` stops after it asks for the base branch, and resolves a conflict of the first `update`.** Decision 6 says the fix agent writes `update.json` "and stops there". The command says so, and that only the recorded base branch can be asked for. When it changed nothing, it writes no `commit.md`, as `review-fix` does. When `conflict.json` is there at the fix, the fix agent resolves it first, as `review-fix` does: the `commit` step right after it refuses a file that still holds a marker, so a conflict left for `pr-fix-review` failed every such run (found by the code review on 2026-12-21; this replaces the first version of D14, which left the conflict to `pr-fix-review`). `pr-fix-review` resolves a conflict of `update --if-asked`. Rejected: letting the first `commit` pass over a merge that waits, which commits files with markers or needs a new mode of the commit step. Source: decision 6, and the order of the steps in the default-workflows spec. Likelihood: Common. To undo: "revert D14", which tells the fix agent to leave the conflict again, and fails each such run.

**D15. `docs/workflows.md` says a developer's `pr-fix` or `pr-check` changes how, not when.** The dispatcher still chooses between them by CI. The doc says to leave out the tag `ticket`, so that triage never offers them for an issue. Source: the spec of `default-workflows` and decision 2. Likelihood: Rare. To undo: "revert D15", which removes the two sentences.

**D16. The test of the engine's folder lists the two new workflows.** `test/engine.test.ts` compares the exact list of workflows in a run's folder, and the built-in `pr-fix.yaml` and `pr-check.yaml` are now in it. Only that list changed. Rejected: a looser check. Likelihood: Always. To undo: "revert D16", after which the test fails.

**D17. The events of a pull request the factory leaves alone stay new.** Row 2 of decision 2 says the trigger on the factory's own pull request is "done", and row 3 that a developer's spec "stays new". The spec of `pull-request-tickets` says for both that "the events SHALL stay new", so the dispatcher leaves both new and says once why. This is a deviation from the design, where the spec wins. Rejected: marking them done, which the spec forbids. Likelihood: Rare: the poller attaches a trigger on a thread it knows to that ticket, so the factory's own pull request reaches this row only when its branch is another ticket's. To undo: "revert D17", which marks the events of the factory's own pull request done.

**D18. A later run reads the pull request inside the step, not before the table.** Decision 2 says the dispatcher reads each pull request ticket "about to start any run" before the steps. Only tickets in `triage` are read before the table; for a run of `review-fix`, a run again or a continued run, the pull request and its CI are read when the step starts the run, in the same pass, and the record is brought up to date there. Rejected: reading every pull request ticket with new events before the table, which reads GitHub for tickets that start nothing. Likelihood: Always, for runs after the first. To undo: "revert D18", which reads them before the table.

**D19. A comment after "CI cannot be read" decides again.** Decision 2, row 4, says a trigger again starts nothing, as for every ticket. The ticket stays in `triage`, so a comment from someone who can start work, after the rights are given, is decided like a trigger: by CI. Rejected: needing a new ticket, which cannot be made for the same pull request. Source: the spec of `ci-results` ("nothing SHALL start" only while GitHub refuses) and how a ticket in `questions` takes comments. Likelihood: Rare. To undo: "revert D19", which leaves such a ticket without a way on.

**D20. The comments of a fork's pull request and of CI that cannot be read are claimed per event.** Each is claimed in the notices table with a fingerprint of the event that caused it, before it is posted, and taken back when GitHub refuses it: a kill after GitHub took it posts no second one, and a later comment gets its own. When posting fails, the events stay new and `wozka watch` says it once. New notice kinds `ci-unreadable` and `fork` need no store step. Source: the claim pattern of the other notices. Likelihood: Rare. To undo: "revert D20", which posts once per ticket only.

**D21. Who can start work reaches the dispatcher from the poller.** A review on a pull request ticket counts only from those who can start work, and the dispatcher had no list. `Dispatch.pass` now takes the poller's list by repo; when it is missing for a repo, no review on a pull request ticket counts. Rejected: reading the list again in the dispatcher, which reads the configuration twice. Likelihood: Always in `wozka watch`. To undo: "revert D21", which needs another source for the list.

**D22. The admission's callback moves the ticket to `spec`, and a kill before it is covered.** The run is admitted first; the move from `triage` to `spec` follows in the callback, in its own transaction. A kill in between leaves the ticket in `triage` with a run that waits: the next start continues that run, as for every ticket. Source: decision 2, row 6. Likelihood: Rare. To undo: "revert D22", which moves the ticket in the admission's transaction.

**D23. A draft marked ready moves no pull request ticket.** For the factory's own pull request, `ready` moves a ticket in `build` to `review`. For a pull request ticket, the author's draft says nothing of the factory's work: the event is done, and the stage stays. Rejected: moving it to `review` before the verdict. Source: the spec of `pull-request-tickets` (the verdict moves it). Likelihood: Rare. To undo: "revert D23", which treats it as for any ticket.

**D24. When CI cannot be read for a later run, the run still starts.** A run of `review-fix` started by the developer gets `ci.json` with the state `unknown`, no checks, and GitHub's reason as a note. Rejected: refusing the run, which the developer asked for. Likelihood: Rare, when the token loses its rights during review. To undo: "revert D24", which refuses the run and says why.

**D25. A later run that cannot read its pull request starts nothing, and says so once.** Before a later run, the pull request is read again (D18). When it is closed on GitHub, or GitHub does not answer, nothing starts, the events stay new, and `wozka watch` says "nothing was started" and why, once, as for a refusal of the engine. The next pass tries again; a close event ends the ticket. Rejected: starting the run anyway, which would work on a closed pull request or without its CI; and a line at every pass. Likelihood: Rare. To undo: "revert D25", which says it at every pass.

**D26. `closeTicket` takes a `pull` option.** Decision 10 adds a rule ahead of `closingStep`. `closeTicket(…, { pull: true })` ends a ticket in any stage from `triage` (`PULL_ENDING`), posts nothing, closes no spec, and deletes no branch, also one the record marks as the factory's. `wozka watch` says merged or closed without a merge, what was removed, that the branch is left to GitHub, and for a ticket that never started that nothing had started for it. Source: decision 10 and the spec of `ticket-close`. Likelihood: Always for pull request tickets. To undo: "revert D26".

**D27. The old test that pull requests wait was replaced.** `test/dispatch.test.ts` had "tickets that are pull requests wait", for the requirement this change removes from `ticket-dispatch`. It is now "a pull request ticket", with the scenarios of the delta. Likelihood: Always. To undo: "revert D27", after which that test fails.

**D28. Dependabot was not tried with a push.** Task 1.3 says what to do without Dependabot. The test repo has no `.github/` folder and no pull request of Dependabot's, so `docs/pull-requests.md` says that this was not tried and that what it says of Dependabot is from GitHub's documentation. Likelihood: Always for this run. To undo: "revert D28", after a trial in a repo with Dependabot.

**D29. Instruction files match at any depth and in any case, ignored files included.** On a Mac, `claude.md` opens the same file as `CLAUDE.md`. The swap finds the files on disk with git's patterns, ignoring case, also where `.gitignore` hides them, so `.claude/settings.local.json` and all of `.claude/` are replaced during a step. Rejected: the exact spelling only, which a branch could get past with a lowercase name. Source: decision 7. Likelihood: Rare. To undo: "revert D29", which makes the swap easier to get past.

**D30. Every restore rewrites all instruction files and never follows a link.** The worktree is compared with git's record of the head commit: content, executable bit and link target. When anything differs, every instruction file is removed and the head's versions are written into a temporary folder, then renamed into place; a file under a folder that is a link is left out, as git leaves it out. Rejected: writing the files one by one, which keeps stale extra files and can write through a planted link. Source: decision 7. Likelihood: Always for pull request tickets. To undo: "revert D30".

**D31. The restore finishes also after the step was stopped.** The first test of an agent step showed that the restore ran git with the step's stop signal, which is set by then, so it stopped half done. The restore now runs without that signal. Rejected: skipping the restore after a stop, which leaves the base branch's files in the worktree until the next settle. Likelihood: Always, after every agent step. To undo: "revert D31", which brings the failure back.

**D32. A waiting conflict in an instruction file stops the swap.** When a merge waits with a conflict and a conflicting file is an instruction file, the swap refuses before it changes anything and names the file; other conflicts go on as before, and the restore never touches a conflicting file. Rejected: swapping it, which would show the branch's version inside the conflict markers. Source: decision 7. Likelihood: Rare. To undo: "revert D32".

**D33. An agent's edit to an instruction file is named, and the step still succeeds.** The spec says the edit is not committed and is said in `wozka watch`. The step's standard error names the file, and its result does not change. Rejected: failing the step, which would stop runs where an agent only tidied a file; the edit is dropped anyway. Source: the spec of `pull-request-tickets`. Likelihood: Rare. To undo: "revert D33", which fails the step.

**D34. The base branch is merged only when the factory's trial merge conflicts, or when asked.** Decision 8. `update` on a pull request ticket fetches the base; when the branch holds it already, or `git merge-tree --write-tree` finds no conflict and nothing asked, the result is `current` and the worktree is not touched; `change.diff` is written in every case. The worktree manager keeps the base it started from and refuses another, so `update` cannot merge a base other than the recorded one. Rejected: a trial merge in the worktree, which touches the agent's files. Likelihood: Common. To undo: "revert D34", which merges the base into every pull request that is behind.

**D35. A bad `update.json` fails the step.** It must be a plain file under 4 KB, not a link, JSON with a text `why`; other keys are ignored, and it is removed after the update. Anything else fails the step and merges nothing, and `--if-asked` on an issue's ticket is refused. `docs/workflows.md` says so. Rejected: ignoring a bad file, which would let the agent think its request was granted. Likelihood: Rare. To undo: "revert D35", which ignores such a file.

**D36. A push of a fork's pull request is refused in two places.** `push` refuses before it connects, and so does `pushWorktree`, the worktree manager's push, so that no other caller can push a fork's branch. Rejected: one check in the step only. Source: the spec of `host-steps`. Likelihood: Common for pull requests from forks. To undo: "revert D36", which removes the second check.

**D37. Every verdict of a fork's pull request says that the factory cannot push to a fork.** The spec asks for it when its CI is red. The sentence of decision 9 follows the line "Judged at …" in every verdict of a fork, because it is always true and then does not depend on `ci.json`, which the agent can change in the worktree. Rejected: only with red CI, read from that file. Likelihood: Common for forks. To undo: "revert D37", which adds it only when `ci.json` says red.

**D38. `status` treats a ticket as a pull request ticket by its record or its own thread.** A ticket whose own thread is a pull request, or that has a record, moves the items of that pull request on Projects; only items whose content is that same pull request move, and `--to review` moves it from `build` to `review` also when no Project moved. A ticket whose key GitHub knows only as a pull request, and that is none of the factory's, still says `not-an-issue`. The old test "a pull request handed over as the ticket is not an issue", which the delta makes wrong, was replaced. Source: the spec of `ticket-status`. Likelihood: Common. To undo: "revert D38".

**D39. Shared test helpers grew.** `ticketAtGitHub` takes `branches`, the stand-in for GitHub's `act.pull` takes a `number`, forks and CI, and `ProjectItem.content` carries `kind`. Two expected values in `test/github-api.test.ts` and the issue contract changed with it. `test/pull-at.ts` is a new harness for pull request tickets with the poller, the engine and the dispatcher. Likelihood: Always in tests. To undo: "revert D39".

**D40. A triggered pull request is read only when a run slot is free.** The code review on 2026-12-21 found that the dispatcher read each triggered pull request and its CI, with the logs of failed jobs (up to 10 MB each), before it checked `parallel`, and dropped the result when no run could start, at every pass. Now a pull request ticket that waits for a decision is skipped, unread, while `parallel` runs run. The logs are read only for a decision that starts `pr-fix`, so they are read only when the run starts. What you notice: the notices "its CI has not finished", "a pull request of the factory's", "a developer's spec" and the comment that CI cannot be read come at the first pass with a free slot, not before. Rejected: moving the read of the logs into the launch of the run only, which still reads the pull request and its CI at every pass. Source: decision 3 (CI read for the decision) and the dispatcher's `parallel` rule. Likelihood: Common when more pull requests are triggered than `parallel` allows. To undo: "revert D40", which reads them again before the check.

**D41. Whether a pull request changes only a spec is found once for each head commit.** The same review found that a developer's spec, whose events stay new (D17), and a pull request whose CI waits fetched its head into the factory's clone at every pass. The dispatcher now keeps, in memory and by ticket, the head commit and base branch for which it found the answer, and fetches again only for a new head commit or base. The pull request itself is still read at every pass, as the poller reads GitHub at every pass. Rejected: not deciding again until a new event, which misses a new commit: the poller records no event for one. Source: decision 2. Likelihood: Common for a spec pull request with a trigger. To undo: "revert D41", which fetches at every pass.

**D42. A run on a pull request moved to another base branch is refused, said once.** The code review found that a later run of a pull request whose base branch was changed on GitHub reads the new base, while its worktree keeps the old one. A test showed that the run did not merge the old base, as the review thought: the worktree manager refused it, so the run failed with "has a worktree already", and the failure was told on the pull request. Now `readForRun` refuses it before the run, and records nothing. `wozka watch` says once: "nothing was started. Pull request #n … now merges into <new>, but the factory works on it from <old>. Change its base back to <old> on GitHub to go on." The events wait, and the run starts once the base is moved back. The `reply` step still finds the pull request by branch and base; that is the same pair once this check has passed, so it is left as it is (Rare: the base moves while a run runs). Rejected: making the worktree again on the new base, which is still open (question 3 of the report). Source: the worktree manager's rule that a ticket keeps its base. Likelihood: Rare (a base branch changed after a run). To undo: "revert D42", which lets such a run fail at its worktree again.

**D43. An edit in `wozka shell` to an instruction file of a pull request ticket is not kept, and the docs say so.** Answered by the maintainer on 2026-12-21 (option A). The restore after each agent step writes the pull request's versions of `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.claude/` and `.mcp.json` from the factory's git, so a change made to them in the shell is lost at the next agent step, with no message. `docs/sandboxes.md` now says so, and why: after a kill between the swap and the restore, a shell edit cannot be told apart from a base branch's file left in the worktree. Rejected: a message when the shell starts (it cannot warn when the edit is lost), and keeping shell edits (it weakens the guard). Likelihood: Rare (a developer edits these files in the shell of a pull request ticket). To undo: "revert D43", which removes the sentence.

**D44. What task 1.1 found on the real GitHub so far.** On 2026-12-21 the maintainer set up a private repo of a second personal account with a pull request on a Project of that account, and a fine-grained token for it. Found: the settings of a fine-grained token offer no right for check runs ("Checks"), so on a private repo the Actions jobs always stand in for them (D3); a fine-grained token of a personal account offers no right for Projects, and GitHub counts the pull request's item but does not show it, which the factory reports as on no Project it can see. `docs/github.md` and `docs/testing.md` say so, and `test/github-docs.test.ts` follows them. Then, with "Commit statuses: Read-only" and "Actions: Read-only" added: the check runs are still refused with 403, the statuses and workflow runs are read, and `readCi` reads the CI with the Actions jobs in place of the check runs, with its note. The contract test expected check runs to be read with the rights; it now expects them refused in both cases, and the stand-in refuses them for a token with the rights, as GitHub does. Then the maintainer asked for the log: a workflow that runs only when started by hand, with one job that fails on purpose, was added to that repo and run once. `readCi` with logs found the failed job through the Actions jobs and read its log through GitHub's redirect, whole, with the line that the job wrote. Then the contract tests got a test of this: `readCi` with logs on the head of the default branch finds a failed job and reads its whole log, which holds the line named by `WOZKA_TEST_GITHUB_CI_LOG`; without that variable it is skipped. `docs/testing.md` gives the workflow and the command. The stand-in passes it with a failed job of its own, and the real GitHub passes it; named with a line the log does not hold, it fails. Moving an item on a Project of an organization is left (unverified), as the maintainer decided on 2026-12-21. To undo: "revert D44", which puts the (unverified) sentences back, expects check runs to be read with the rights, and removes the test of the log.
