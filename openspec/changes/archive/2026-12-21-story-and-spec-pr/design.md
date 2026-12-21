# Design

## Context

See `proposal.md` for why, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/engine/built-in.ts` | `triage`, `bugfix`, `trivial`, `review-fix` and their commands. A developer's or an approved repo's file of the same name replaces one |
| `src/dispatch/dispatch.ts` | The table per stage. `spec-approval` exists as a stage, but nothing moves a ticket there and no row reads it. Retry after a failure starts `routedRun(...).routedTo` |
| `src/host-steps/host-steps.ts` | `commit --text`, `update`, `push`, `pull-request [--draft]`, `comment`, `status`, `reply`. `recordPullRequest` records a thread of kind `pull-request` and moves `build` to `review` unless it is a draft. `moveStatus` moves `spec` to `build` at `started` |
| `src/worktree/push.ts` | Pushes the worktree's branch commit to the recorded branch through `clone.push(commit, branch)`, never by force, refusing a branch that moved |
| `src/close/close.ts` | `closeTicket` and `startOver`: close an open pull request on an issue close, delete the branch the factory created (`worktree.own_branch`), remove sandboxes, worktree and Archon's folders. `ENDING` holds `spec-approval`; `STARTING_OVER` is `build` and `review` |
| `src/review/input.ts` | `review.json` from the record, for the ticket's latest pull request |
| `src/poller/rules.ts` | Approval events (label or the comment `approved` from someone who can start work) on any pull request thread of a ticket, with the head commit as read |
| `src/sandbox/toolchain.ts`, `pins.json` | Tools from the repo's stack installed with mise when a work sandbox is made, sites closed again before an agent runs. `RECIPE.number` is part of a sandbox's fingerprint |

## Goals / Non-Goals

**Goals:**

- Thin workflows written natively, with the knowledge in commands that a developer or a repo can replace.
- Whatever decides that a build starts comes from the factory's records and its own git, never from a file of the agent or from text on GitHub.
- The close stage of piece 16 stays the one place that deletes branches and removes what the factory made.

**Non-Goals:**

- The exact wording of the commands and notices beyond what the specs require. They will be tuned on real stories.
- Reading the OpenSpec change on the host. The host knows the change's name and folder, and never parses its files.
- A setting for stories without approval (proposal).

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/engine/built-in.ts` | `story.yaml`, `spec-fix.yaml`, `story-build.yaml`; commands `openspec-setup.md`, `story-propose.md`, `spec-fix.md`, `story-apply.md`, `story-review.md` (decision 2) |
| `src/spec/records.ts` | The ticket's spec record: thread, branch, whether the factory created it, last pushed commit, change name, workflow after approval (decision 3) |
| `src/spec/approval.ts` | Whether an approval is valid (decision 5) |
| `src/spec/input.ts` | `.wozka/in/spec.json`, with the safe writer of `src/work/input.ts` (decision 6) |
| `src/spec/notices.ts` | The fixed texts: approval for another commit, failed spec fix, closing the spec pull request, the spec pull request's footer (decision 9) |
| `src/host-steps/host-steps.ts`, `src/cli/host-step.ts` | `push --spec`, `pull-request --spec --then <workflow>`, `close-spec`, `commit --message`, `reply --spec`, `openspec-check` (decision 4) |
| `src/worktree/push.ts` | Pushing to a branch named by the caller, which is the recorded branch or the spec branch computed from it |
| `src/dispatch/dispatch.ts` | Rows for `spec-approval`, retry by the latest failed run's workflow, the spec pull request's events (decision 7) |
| `src/close/close.ts` | The spec branch, the open spec pull request at the end, the start over from `spec-approval` (decision 10) |
| `src/work/notices.ts`, `src/state/runs.ts` | Failure notices for `story` and `story-build`; `failedWorkRuns` for `spec-fix` (decision 9) |
| `src/sandbox/toolchain.ts`, `src/sandbox/presets.ts`, `pins.json` | The OpenSpec CLI (decision 8) |
| `src/state/store.ts` | One store step: the table `spec` (decision 3) |

