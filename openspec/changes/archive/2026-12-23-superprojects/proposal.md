# Proposal

## Why

Section 7 of `requirements.md` says: "A repo made of submodules is supported. A change that touches several repos gets one folder holding a worktree of each, in one sandbox, all at the latest base branch." Today a ticket has one repo, one worktree and one pull request, and the folder of a submodule has to stay empty. An agent cannot build such a repo, and cannot change it.

This is piece 22 of `docs/factory/build-plan.md`: "**Superprojects.** One change folder with a worktree per repo at the latest base branch, one PR per repo. Sits on pieces 6 to 9. Untested on Archon, so it starts with a short experiment."

## What Changes

- **A project can name its submodules.** An entry of `projects` with one `repo` can have a list `submodules` of repos. Where each belongs comes from `.gitmodules` on the superproject's base branch.
- **One folder with every repo in it.** A ticket's worktree of the superproject holds, in the folder of each listed submodule, a worktree of that submodule's own repo, at the latest commit of its base branch. All have the ticket's branch name, and all are in one sandbox.
- **Every `.git` file in that folder is guarded.** Archon looks into submodules with git on the host. Each worktree's `.git` file is hidden from agents, and checked and restored after each step, as the one file is today.
- **The host steps work on all repos.** `commit` makes one commit in each changed repo, `update` merges each base branch, `push` pushes each changed repo. The agent still writes one text for each.
- **One pull request per changed repo.** The superproject's comes last. Each links the ticket and the pull requests opened before it. The pointers to the submodules' commits stay as they are.
- **The ticket ends with its last pull request.** A merge of one leaves the others open. When all are merged, the factory closes the GitHub issue, because no single merge can do that.
- **The review loop covers every pull request of the ticket.** One fix run answers what waits on any of them, and can open a pull request in a repo it changes for the first time.
- **Triage reads the whole code**, the submodules in their folders.
- **One toolchain for all.** The sandbox gets the tools and sites of every repo. Each repo's `.wozka/sandbox.yaml` needs its own approval.

Decided before this proposal:

| What | Where |
|---|---|
| One folder with a worktree per repo, one sandbox, all at the latest base branch, and not at the commit the superproject pins | Requirements, section 7; configuration, section 4 |
| Bumping the pointers is left to the user (for now) | Requirements, section 7 |
| A superproject follows only its own tracker (for now) | Requirements, section 8 |
| `.gitmodules` is read from the base branch only | Requirements, section 10; red team finding 2 |
| A Jira project can map to a superproject | Configuration, section 3 |
| One pull request per repo | Build plan, piece 22 |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The developer lists the submodules in `config.yaml`. The sketch in `configuration.md`, marked (proposed), finds them from `.gitmodules` alone | Otherwise a commit in the superproject could bring any repo the developer has a token for into the sandbox, also one of another project with other people. Nothing in a repo may widen access |
| A submodule that is not listed keeps an empty folder, as today | It fails closed. The agent and `wozka watch` are told which ones |
| Every listed submodule gets a worktree, whether the ticket changes it or not | The mounts of a sandbox are fixed when it is made, and a build needs the unchanged repos too. Triage need not guess which repos a ticket touches: git shows it afterwards |
| Worktrees are in the submodules' own folders, not side by side | Build files name each other by those paths. Tried with git 2.54 on 22 December 2026: it works |
| A submodule can be read only: when there is no token for it, or when it is public and the superproject is not. A commit with changes in one is refused | A third-party library needs no token. Branch names, commit messages and pull requests come from the ticket, and would publish a private ticket in a public repo |
| A public superproject with a submodule that is not public is refused | Agents would describe private code in public pull requests |
| A repo belongs to one entry of `projects`, also as a submodule | The rule of today. It keeps one list of people per repo |
| Nothing is triggered in a submodule's repo, neither an issue nor a pull request. `wozka watch` says so once | A superproject follows its own tracker. The price: Dependabot's pull requests there cannot be handed over |
| One text for all pull requests of a ticket | Each reviewer sees the whole change, and the workflows of a developer go on working |
| Pull requests of a superproject's ticket hold no closing words, also when there is only one | The first merge would close the issue, and the factory would then close the other pull requests. A later fix run can add a second one |
| The factory closes the GitHub issue once every pull request was merged | It replaces what `Closes #12` does for other tickets. Jira issues are not moved, as today |
| A merge of one while others are open cancels no run. A close without a merge does | A merge accepts work. A close rejects it, and the run may still be adding to it |
| At the end at least one pull request was merged: the ticket ends. None was: it starts over | Starting over cannot undo a merge. When some were closed, the issue stays open and is told which |
| Two repos that name different versions of a tool give no sandbox, unless the superproject names one | A sandbox has one version of each tool. Guessing would test with the wrong one. A version in the superproject decides |
| The specification of a story is in the superproject | One change folder and one approval for the ticket |
| A repo's own workflows come from the superproject only. A submodule's `.archon/` counts for nothing | Archon reads the folder it starts in. An escape test shows it |
| A pull request handed to the factory in a superproject is worked on as today, with empty submodule folders | It is one branch of one repo. Which submodule commits belong to it is another question |

