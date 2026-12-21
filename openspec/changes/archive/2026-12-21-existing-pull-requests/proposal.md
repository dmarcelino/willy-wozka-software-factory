# Proposal

## Why

Section 2 of `requirements.md` lets a developer hand the factory a pull request it did not open, such as one from Dependabot, with the same trigger as a ticket. If CI is red, the factory fixes the pull request. If CI is green, it tests the change and comments with its findings and a verdict. Today a pull request with the trigger is left alone: its events stay new, and `wozka watch` says once that pull requests are not worked on yet.

This is piece 18 of `docs/factory/build-plan.md`: "Existing PRs (red CI, green CI with a verdict)". It also takes what earlier pieces left to it:

- piece 14: a pull request with the trigger is not triaged, and its events stay new
- piece 13: pull requests as tickets, for the status step
- piece 6: the worktree that starts from an existing pull request's branch, built but not yet used

## What Changes

- **A pull request is its own ticket, with no triage.** Triggering a pull request records a ticket for it, as it does now. The dispatcher does not triage it. It reads the CI of the pull request's head commit and chooses the workflow from that: `pr-fix` when CI is red, `pr-check` when CI is green or the pull request has no CI. The run of the chosen workflow is admitted for the trigger, and the ticket moves to `spec`, as a routed ticket does.
- **CI that has not finished is waited for.** While a check is queued or running, or waits for a person to approve it, no run starts. The trigger stays new, `wozka watch` says once why, and each pass reads CI again. The decision is made once nothing waits, on the whole picture.
- **`pr-fix` fixes red CI.**
  1. Its agent reads `.wozka/in/ci.json`, the failed checks with their summaries and the end of their logs, as marked data with a size cap. It fixes the cause and runs the tests in the sandbox.
  2. The factory commits and pushes to the pull request's own branch, never by force.
  3. It posts one comment on the pull request: what failed, what changed, what was tested, and that CI runs again.
  4. The ticket moves to `review`.

  CI is not watched afterwards. If CI is red again, a comment from someone who can start work starts the next fix.
- **`pr-check` gives a verdict on green CI.** Its agent reads the change against the base branch and the CI picture, runs the tests in the sandbox, and writes what it tested, its findings and one of three verdicts. The factory posts them as one plain comment on the pull request, never as a review. The verdict line is fixed by the factory:
  - 🟢 **Ready to merge**
  - 🟠 **Merge after the points below**
  - 🔴 **Do not merge**

  Nothing is committed or pushed. The ticket moves to `review`.