### 2. The three workflows

```yaml
name: story
description: Use this when the ticket asks for a new feature or a change of behaviour that deserves a spec a person approves before the build.
tags: [ticket]
nodes:
  - id: check
    bash: '"$WOZKA_BIN/wozka" host-step openspec-check'
  - id: setup
    depends_on: [check]
    when: "$check.output == 'missing'"
    provider: claude
    command: openspec-setup
  - id: commit-setup
    depends_on: [setup]
    bash: '"$WOZKA_BIN/wozka" host-step commit --message "Set up OpenSpec for the factory''s stories"'
  - id: propose
    depends_on: [check, commit-setup]
    trigger_rule: none_failed_min_one_success   # runs after a skipped setup, never after a failed one
    provider: claude
    command: story-propose
  - id: commit
    depends_on: [propose]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step push --spec'
  - id: spec-pull-request
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step pull-request --spec --then story-build --text .wozka/out/spec-pull-request.md'
```

```yaml
name: spec-fix
description: Answers comments on the ticket's spec pull request by revising its OpenSpec change. The factory runs it, never triage.
nodes:
  - id: fix
    provider: claude
    command: spec-fix
  - id: commit
    depends_on: [fix]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step push --spec'
  - id: reply
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step reply --spec --text .wozka/out/replies.json'
```

```yaml
name: story-build
description: Builds the approved spec of a story and opens its pull request. The factory runs it on an approval, never triage.
nodes:
  - id: started
    bash: '"$WOZKA_BIN/wozka" host-step status --to started'
  - id: apply
    depends_on: [started]
    provider: claude
    command: story-apply
  - id: commit
    depends_on: [apply]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: update
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step update'
  - id: review
    depends_on: [update]
    provider: claude
    command: story-review
  - id: commit-review
    depends_on: [review]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit-review]
    bash: '"$WOZKA_BIN/wozka" host-step push'
  - id: pull-request
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step pull-request --text .wozka/out/pull-request.md'
  - id: close-spec
    depends_on: [pull-request]
    bash: '"$WOZKA_BIN/wozka" host-step close-spec'
  - id: in-review
    depends_on: [close-spec]
    bash: '"$WOZKA_BIN/wozka" host-step status --to review'
```

- **Skipping the setup.** Tried with task 1.3 on the pinned Archon (`e2e/engine.test.ts`, "a step skipped by when…" and "a step that when lets run…"): `when` on an agent step reads a host step's output, and `checkWorkflow` accepts `when` and `trigger_rule` on it. A skipped step skips every step that depends on it under the default `all_success`, so `commit-setup` is skipped with it, and `propose` takes `none_failed_min_one_success` on `[check, commit-setup]`: it runs after a skipped setup, and not after a setup that failed or failed its check. The fallback (a setup step that always runs) is not needed.
- **`commit --message`.** The setup commit's message is fixed by the workflow, so the agent cannot change the label. With nothing to commit, it succeeds with `nothing`, as `commit --text` does.
- **No `update` in `spec-fix`.** The spec pull request holds only files under `openspec/`, and the code build merges the base branch anyway. A spec that conflicts with the base branch shows on the spec pull request, and `story-build` resolves it in its review step.
- **One agent step for apply, one for review.** Section 6's chain: `/openspec-propose`, apply, `/code-review` and fix, archive, e2e tests and fix, diagrams. Each agent step loses its conversation when the sandbox stops after it, so the review step does the review, the fixes, all tests, the archive and the pull request text in one conversation. The archive comes last, after the tests passed on the merged files.
- **Commands use the CLI.** `openspec instructions`, `openspec validate --strict`, `openspec archive -y`, `openspec init --tools none`. `--tools none` gives the repo the same files as `--tools claude` (`openspec/config.yaml` and two `.gitkeep`), and leaves no skills in the sandbox's home (task 1.2). A repo's own `.claude/skills/openspec-*` are not relied on: invoking skills inside the sandbox is untried (the same reason piece 15 gave for `/code-review`).
- **Alternative: one workflow with Archon's approval gate.** Not taken: Archon's waits are not used (build decision 6), and no run waits for days.
- **Alternative: a fixed name for the build, like `review-fix`.** Not taken: `--then` lets a developer's own spec workflow name its own build, and piece 19 can reuse `story-build` without a spec run.

