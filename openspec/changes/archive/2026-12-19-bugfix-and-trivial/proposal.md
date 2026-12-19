# Proposal

## Why

Triage routes a ticket and starts its workflow in the ticket's worktree, but the factory comes with no workflow to route to: `bugfix` and `trivial` do not exist, and a routed ticket stays in `spec` until its run fails on a missing workflow. Section 3 of `requirements.md` continues a ticket's life with the workflow, its pull request and the status of the ticket. Section 6 names the two shortest workflows: a bugfix and a trivial change.

This is piece 15 of `docs/factory/build-plan.md`: "Bugfix and trivial change, end to end to a PR". Together with pieces 14 and 16 it gives the first complete path from a ticket to a merged pull request, which is the first point at which the factory can be used on a real repo.

## What Changes

- **Two workflows come with the factory:** `bugfix` and `trivial`, tagged `ticket`, each with a "use this when" description, so that triage can choose them. Each one moves the status at `started`, lets an agent do the work and run the tests, commits, brings the worktree up to date with the base branch, lets a second agent step review the whole change and write the pull request, commits again, pushes, opens the pull request ready for review, and moves the status at `review`. `bugfix` asks for a test that fails without the fix. `trivial` does not.
- **The agent reads the ticket.** Before each run for work, the factory writes the vouched record of the ticket into `.wozka/in/ticket.json` in the worktree, while the sandbox is stopped: the same vouched part and caps as triage, and the workflow triage chose and how. Files in `.wozka/in/` are never committed, and the factory never reads them back.
- **A new host step, `update`,** merges the latest base branch into the ticket's branch, as requirements section 7 asks before the pull request. It writes the ticket's change against the base branch to `.wozka/in/change.diff` for the review. On a conflict it leaves the merge in the worktree for an agent to resolve, writes the conflicting files to `.wozka/in/conflict.json`, and succeeds with the result `conflict`. The next `commit` makes the merge commit, and refuses while a conflicting file still holds a conflict marker. Every other caller of the worktree manager keeps the rule that a conflict changes nothing.
- **The ticket's stage follows the work.** The host step `status --to started` moves the ticket from `spec` to `build`. Opening a pull request that is not a draft moves it from `build` to `review`. Both happen whether or not a Project's Status was moved.
- **A failed run is told once and can be tried again.** When a run of a routed workflow fails or reaches its time limit, the ticket gets one comment that the work did not finish and that a comment from someone who can start work starts it again. The reason is shown in `wozka watch` only. Nothing is tried again by itself. Such a comment on a ticket in `spec` or `build` whose latest run for work failed starts the routed workflow again, in the same worktree, for that comment.

Decided by the maintainer on 19 December 2026, before this proposal was written:

| Question | Answer |
|---|---|
| A bugfix or trivial run that fails (section 13, item 2, after triage) | As for triage: one comment on the ticket, the reason in `wozka watch`, no automatic retry, and a comment from someone who can start work starts the workflow again |
| Who resolves a conflict with the base branch before the pull request (build plan, piece 6, "left to 15 and 16") | An agent, in the sandbox. The merge is left in the worktree for it |
| What a pull request holds as evidence (section 13, item 8, for these two workflows) | The list of section 9, written by the agent: a short summary for non-technical readers, a table of the changed files with one line each, the tests it ran and their results, and a check of the change against the ticket. Confirmed with task 1.1: the table of changed files stays |
| Draft or ready | Ready for review: there is no spec approval for these workflows, so the pull request is where a person decides |

Chosen in this proposal. The maintainer confirmed every row on 19 December 2026, together, when starting the unattended run (task 1.1):

| Question | Choice | Why |
|---|---|---|
| How the work agent gets the ticket | `.wozka/in/ticket.json` in the worktree, written before each run, vouched part only, with triage's caps | The agent needs the ticket, and only the vouched part may reach it (section 10). A file in the worktree needs no new mount. The factory never reads it back, so an agent that changes it changes nothing but its own view |
| The steps | `bugfix`: status `started`, fix, commit, update, review, commit, push, pull request, status `review`. `trivial`: the same, with a change step that asks for no failing test | Section 6, with the tests run again after the update (section 7) by the review step, which always comes after it |
| Planning | Part of the agent's first step, not a step of its own | A step of its own would lose its conversation when the sandbox stops after it, and the plan would have to be kept in a file |
| The review step | An agent step with a command of the factory's, `review-change` | Claude Code's `/code-review` inside the sandbox is untried. A command of the factory's can be replaced like any other |
| Where the review sees the change | `.wozka/in/change.diff`, written by `update` from the factory's own git | The agent's git in the sandbox knows only snapshots of the files, not the base branch |
| Where the stage moves | In the host steps `status --to started` and `pull-request`, in the same transaction as their record | Those are the moments requirements section 3 names. A workflow that never calls them stays in `spec` or `build`, and is said in `wozka watch` |
| A conflict that waits from an earlier run | Undone when the next run opens the worktree: the files go back to the branch's last commit | `update` refuses a worktree with uncommitted changes, so only the merge and the work on it are lost, and the next `update` makes them again |
| Comments while a ticket is in `build` and its run did not fail | Stay new | They belong to the review loop, piece 16 |
| A run that succeeded without opening a pull request | Said in `wozka watch`. The ticket stays where it is | A workflow of the developer's may end without one. Nothing in this piece acts on it |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| The base branch moving after the pull request is open | Requirements, section 13, item 3; piece 16 |
| Caps on review rounds, and comments on the pull request | Section 13, item 7; piece 16 |
| A work agent that finds nothing to change, or needs to ask | Reported as a failed run. A way for it to ask is not planned |
| How `WOZKA.md` sections reach the prompts | Configuration, section 10, item 3; piece 23 |