- **Pull requests from a fork get a verdict only.** The factory's token reaches only the repo, so it cannot push to a fork. A fork's pull request always gets `pr-check`. When its CI is red, the comment adds that the factory cannot push to a fork, and the findings say why CI fails. A later comment asking for a change gets one comment saying the same, and starts nothing.
- **The base branch is merged only when the work needs it.** On a pull request the factory works on, `update` merges the latest base branch only when the factory's own git finds that the branch conflicts with it, or when the fix agent says that a failure comes from an outdated base. Otherwise the branch keeps its history as its author left it.
- **The branch is followed, not owned.** Each run of a pull request ticket starts from the latest commit of the pull request's branch, as GitHub has it then. Commits of an earlier failed run that were never pushed are dropped, and that is said. Where the branch moved during a run, the push changes nothing, and the run fails with its comment. The factory never deletes the branch.
- **Agent instruction files come from the base branch.** Before each agent step of a pull request ticket, while its sandbox is stopped, the host replaces the agent's instruction files with the base branch's versions: `AGENTS.md`, `CLAUDE.md` and `CLAUDE.local.md` at any depth, and `.claude/` and `.mcp.json` at the root. After the step it restores the branch's versions from the factory's own git. The agent still reviews changes to those files in the diff, like any other change. Changes the agent makes to them are not kept, and are said.
- **After the check or the fix, the review loop applies.** A comment or review in `review` from someone who can start work starts `review-fix` on the pull request's branch. On a pull request the factory did not open, a review from a colleague who is not on the list starts nothing: it is meant for the pull request's author. A trigger again starts nothing.
- **A merge or a close ends the ticket.** A pull request ticket has no issue to start over on. Its merge, or its close without a merge, ends the ticket in any stage. The sandbox, the worktree and Archon's folders are removed, and the branch stays.
- **The status moves on the pull request's Projects.** The status step moves the Status of the pull request itself on each Project it is on, as it does for an issue, and `status --to review` moves a pull request ticket from `build` to `review`.
- **CI is read with optional read rights.** Check runs, commit statuses and the logs of failed jobs are read for the head commit. A public repo needs no new right. On a private repo the token needs read rights that it does not ask for today. Without them, the pull request gets one comment that its CI cannot be read, naming the rights, and nothing starts.
- **Pull requests that are left alone.**
  - A pull request the factory opened for a ticket, its code or its spec pull request: a trigger on it starts nothing, and is said once.
  - A pull request whose changes are all under `openspec/changes/`: it waits for piece 19 (a developer's own spec), as all pull requests wait today, and is said once.
- **Failures are told as for the other workflows.** A failed run of `pr-fix` or `pr-check` gets one comment on the pull request. The reason is in `wozka watch`, and nothing is tried again by itself. A comment from someone who can start work starts that workflow again.

Decided before this proposal, in `requirements.md`, `configuration.md`, the red team review and the build plan:

| What | Where |
|---|---|
| A pull request the factory did not create is handed over with the same trigger; red CI is fixed, green CI is tested and gets findings and a verdict; handing it over allows pushes to its branch | Requirements, section 2 |
| On such a pull request the agent's instruction files (`AGENTS.md`, `CLAUDE.md`, `.claude/`) are read from the base branch; changes to them are reviewed like any other change | Requirements, section 2; red team finding 3 |
| The factory never merges; where a workflow ends in a recommendation it comments with what it tested, its findings and a verdict | Requirements, section 3, step 5 |
| CI logs and bot comments reach agents as marked data with a size cap | Requirements, section 10; red team finding 3 |
| The worktree starts from the pull request's branch | Requirements, section 7; built in `worktree-manager` |
| The trigger on a pull request, with the assignee rule, is recorded | Built in `github-poller` |
| The factory deletes only a branch it created | Built in `review-loop-and-close` |
| One comment per failed run, the reason in `wozka watch`, no automatic retry | Requirements, section 13, item 2, for the other workflows |

Answered by the maintainer on 21 December 2026, while this proposal was written:

| Question | Decision |
|---|---|
| CI still running, or no CI | Wait while a check is queued, running, or waits for a person; say it once in `wozka watch`; decide again at each pass. No CI at all is the green path |
| CI still red after a fix is pushed | One fix run per ask. The fix runs the tests in the sandbox before pushing. CI is not watched afterwards: a comment from someone who can start work starts the next fix |
| Pull requests from a fork | A verdict only. On red CI the comment says that the factory cannot push to a fork, and the findings say why CI fails |
| Merging the base branch into the pull request's branch | Only when the work needs it: a conflict with the base branch, or a failure the fix agent traces to an outdated base |
| How the verdict is posted | A plain comment, never a review, with three verdicts, each with an emoji in its colour: 🟢 ready to merge, 🟠 merge after the points below, 🔴 do not merge |
| Who steers the factory on a handed-over pull request | Only comments and reviews of people who can start work start runs. A colleague's review is meant for the pull request's author |
| A comment after the verdict | Starts a fix run through the review loop (not on a fork) |
| A developer's spec handed over as a pull request | Left for piece 19 while its changes are all under `openspec/changes/` |
| The token's rights for reading CI (section 13, item 11) | Optional read-only rights. Without them on a private repo, one comment names them and nothing starts. Item 11 stays open for the write rights |

Decisions of this proposal, without the maintainer's answer:

| Decision | Why |
|---|---|
| The workflows are named `pr-fix` and `pr-check`, tagged neither `ticket` nor anything triage reads | Only the dispatcher starts them; triage never sees a pull request |
| What counts as red: a check run concluded `failure`, `timed_out` or `startup_failure`, or a commit status `failure` or `error`, on the head commit, latest run per check. What waits: `queued`, `in_progress`, `waiting`, `requested`, `pending` and `action_required`. `cancelled`, `stale`, `neutral`, `skipped` and `success` are not red | A cancelled run is usually one that a newer run replaced. `action_required` waits for a person, as the secrets gate of red team finding 1 does |
| A pull request ticket moves to `spec` when the run of its workflow is admitted, and the workflow's `started` moves it to `build` | The stages and the rows of the dispatcher stay as they are for a routed ticket |
| `update` decides on a conflict by the factory's own trial merge, not by GitHub's `mergeable` field | Host decisions come from the factory's own git (section 10) |
| The fix agent asks for the base branch with a file, `.wozka/out/update.json`, which can only ask for a merge of the recorded base branch | Output of an agent is data: the file holds a reason and chooses nothing else |
| The verdict is a value from a fixed list in `.wozka/out/verdict.json`; the factory writes the verdict line, and the agent's text goes through the rules for outgoing text | An agent cannot write a verdict the factory does not know, and bot commands such as `@dependabot merge` are made harmless as in every comment |
| The verdict names the commit it judged | The branch can move after the check |
| The instruction files are swapped by the host between steps, not hidden by a setting of Claude Code | It does not depend on one agent, so it holds for Codex (piece 26) too, and the host restores from its own git, never from the worktree. Task 1.2 tries it with the real sbx |
| Logs: the end of each failed job's log, 20,000 characters per job and 100,000 in all, oldest jobs cut first; check summaries cut at 4,000 characters each | The same kind of cap as bot comments and triage's input |
| A pull request ticket is not on the circuit breaker's list of exceptions | The same limits as any ticket |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| CI jobs with secrets on a branch the factory pushed to. A push by the developer's account to a Dependabot branch runs CI with the repo's secrets, where Dependabot's own runs get none | Red team finding 1; the gate is **(proposed)** in requirements section 7. The host's refusal of `.github/workflows/` changes still applies. The docs say so |
| What Dependabot does once the factory pushed to its branch (it stops rebasing it) | Section 13, "Unverified". Said in the docs; tried in task 1.3 where the test repo allows |
| The write rights of the token | Section 13, item 11 |
| Every pull request listing who asked for what | Section 10, "Can review". Not built by pieces 15 to 17 either |
| How `WOZKA.md` sections reach the prompts | Piece 23 |

Out of scope:

| What | Piece |
|---|---|
| A developer's own spec, also as a pull request | 19 |
| Jira | 20 |
| Starting work on a pull request from the CLI or the MCP server | 21 |
| A review by a second agent (Codex) | 26 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 18 | `pr-fix`, `pr-check`, the decision by CI | All of the below | A real model |
| Requirements, section 2, an existing pull request | Red CI fixed, green CI checked with a verdict, pushes to its branch | `test/pull-request-tickets.test.ts`, `e2e/pull-request.test.ts` | |
| Section 2, instruction files from the base branch (red team finding 3) | The swap before each agent step and the restore after it | Escape in `sandbox/`: a hook in the branch's `.claude/settings.json` and a `CLAUDE.md` that the agent must not see; control: a ticket that is no pull request sees its own | `wozka shell` on a pull request ticket |
| Section 3, step 5, a verdict | The verdict comment | `test/pull-request-tickets.test.ts` | |
| Section 3, ticket status | The pull request's own Project items | `test/ticket-status.test.ts` | Real GitHub, task 1.1 |
| Section 7, worktree from an existing branch | A fork's pull request from `refs/pull/<n>/head`; the branch followed at each run | `test/worktree.test.ts` | |
| Section 9, only the ticket's branch is pushed | The pull request's branch only, never a fork | Escape in `test/commit-push.test.ts`: a fork's pull request whose head branch name exists in the repo; control | |
| Section 10, who is authorized (red team findings 3 to 5) | Only people who can start work steer a handed-over pull request | Escape in `test/pull-request-tickets.test.ts`: a review of a colleague with write access; control: the same review on a factory pull request | |
| Section 10, CI logs as marked data with a cap | `ci.json` | Escape in `test/ci-results.test.ts`: a log longer than the cap, a log that asks the agent to do something; control | |
| Section 10, outgoing text | The verdict and the fix comment | Escape in `test/host-steps.test.ts`: `@dependabot merge` in the verdict text; control | |
| Section 10, output of an agent is data | `update.json` and `verdict.json` | Escapes in `test/host-steps.test.ts`: `update.json` naming another branch, a verdict outside the list; each with its control | |
| Section 10, host commands never trust the worktree (red team finding 2) | Instruction files restored from the factory's git; the branch never deleted | Escape in `test/ticket-close.test.ts`: the pull request's branch after a merge; control | |
| Section 13, items 2 and 11 | As decided above, for these workflows | As above | The write rights |

## Capabilities

### New Capabilities

- `pull-request-tickets`: a pull request handed to the factory: which pull requests are worked on, the choice of workflow by CI, waiting for CI, forks, the verdict comment, the fix comment, following the branch, the instruction files from the base branch during agent steps, and its end.
- `ci-results`: reading the CI of a commit: what counts as red, green and waiting, what reaches the agent in `ci.json` and its caps, and the rights it needs.

### Modified Capabilities

- `ticket-dispatch`: the rows for pull request tickets; the requirement that pull requests wait is replaced.
- `ticket-worktree`: a fork's pull request; the branch brought to its latest commit at each run.
- `default-workflows`: the workflows `pr-fix` and `pr-check` and their commands.
- `host-steps`: `update` on a pull request ticket and `--if-asked`; the step `verdict`; the fix comment on the ticket's own pull request; `status --to review` for a pull request ticket.
- `review-loop`: who starts a fix run on a handed-over pull request; the base branch merged only on a conflict there; forks.
- `ticket-close`: a pull request ticket ends at its merge or close.
- `ticket-status`: pull requests as tickets.
- `ticket-work`: failures of `pr-fix` and `pr-check` told on the pull request.
- `github-token`: the optional read rights for CI.

## Impact

- **Code.** New: `src/pull/` (which pull requests are worked on, the choice by CI, `ci.json`, the instruction files, the notices) and `src/github/ci.ts` (check runs, statuses, job logs). Changed:
  - `src/dispatch/dispatch.ts`: the rows for pull request tickets.
  - `src/engine/built-in.ts`: two workflows and three commands.
  - `src/host-steps/host-steps.ts`, `src/cli/host-step.ts`, `src/host-steps/status.ts`: `update --if-asked`, `verdict`, the comment and status for pull request tickets.
  - `src/worktree/worktrees.ts`, `src/worktree/clone.ts`: a fork's pull request, following the branch.
  - `src/sandbox/agent-step.ts` or `src/sandbox/ticket-sandbox.ts`: the swap of instruction files.
  - `src/close/close.ts`: the end of a pull request ticket.
  - `src/work/input.ts`, `src/work/notices.ts`.
- **State store.** One store step: a table of the pull request tickets, with the number, the head branch and repo, whether it is a fork, and the base branch, recorded when the factory decides. Runs, threads and worktrees are recorded as for any ticket.
- **Machine configuration.** None.
- **GitHub.** New reads: check runs and commit statuses of a commit, the jobs and logs of a workflow run, and the pull request's head repo. No new write.
- **Archon.** None beyond the runs the engine starts. The two workflows pass the existing checks.
- **Sandboxes.** None: the swap happens on the host while the sandbox is stopped.
- **Docs.** New `docs/pull-requests.md` (handing over a pull request, the decision by CI, the verdict, forks, Dependabot and red team finding 1, the rights). Changed:
  - `docs/poller.md`: the rows for pull request tickets.
  - `docs/workflows.md`: the two workflows, `ci.json`, `update.json`, `verdict.json`.
  - `docs/github.md`: the optional read rights.
  - `docs/review.md`: the review loop and the end on a pull request ticket.
  - `docs/sandboxes.md`: the instruction files.

  The decisions also go into the design docs, which are kept outside the public repo.