### 3. The spec record

A store step adds:

```sql
CREATE TABLE spec (
  ticket_id INTEGER PRIMARY KEY REFERENCES ticket (id),
  branch TEXT NOT NULL,          -- <ticket branch>-spec
  own_branch INTEGER NOT NULL,   -- 1 when the factory's first push made it
  pushed_commit TEXT,            -- the last commit the factory pushed to it
  change TEXT,                   -- the OpenSpec change's folder name
  thread TEXT,                   -- the spec pull request's thread key
  then_workflow TEXT,            -- the workflow its approval starts
  closed INTEGER NOT NULL DEFAULT 0
) STRICT;
```

- **The thread stays of kind `pull-request`.** The poller reads it as any pull request of the ticket: events, reviews, review comments, approvals. The dispatcher and the close stage tell the spec pull request apart by `spec.thread`. That needs no change in the poller.
- **The branch name** is the recorded branch plus `-spec`. `wozka/<key>-…-spec` still starts with `wozka/<key>-`, so the rule "a branch of an unknown earlier attempt is not reused" covers it after a start over: a spec branch that GitHub refused to delete blocks the next worktree with the same message as piece 16.
- **`own_branch`** is 1 only when GitHub had no branch of that name before the factory's first push. A first push that finds one refuses (`moved` or an unknown commit), records 0, and the close never deletes it.
- **`change`** is computed by the host at each `push --spec`, from its own git: the folders that the ticket's commits add directly under `openspec/changes/` against the merge base with the base branch, `archive` left out. Exactly one, or the push fails before anything is sent. The name is data: it is checked as one plain path part (no `/`, no `..`, no leading dot) and never runs anything.
- **`pushed_commit`** is written in the transaction after GitHub accepted the push, or found it current.

### 4. The host steps

| Step | What it does |
|---|---|
| `openspec-check` | `lstat` of `openspec` in the worktree. A real folder prints `set-up`, nothing prints `missing`, anything else (a link, a file) fails and names it |
| `commit --message <text>` | As `commit --text`, with the workflow's text in place of the agent's file. `--text` and `--message` together are refused |
| `push --spec` | Computes `change` (decision 3), then pushes the worktree's branch commit to the spec branch with the same checks and LFS uploads as `push`, records `pushed_commit` and `own_branch` |
| `pull-request --spec --then <workflow>` | Needs `pushed_commit`. Opens a draft from the spec branch to the base branch, or finds the open one, with the agent's text and the factory's spec footer (decision 9). Records `thread` and `then_workflow`, and moves `spec` to `spec-approval`, in one transaction. In another stage it fails, unless it finds its own recorded pull request. `--then` must name a workflow by a plain name; whether it exists is checked when the approval starts it |
| `pull-request` | For a ticket with a spec record, the footer also links the spec pull request |
| `close-spec` | Needs the code pull request recorded. Posts the closing comment once (notice kind `spec-closed`, by the spec thread), then `PATCH /pulls/{n}` with `state: closed`, and marks `spec.closed`. A spec pull request that is closed on GitHub already gets no comment. No spec record: `nothing` |
| `reply --spec` | `reply` with the spec branch in place of the ticket's branch when it finds the open pull request, so the allowed ids are those of the spec pull request's vouched review comments |
| `status --to started` | Moves `spec` or `spec-approval` to `build` |

### 5. A valid approval

The dispatcher reads the ticket's spec record. For an approval event of a ticket in `spec-approval`:

1. The event's thread is `spec.thread`. An approval on another thread is done.
2. The event's `commit_id` equals `pushed_commit`. Otherwise the event is done, and the notice of decision 9 is posted once for it.
3. `then_workflow` is set.

Then the step is a run of `then_workflow` for the approval event, covering the older waiting events. Before `engine.start`, the dispatcher reads the worktree branch's commit through the factory's clone. When it is not `pushed_commit` (a `spec-fix` committed and its push failed), nothing starts, the event is done, and `wozka watch` says why. The comment that a failed `spec-fix` got already told the ticket.

- **Who approved** was decided by the poller: only someone who can start work makes an approval event (since `github-poller`). An approving review of a colleague is a `review` event, so it starts `spec-fix`, not the build. The approving review as an approval is piece 24.
- **The commit** comes from GitHub's head of the pull request when the poller read the approval, compared with the factory's own record. A person who pushes to the spec branch makes the head differ from `pushed_commit`, so the approval starts nothing.

### 6. What the agents read

`prepare` writes `ticket.json` for every run for work, as today. For `story-build` and `spec-fix` it also writes `spec.json`:

```json
{ "pullRequest": 40, "change": "add-order-export", "commit": "…", "folder": "openspec/changes/add-order-export" }
```

For `spec-fix` it writes `review.json` too, with `prepareReviewFix`. In `spec-approval` the ticket's latest pull request is the spec pull request, so the existing function gives its reviews and comments. A record, a mark and a cap work as in piece 16.

`spec.json` comes from the spec record, never from the worktree. A missing record or change fails the run before Archon starts, as `prepare` does today.

### 7. The dispatcher

New rows for a ticket in `spec-approval`, after the close rows, in this order. The first that applies wins:

| New events | Step |
|---|---|
| a merge of the spec pull request | done; `wozka watch` says that the spec was merged and still waits for an approval |
| `ready` of the spec pull request | done |
| none, and a run that waits | continued, as today |
| comments after a failed run that is not `spec-fix` (a `story-build` that failed before `started` moved the stage) | that run's workflow again |
| approvals, reviews and comments | the newest decides (decision 5 for an approval; otherwise `spec-fix` for the newest, covering the rest) |
| none, and the latest run is a failed `spec-fix` whose notice was not posted | the notice, tried again |

- **The close rows.** `closingStep` gets the spec record. A merge ends a ticket only when it is of a pull request that is not `spec.thread`. A close without a merge starts over when it is of the latest code pull request in `build` or `review`, as today, or of `spec.thread` in `spec-approval`. `STARTING_OVER` gains `spec-approval`, for that thread only.
- **In `build` and `review`.** Events of `spec.thread` (its close by `close-spec`, a late approval, a `ready`) are done with the stale events of earlier pull requests. `ofLatestPull` takes the latest code pull request, never the spec's. In `build` before the code pull request exists, the spec pull request is not a code pull request, so its close cannot start the ticket over.
- **Reading.** `newEventsOfReview` (`src/state/events.ts`) also takes every new event of tickets in `spec-approval`. The window of 1,000 stays per query.
- **Retry.** `again` starts `latest.workflow`, the workflow of the latest failed run, in place of `routedRun(...).routedTo`. For `bugfix` and `trivial` that is the same workflow. For a failed `story` it is `story`, for a failed `story-build` it is `story-build`. A failed fix run is not taken here: its own rows start it again.
- **The line after a run.** A run that succeeded with the ticket in `spec-approval` is said as "spec pull request opened, waits for an approval", for `story` and for `spec-fix`. It is not said as "did not reach review".

### 8. The OpenSpec CLI in the sandbox