Out of scope:

| What | Piece |
|---|---|
| The workflow `story` and the spec pull request | 17 |
| Reviews, merges and closes of the pull request, a close of a routed ticket's issue, and removing the worktree and sandbox at the end | 16 |
| Pull requests as tickets | 18 |
| A developer's own spec | 19 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 15 | `bugfix` and `trivial`, end to end to a pull request | All of the below | A real model |
| Requirements, section 3, steps 3 and 4 | The chosen workflow runs and opens a pull request | `e2e/bugfix.test.ts` with the real Archon and a script in the place of the model | Watching the pull request (16) |
| Section 3, ticket status | `started` and `review` called by the workflows; the ticket's stage follows | `test/ticket-work.test.ts` | |
| Section 6, the default workflows | `bugfix` and `trivial`, tagged `ticket`, with descriptions | `test/workflow-source.test.ts`, `test/default-workflows.test.ts` | Codex as reviewer (26) |
| Section 7, brought up to date before the pull request, tests run again | `update`, then the review step that runs the tests | `test/host-steps.test.ts`, `test/worktree.test.ts` | |
| Section 9, what a pull request holds | The review step's text, through the outgoing-text rules, with the factory's mark and `Closes #n` | `test/default-workflows.test.ts` | |
| Section 10, "vouches for the thread" | The work agent reads only the vouched record | Escape in `test/ticket-work.test.ts`: a held-back comment and an edit, each with its control | |
| Section 10, "Host commands never trust the worktree" | `.wozka/in/` never committed; whether a merge waits comes from the factory's records, not from a file | Escapes in `test/commit-push.test.ts`: a file in `.wozka/in/`, a `conflict.json` written by the agent; in `test/ticket-work.test.ts`: a link in the place of `.wozka/in` or of a file in it; each with its control | |
| Section 10, a repo's `.archon/` content | A merge with a conflict that brings unapproved `.archon/` content is refused before the agent step | Escape in `test/host-steps.test.ts`, with its control | |
| Section 13, items 2, 3 and 8 | As decided above | As above | Item 2 beyond these two workflows; item 3 after the pull request |

## Capabilities

### New Capabilities

- `default-workflows`: the workflows the factory comes with for tickets: `bugfix` and `trivial`, their steps, what each agent step is asked to do, and what the pull request holds.
- `ticket-work`: a routed ticket's work: what its agent reads, how its stage follows the host steps, how a failed run is told, and how a comment starts it again.

### Modified Capabilities

- `host-steps`: the step `update`; `commit` making the merge commit and refusing conflict markers; `.wozka/in/` never committed; `push` refused while a merge waits; `status --to started` and `pull-request` moving the ticket's stage.
- `ticket-worktree`: a merge whose conflict is left for an agent, on request, and undone when the next run opens the worktree; the rule that a conflict changes nothing holds otherwise.
- `ticket-dispatch`: a comment on a ticket in `spec` or `build` whose latest run for work failed starts the routed workflow again.

## Impact

- **Code.** New: `src/work/` (the ticket's input, failure notices, the stage moves). Changed: `src/engine/built-in.ts` (two workflows, three commands), `src/engine/engine.ts` and `archon-engine.ts` (a `prepare` for a run for work), `src/host-steps/host-steps.ts` and `src/cli/host-step.ts` (`update`, stage moves), `src/worktree/worktrees.ts` and `commit.ts` (a merge left for an agent), `src/dispatch/dispatch.ts` (failure notice, retry).
- **State store.** No new step: a worktree in a new state, `merging`, which an older release refuses to touch, and the failure notice in the existing `notice` table.
- **Machine configuration.** None.
- **GitHub.** No new kind of call. The pull request is opened without `draft`.
- **Archon.** None beyond the runs the engine starts. Both workflows pass the existing checks.
- **Dependencies.** None.
- **Docs.** New `docs/workflows.md` (the two workflows, the input, replacing them). Changed: `docs/sandboxes.md` (the step `update`), `docs/worktrees.md` (a merge left for an agent), `docs/poller.md` (retry by a comment), `docs/triage.md` (the workflows that can be chosen now). The decisions also go into the design docs, which are kept outside the public repo.