Not built:

| What | Why |
|---|---|
| Another base branch than the default, per repo | Decided in `configuration.md`, section 4, but no repo has it yet. It is not about superprojects |
| Submodules of submodules | Their folders stay empty |
| A repo that is in two folders of the superproject | Git allows a branch in one worktree only. Such a superproject is refused |
| Bumping the pointers | Left to the user |
| `WOZKA.md` of a submodule | Piece 23 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 22 | All of the above, after the experiment | All of the below | A real model |
| Requirements, section 7, superprojects | The folder, the sandbox, the pull requests | `test/superproject-worktree.test.ts`, `test/superproject-host-steps.test.ts`, `e2e/superproject.test.ts`, `sandbox/superproject.test.ts` | |
| Section 10, host commands never trust the worktree (red team finding 2) | `.gitmodules` from the base branch; a guard on each `.git` file | Escapes, each with its control: a submodule of a repo not listed, a path that leaves the folder, a changed `.gitmodules`, an `include` in it, a changed nested `.git` file, a link in the place of a submodule's parent folder | |
| Section 10, `.archon/` content | A submodule's is not used | Escape in `e2e/superproject.test.ts`, with the same content in the superproject as its control | |
| Section 10, no more than they need | Read-only submodules, visibility | Escapes in `test/superproject-host-steps.test.ts` and `test/superproject-start.test.ts` | A repo that is made public during a run |
| Section 8, only its own tracker | Labels in a submodule's repo | Escape in `test/superproject-poller.test.ts` | |

## Capabilities

### New Capabilities

- `superproject-worktrees`: which submodules a ticket works with, the worktrees in one folder, how they are guarded, updated and removed, and the one sandbox with the tools of all.
- `superproject-pull-requests`: committing, pushing and opening one pull request per changed repo, the review of several, and how the ticket ends with them.

### Modified Capabilities

- `machine-configuration`: the key `submodules`.
- `github-events`: no trigger in a submodule's repo.
- `ticket-worktree`: one worktree per repo of the ticket.
- `ticket-sandbox`: several worktrees and `.git` files.
- `host-steps`: what is refused in a submodule's folder, the ticket's link, and replies on several pull requests.
- `ticket-work`: the move to `review` with the last of several pull requests.
- `ticket-dispatch`: merges and closes when a ticket has several pull requests.
- `review-loop`: the step of the fix workflow that opens a missing pull request, and where a failure is told.
- `ticket-close`: the end with several pull requests.
- `vouched-thread`: the repo of each review.
- `state-store`: several worktrees of a ticket, and how a pull request ended.
- `engine-runs`: the checks of every repo before a run.

## Impact

- **Code.** New: `src/worktree/parts.ts` (the repos of a ticket) and `src/worktree/gitmodules.ts`. Changed: `src/config/`, `src/state/`, `src/worktree/`, `src/sandbox/`, `src/host-steps/`, `src/outgoing/text.ts`, `src/github/api.ts`, `src/poller/`, `src/dispatch/`, `src/review/`, `src/close/`, `src/triage/`, `src/work/`, `src/engine/`, `src/spec/`, `src/cli/`.
- **State store.** One step: `worktree` gets one row per repo of a ticket, and `thread` says how a pull request ended. An older release refuses the store afterwards, as with every step.
- **Machine configuration.** One new key, a security setting. Files of today stay valid and mean the same.
- **GitHub.** One new call: closing an issue. Two more reads per submodule at each pass of `wozka watch`. A token per submodule that the factory changes.
- **Workflows.** `review-fix` gets one more step, which does nothing for other tickets.
- **Tickets of today.** One that has its worktree already goes on as it is.
- **Docs.** New: `docs/superprojects.md`. Changed: `docs/configuration.md`, `docs/worktrees.md`, `docs/sandboxes.md`, `docs/github.md`, `docs/review.md`, `docs/state.md`, `docs/triage.md`, `docs/workflows.md`, `docs/testing.md`, the README, and the factory's design docs.