- `pins.json` gains `tools.openspec`: `@fission-ai/openspec` 2.4.1, tried with task 1.2.
- `needsOf` adds `openspec` to the needs of every work sandbox, and `node` when the repo's stack brings no Node. Triage's light sandbox uses no toolchain, so it gets neither.
- `installTools` installs it with `npm install --global @fission-ai/openspec@<version>`, as `pnpm`, `yarn` and `bun` are installed today, with the sites of Node and `registry.npmjs.org` open for reading during the installation only. mise's npm backend is not used: it checks npm provenance against Sigstore's site, which stays closed (task 1.2).
- The CLI runs with the Node on the path: the repo's own version where its stack names one, otherwise the factory's pinned Node (24). OpenSpec 2.4.1 asks for Node 22.20 or later; on an older Node of a repo npm warns and the CLI is run anyway, a risk the maintainer accepted (below).
- The environment of agent steps sets `OPENSPEC_TELEMETRY=0` (task 1.2). The sandbox blocks every site anyway; the variable keeps the CLI from trying one.
- `RECIPE.number` goes up by one, so existing work sandboxes are made again at their next start.
- **Alternative: the repo's own OpenSpec from its `devDependencies`.** Not taken: a repo without OpenSpec has none, and the setup needs one.
- **Alternative: no CLI, the agent writes the files by hand.** Not taken: `openspec validate --strict` and `openspec archive` are what keep the change in the format.

### 9. Texts the factory adds

- **The spec pull request's footer**, after the agent's text and the factory's mark: "For #12. This pull request holds only the spec. To start the build, add the label `approved` or comment `approved`. To ask for changes, comment here. The factory closes it without a merge once the code pull request is open." The label's name comes from `labels.approved`. "For" is no closing word, so a merge of this pull request closes no issue.
- **The code pull request's footer**, for a ticket with a spec record: after `Closes #12`, "Spec: #40".
- **Approval for another commit** (notice kind `stale-approval`, one per event, counted like any comment): "This approval was for an earlier version of the spec. Approve the current version to start the build."
- **A failed `spec-fix`** (notice kind `work-failed`, on the spec pull request, once per run): "The changes to the spec did not finish. A review or a comment from someone who can start work starts them again."
- **`close-spec`**: "The build is in #41. This spec pull request is closed without a merge, as the factory does with every spec it has built."
- **The end with an open spec pull request**, posted uncounted like the other comments of the close stage: "This spec pull request is closed because the ticket ended."
- **The start over from a spec pull request** uses piece 16's comment with the link to the spec pull request.

Every text goes through `postText`: outgoing rules, secret scan, the `approved` refusal, announce, confirm.

### 10. The close stage

- **Branches.** `closeTicket` and `startOver` delete the spec branch after the ticket's branch, with the same rules: only when `spec.own_branch` is 1, the name from the record, gone or refused said and not stopping the end. The code branch of a ticket in `spec-approval` was never pushed: deleting it finds it gone, and says so only at debug level. It is the ordinary result for a story.
- **An open spec pull request at the end.** For every end, also a merge, an open spec pull request (`spec.thread`, open on GitHub, `spec.closed` 0) gets its comment and is closed, before the branches are deleted. On an issue close, the code pull request is closed as today.
- **A start over from `spec-approval`.** `startOver` takes the spec thread as the closed pull request. Its comment links it, the spec branch is deleted, and the rest is as in piece 16. The spec record is kept and marked `closed`. The next run for work after the triage makes a new record: the store step's primary key is the ticket, so `push --spec` replaces a closed record's row.

### 11. Tests

| What | Where |
|---|---|
| Valid approvals and their escapes | `test/spec-approval.test.ts`, with the stand-in for GitHub |
| The spec push, the spec pull request, `close-spec`, `--message`, `reply --spec`, `openspec-check` and their escapes | `test/host-steps.test.ts`, `test/commit-push.test.ts` |
| The rows for `spec-approval`, retry by the latest run's workflow | `test/dispatch.test.ts` |
| The spec branch and spec pull request at the end and at a start over | `test/ticket-close.test.ts` |
| The workflows pass `checkWorkflow`, triage's list, the commands' texts | `test/workflow-source.test.ts`, `test/default-workflows.test.ts` |
| The CLI in the needs and the recipe | `test/toolchain.test.ts` |
| A story end to end, with the real Archon and a script in the place of the model | `e2e/story.test.ts` |
| The CLI in a real sandbox, offline, its sites closed | `sandbox/` |

## Risks / Trade-offs

- [A lenient `trigger_rule` on `propose`] → `none_failed_min_one_success` still skips it after a failed setup, and after a setup that failed the check after its step (task 1.3). `checkWorkflow` refuses a lenient rule only before a child workflow, and `story` has none.
- [The pinned OpenSpec CLI is older or newer than the format a repo uses] → The release names the version, like Archon's. A repo whose `openspec/config.yaml` the CLI refuses fails the propose step, told once on the issue; `docs/stories.md` says how to see the version.
- [A repo whose OpenSpec uses a store that is not in the sandbox] → The CLI fails, and so does the run. Not handled; said in `docs/stories.md`.
- [A repo on a Node older than the CLI asks for] → OpenSpec 2.4.1 declares Node 22.20 or later. On the repo's Node 20.20 it worked in task 1.2, outside what the package supports. A Node too old for it fails the propose step, told once on the issue; `docs/stories.md` says so. Accepted by the maintainer on 20 December 2026.
- [Node in every work sandbox, also for bugfixes] → Some seconds and megabytes at the first start of a ticket's sandbox. The alternative needs the workflow's needs before the sandbox is made.
- [The spec pull request shows more than the spec, when the agent changed other files] → The command forbids it, and the person approving sees the diff. The host checks only that exactly one change folder is added. Enforcing "only `openspec/`" would refuse the setup commit's files.
- [An approval read after a revision was pushed starts nothing] → The notice says to approve again. Approving a text that changed later would be worse.
- [A developer comments `approved` on the issue instead of the spec pull request] → It is a comment, not an approval (the approval rule is for pull requests). It starts `spec-fix`, whose agent answers that nothing needs to change. `docs/stories.md` says where to approve.
- [An older release opens a store with the `spec` table] → It refuses the store, as for every step. Updates go forward only.

## Migration Plan

- One store step (`spec`). An older release refuses the store after it.
- A new sandbox recipe: work sandboxes are made again at their next start, with their worktrees unchanged.
- Tickets whose triage failed because `story` did not exist are in `triage` or `questions`. A comment from someone who can start work triages them again, and `story` is then there.
- Tickets in `spec` routed to a developer's own `story.yaml` keep running it. The factory's `story` only fills the place where no `story.yaml` exists.
- Rollback: the previous release's binary with a copy of the store made before the update (docs/state.md).

## Open Questions

- The exact texts of the five notices and of the commands. They will be tuned with the maintainer; the specs fix only what they say.

## Decisions during implementation

- **Task 1.3, `when` and the step after a skipped one (20 December 2026).** Archon's own source (`packages/workflows/src/dag/trigger-rule.ts`) and two tests with the real Archon show that a step skipped by `when` passes the skip on to every step that depends on it under `all_success`. Decision 2 now gives `propose` `trigger_rule: none_failed_min_one_success` on `[check, commit-setup]`. The stand-in Archon reads no workflow (a test gives it the script of a run), so nothing in it changes; the unit tests of `story` script the skipped and the run setup each.
- **Task 1.2, the OpenSpec CLI tried in a real sandbox (20 December 2026).** With sbx 0.56.0, in a ticket's work sandbox made by the factory, the npm registry opened for that sandbox alone during the installation:
  - **Package and version.** `@fission-ai/openspec` 2.4.1, the latest on 20 December 2026 (published 12 December), now in `pins.json` as `tools.openspec`. It has no install scripts, and needs 66 packages from the registry.
  - **Telemetry.** `OPENSPEC_TELEMETRY=0` switches it off (also `DO_NOT_TRACK=1`, or a `CI` value). `OPENSPEC_NO_UPDATE_CHECK` exists too. Without the variable the CLI did not wait either: the sandbox's proxy refuses its site at once.
  - **With every site closed**, `openspec init --tools claude` with stdin closed asked nothing and ended in 0.2 s; `openspec new change`, `openspec instructions … --json`, `openspec status`, `openspec validate --strict` and `openspec archive -y` worked.
  - **Does not hold as designed (for the maintainer):**
    - mise's npm backend (`mise install npm:@fission-ai/openspec@2.4.1`) fails: it checks npm provenance against Sigstore's TUF repository, a site that is closed. `npm install --global @fission-ai/openspec@2.4.1`, the way `pnpm`, `yarn` and `bun` are installed today, works with only `registry.npmjs.org` open.
    - 2.4.1 declares `node >=22.20.0` (every version from 1.17.0 on needs at least 22.12; 1.14.3 is the last for Node 20.19). In a sandbox of a repo on Node 20.20, npm warns `EBADENGINE`, and `init`, `validate --strict` and `archive -y` still worked. That is outside what the package supports, and a repo on an older Node was not tried. The spec scenario "A Node repo with its own version" expects the CLI to run with the repo's Node 20.
    - `openspec init --tools claude` writes its 7 skills to `~/.agents/skills/` in the sandbox's home ("for every project on this machine"), not into the repo. The repo gets only `openspec/config.yaml`, `openspec/specs/.gitkeep` and `openspec/changes/archive/.gitkeep`, which is what the setup commit holds. `OPENSPEC_SKILLS_SCOPE=project` would put the skills into the repo instead, and `--tools none` writes none.

- **Task 1.4, GitHub looked at (20 December 2026).** A contract test in `test/github-contract.ts` ("a draft from a second branch…") passes with the stand-in and against the maintainer's test repo: a draft opened from `<branch>-spec`, whose commits the ticket's branch never had on GitHub, is found by that branch and not by the other; its label and a comment `approved` show in the repo's event list and its comments as on any pull request; `GET /pulls/{n}` names the latest commit pushed to the spec branch as its head, which is what the poller records with an approval; and `PATCH /pulls/{n}` closes the draft without a merge.

- **Task 1.1, the maintainer's answers (20 December 2026).** Every row of "Chosen in this proposal" is confirmed, and so are the texts of decision 9. The row on the OpenSpec CLI changed with the answers to what task 1.2 found:
  - the CLI is installed with `npm install --global`, not with mise's npm backend;
  - a repo's own Node runs it, also when it is older than the CLI asks for: the risk is accepted;
  - the setup commit holds only files under `openspec/`: the setup runs `openspec init --tools none`, which, tried with 2.4.1 in a folder of its own, writes the same three files into the repo as `--tools claude` and no skills into the home folder.

  Decisions 2 and 8 and the risks follow. The specs needed no change: "installed like the other tools" holds for `npm install --global`, and the scenario "A Node repo with its own version" stays as written.

- **Tasks 2 to 9, what differs from the decisions above (20 December 2026).** Each is the smallest change that keeps the specs as written:
  - **The spec table has a `repo` column** (decision 3). The spec pull request's thread is a pull request of the repo, not of the ticket's tracker: for a ticket in Jira they differ. `repo` gives the thread's tracker to `close-spec`, the notices on the spec pull request and the close stage, without reading the worktree record, which the close removes.
  - **The CLI is added by `withFactoryTools`, beside `needsOf`** (decision 8). `needsOf` stays what the repo's files ask for; `src/sandbox/presets.ts` appends Node (when the stack brings none) and `openspec` to the needs of every work sandbox. The tests are in `test/presets.test.ts` and `test/ticket-sandbox.test.ts`: there is no `test/toolchain.test.ts` (decision 11).
  - **The stand-in sbx installs a tool by writing a program that prints its version**, when a test gives it no site to download from. Before, no test sandbox had a tool, and every work sandbox now has two.
  - **A spec pull request before the spec was pushed** is refused with the factory's own message ("has not pushed the spec"), not with GitHub's answer: the step reads the record before it calls GitHub.
  - **`close-spec` links the code pull request by its URL.** The rules for outgoing text escape a bare `#41` in the factory's own text, which would show as `\#41`. The comment of decision 9 reads "The build is in https://github.com/acme/webshop/pull/41."
  - **`pull-request --spec --draft` is refused** as a usage error: a spec pull request is always a draft.
  - **`spec.json` goes to `spec-fix`, `story-build`, and the workflow recorded with `--then`** (decision 6): a build of the developer's own reads it as the factory's does.
  - **The newest of approvals and comments is the newest by GitHub's time** (decision 7). The poller records labels from the repo's events and comments from its comments, in that order within a pass, so the order of the ids is not the order they happened in. Found by `test/spec-approval.test.ts`, "approved after a comment". The review loop keeps the order of ids.
  - **In `spec-approval`, every waiting comment starts the failed run's workflow again**, not only those recorded after it ended (decision 7, retry). All new events of that stage are read, so a comment written during a `story-build` that failed before `started` would otherwise start a revision of a spec that was approved.
  - **The dispatcher marks covered approvals and triggers done when a revision or a build is admitted.** The admission marks only comments and reviews done (`admitRun`, whose test keeps an approval new for triage). A kill between the admission and that leaves them new; the next pass judges them again.
  - **An approval on another thread, a review or comment on another pull request, and a trigger** are done with the step of `spec-approval`, and start nothing (decision 7 names only approvals on another thread).
  - **A stale approval stays new until its notice is posted**, and the next pass tries again; then it is done.
  - **The failure notice of a `spec-fix` uses the notice kind `work-failed`**, by the run, like that of `review-fix`, so `isWorkFailedTold` and `failedWorkRuns` find it; the stale approval has its own kind, `stale-approval`.
  - **At the end the spec branch is deleted only when it is the spec branch of the ticket's worktree, or the worktree is gone already** (decision 10). A closed record of an earlier attempt, whose spec branch went at its start over, is left alone.
  - **That the ticket's own branch was gone is not said in `spec-approval`.** The factory has no debug level: "only at debug level" became "not said".
  - **A start over does not close a spec pull request that is still open** (decision 10 names the end only). The factory deletes the spec branch it made, and GitHub closes a pull request whose branch is deleted a few seconds later (tried against GitHub in change `review-loop-and-close`, `docs/github.md`). A spec branch that is not the factory's stays, and so does its pull request. The record is marked closed.

- **After the code review (20 December 2026).**
  - **An event is of the spec pull request by its repo and its number** (`isOfSpec`), in the dispatcher, the judgement of an approval and the start over. By number alone, an issue in another repo with the same number would pass for the spec pull request.
  - **A `story-build` that is continued reads `spec.json` from the closed record.** Its own `close-spec` closes the record before `in-review`, so a stop between the two would fail the continued run before Archon starts.
  - **An approval counts only when GitHub's time of it is later than GitHub's time after the push of its commit.** The poller takes the head of the spec pull request when it reads an approval (since `github-poller`), so an approval made before a revision was pushed, and read after it, named the new commit. After a push of the spec, the step `push` reads the repo and records the `Date` of GitHub's answer in the spec record (`pushed_at`); a new commit forgets it until then, so a kill between the push and the read leaves no approval counting until the step is repeated. Both times are GitHub's, in whole seconds, and an approval in the same second as the push counts as before it: the cost is an approval to repeat, never a build of a version nobody approved. Escape tests in `test/spec-approval.test.ts`.
  - **A merged spec pull request is left as the specs say, with a known limit in `docs/stories.md`.** After a merge the factory cannot revise the spec (with a merge commit the push finds no change; after a squash the reply finds no open pull request), so every comment ends in the failure notice; an approval still starts the build. GitHub merges no draft, so this needs a person to mark it ready and merge it. Starting over on a merge would change three specs and leave the merged change on the base branch, which the next story would start from.
  - **The CLI on a repo's Node older than 20** stays as the maintainer decided (the repo's Node, risk accepted). `docs/sandboxes.md` now says that only Node 20 was tried, and that the CLI may fail on an older one.
