# Proposal

## Why

`story` is the default of triage, but the factory comes without it. A ticket that falls to the default fails its triage. Section 5 of `requirements.md` asks a human to approve a story's spec before the build. The approval happens on a draft pull request that holds only the spec, kept apart from the code pull request. Section 6 says stories always use OpenSpec, and that the Story workflow sets OpenSpec up in a repo that lacks it.

This is piece 17 of `docs/factory/build-plan.md`: "Story with OpenSpec and the spec PR, including setting OpenSpec up in a repo that lacks it". It also takes what pieces 15 and 16 left to it:

- the spec branch recorded with the ticket's branches, so that the end deletes it
- the close of a spec pull request
- approvals in `spec-approval`
- failure reporting for `story`

## What Changes

- **A story takes two runs, with the approval between them.** The factory's poller is the only source of events, and no run waits for days. So `story` ends when its spec pull request is open, and a second workflow, `story-build`, starts when the spec is approved. `story` is tagged `ticket` with a description, so that triage can choose it. `story-build` is not tagged, and only the dispatcher starts it.
- **`story` writes the spec.** It sets OpenSpec up when the repo has no `openspec/` folder, as a commit of its own with a fixed message. An agent then proposes one OpenSpec change from the vouched ticket. The factory commits it, pushes it to the ticket's spec branch, and opens a draft pull request from that branch. The draft links the ticket without closing words, and says how to approve. The ticket moves from `spec` to `spec-approval`. The status of the ticket on its Projects does not move yet.
- **The spec branch.** The worktree stays on the ticket's branch, `wozka/<key>-<title>`. The spec commits are made there and pushed to a second branch that the factory computes, `wozka/<key>-<title>-spec`. The spec pull request therefore holds only the spec commits, and the code pull request later holds the spec, the code and the archived change. The factory records the spec branch as one it created, so the end of the ticket, or a start over, deletes it.
- **The approval starts the build.** An approval event on the spec pull request starts the workflow that the spec step named, `story-build` for the factory's own. This is the approval label or the comment `approved` from someone who can start work, which the poller has recorded since piece 10. It starts the build only when the approval names the commit the factory last pushed to the spec branch, and the worktree still has that commit. An approval for an earlier commit starts nothing, and the spec pull request gets one comment saying that the current version needs approving.
- **Comments on the spec are answered.** In `spec-approval`, a submitted review that counts, or a comment on the spec pull request or the issue from someone who can start work, starts a run of `spec-fix`. Its agent revises the change and answers each comment. The factory commits, pushes to the spec branch and posts the replies on the spec pull request, through the step `reply` of piece 16. When approvals and comments wait together, the newest decides.
- **`story-build` builds the approved spec.** It moves the status at `started`, which moves the ticket from `spec-approval` to `build`. Then:
  - An agent applies the change's tasks, and the factory commits.
  - The step `update` merges the latest base branch.
  - A review agent resolves a conflict, reviews the whole change against the spec and the ticket, fixes what it finds, runs the tests, archives the OpenSpec change, and writes the pull request.
  - The factory commits, pushes, and opens the code pull request ready for review. It holds `Closes #n` and a link to the spec pull request.
  - The factory closes the spec pull request without a merge, with a comment that links the code pull request.
  - It moves the status at `review`.

  From there the review loop of piece 16 applies unchanged.
- **The OpenSpec CLI comes into every work sandbox.** A pinned version is installed when the sandbox is made, as the toolchain is, and the sites for installing are closed again before an agent runs. The factory's commands use the CLI, not the OpenSpec skills of Claude Code, so a repo with no setup and a repo with its own skills get the same steps.
- **The close of a spec pull request.**
  - A spec pull request closed without a merge while the ticket is in `spec-approval` starts the ticket over, as a closed code pull request does. The issue gets one comment, the spec branch is deleted on GitHub, the worktree and sandbox are removed, and the ticket moves to `questions`.
  - A merge of a spec pull request neither ends the ticket nor approves the spec. It is said in `wozka watch`.
  - The issue closed in `spec-approval` ends the ticket and closes the open spec pull request with one comment.
  - At the end of a ticket, a spec pull request that is still open is closed too.
- **Failures are told as for the other workflows.** A failed run of `story` or `story-build` gets one comment on the issue, and a failed `spec-fix` gets one on the spec pull request. The reason is in `wozka watch`, and nothing is tried again by itself. A comment from someone who can start work after a failed run now starts again the workflow of that run, not always the one triage routed to: after a failed `story-build`, the build starts again.

Decided before this proposal, in `requirements.md`, `configuration.md` and the build plan:

| What | Where |
|---|---|
| A human approves a story's spec before the build, on a draft pull request that holds only the spec, apart from the code pull request; once approved it is closed, not merged, and linked to the code pull request | Requirements, section 5 |
| The approval: the label `approved` or a comment that is exactly `approved` from someone who can start work, each for the pull request's head commit; the approving review is piece 24 | Requirements, section 5; built in `github-poller` |
| Stories always use OpenSpec; where a repo has no OpenSpec setup, the Story workflow adds it as its own labelled commit in the first story's pull request | Requirements, section 6; configuration, section 6 |
| The status moves to "In Progress" when the factory starts executing the spec, and `story` calls `status --to started` only once its spec is approved | Requirements, section 3; build plan, piece 15 |
| A pull request closed without a merge starts the ticket over; the branch the factory created is deleted on GitHub | Requirements, section 3; change `review-loop-and-close` |
| Worktree and sandbox are created together when spec writing starts | Requirements, section 7 |

Chosen in this proposal, and answered by the maintainer on 20 December 2026 with task 1.1:

| Question | Choice | Why | Maintainer |
|---|---|---|---|
| How the approval wait is done | Two workflows, `story` and `story-build`. The step that opens the spec pull request names the workflow that the approval starts (`--then story-build`) | No run waits for days, and Archon's waits are not used (build decision 6). Naming it in the step lets a developer's own spec workflow name its own build. Piece 19 can start `story-build` straight away for a developer's spec | Confirmed |
| Where the spec commits live | On the ticket's branch in its one worktree, pushed to a second branch, `wozka/<key>-<title>-spec`. The code branch is pushed only by `story-build` | One worktree per ticket stays true. The spec pull request shows only the spec. The code pull request shows the spec, the code and the archive, as the reviewer of the code expects | Confirmed |
| What the spec pull request says | The agent's text: a summary for readers who are not technical, what will change, and the questions the spec leaves open. The factory adds its mark, "For #12" (no closing words, so a merge of it closes no issue), and how to approve or ask for changes | A person decides on it, and only on the spec | Confirmed |
| What a valid approval is | An approval event on the spec pull request, for the commit the factory last pushed to the spec branch, while the worktree's branch is still at that commit | An approval of a text that changed later must not start a build. A commit someone else pushed to the spec branch is not approved by the factory's record | Confirmed |
| An approval for an earlier commit | Done, starts nothing. The spec pull request gets one comment that the current version needs approving, and `wozka watch` says so | A person works only on GitHub (section 1) | Confirmed |
| Approvals and comments waiting together in `spec-approval` | The newest decides. An approval that is newest starts the build, and the comments before it are done with it. A comment that is newest starts `spec-fix`, and the approvals before it are done | The approver saw the comments before approving. A comment after the approval asks for more, and changing the spec needs a new approval anyway | Confirmed |
| Comments and reviews in `spec-approval` | Start `spec-fix` (agent revises the change and writes replies; commit; push to the spec branch; `reply` on the spec pull request), several waiting ones one run, as in the review loop | The same loop as piece 16, on the spec | Confirmed |
| Comments written while the spec run works | Stay new, and start the first `spec-fix` once the ticket is in `spec-approval` | As in piece 16 for comments before the code pull request | Confirmed |
| Setting OpenSpec up | An agent step of its own, run only when the worktree has no `openspec/` folder, then a commit with the fixed message "Set up OpenSpec for the factory's stories" | A commit of its own (section 6). The agent writes the files in the sandbox, and the host commits them. A fixed message from the workflow, not the agent, labels the commit. Archon's `when` skips the step, as task 1.3 showed. The setup runs `openspec init --tools none`, which writes only files under `openspec/` | Confirmed |
| How the OpenSpec CLI reaches the agent | A version pinned in `pins.json`, installed with `npm install --global` in every work sandbox, with Node when the repo's stack brings none, and run with the repo's own Node where it has one. Its telemetry is switched off | Section 7: tools are installed when the sandbox is made, and the sites are closed before an agent runs. Every repo gets the same CLI. Alternative: only in sandboxes of tickets routed to `story`. It is not taken because the sandbox is made before the workflow's needs are known, and a story can follow a bugfix after a start over | Changed: was "installed with mise from npm". mise checks npm provenance against a site that is closed (task 1.2). The maintainer accepts that a repo on a Node older than the CLI asks for runs it anyway |
| The steps of `story-build` | `started`, the agent step `apply`, commit, `update`, the agent step `review` (command `story-review`: conflict, review against spec and ticket, tests, archive, pull request text), commit, push, `pull-request`, `close-spec`, `review` status | Section 6's chain, with the steps that need no model kept on the host, and the fewest agent steps: an agent step loses its conversation when the sandbox stops. The second agent's review (Codex) is piece 26 | Confirmed |
| What the code pull request holds as evidence (section 13, item 8, for `story`) | The list of piece 15 (summary, table of changed files, tests and results, check against the ticket), plus a check against the spec's requirements and a Mermaid diagram where the change alters how components interact. The factory adds the link to the spec pull request | Section 9 and the ideas taken from CodeRabbit | Confirmed |
| When the spec pull request is closed | Right after the code pull request is opened, by a host step `close-spec`, with one comment that links the code pull request. A spec pull request still open at the end of the ticket is closed then | Section 5: closed once approved, and linked to the code pull request, which then exists | Confirmed |
| When the spec branch is deleted | With the ticket's other branches, at the end or at a start over | One place deletes branches (piece 16) | Confirmed |
| A spec pull request closed without a merge in `spec-approval` | Starts the ticket over, as a closed code pull request does: a comment on the issue, the spec branch deleted, the worktree and sandbox removed, the ticket in `questions` | A rejected spec means this spec is not the solution, as the maintainer said of a closed code pull request | Confirmed |
| A spec pull request closed or marked ready in `build` or `review` | Done, starts nothing | The factory closes it itself in `story-build`. Only the code pull request decides there | Confirmed |
| A merge of a spec pull request | Done in any stage, said in `wozka watch`. It neither ends the ticket nor approves | Only the code pull request's merge ends a ticket. The approval rule stays one rule | Confirmed |
| Failure reporting for `story` (section 13, item 2) | As for `bugfix` and the review loop: one comment per failed run (on the issue for `story` and `story-build`, on the spec pull request for `spec-fix`), the reason in `wozka watch`, no automatic retry | One rule for every workflow | Confirmed |
| What a comment after a failed run starts | The workflow of the latest failed run, in `spec`, `spec-approval` or `build`. Today it is always the routed workflow | After a failed `story-build` the build must start again, not a new spec | Confirmed |
| A story without spec approval (section 5, "a workflow can be configured without the step") | No setting in this piece. A developer's own `story.yaml` that builds without opening a spec pull request replaces the factory's | Replacing a workflow is the configuration that exists. A setting can come with piece 21 | Confirmed |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Triage choosing a workflow without approval for a ticket that needs one | Red team finding 10. Unchanged: a project rule or a forcing label fixes the choice |
| A person pushing commits of their own to the spec branch | The factory's next push to it is refused, as for the ticket's branch ("Work of others is not overwritten"), and an approval of such a commit starts nothing. A developer's own spec is piece 19 |
| The approving review as an approval | Piece 24 |
| How `WOZKA.md` sections reach the prompts | Configuration, section 10, item 3; piece 23 |
| Every pull request listing who asked for what | Section 10, "Can review". Not built by pieces 15 and 16 either |

Out of scope:

| What | Piece |
|---|---|
| Review by a second agent (Codex) | 26 |
| Pull requests as tickets | 18 |
| A developer's own spec, by both routes | 19 |
| Jira | 20 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 17 | `story`, `spec-fix` and `story-build`, the spec pull request, setting OpenSpec up | All of the below | A real model |
| Requirements, section 3, steps 3 to 6 | A story's work, its spec and code pull requests, and its end | `e2e/story.test.ts` with the real Archon and a script in the place of the model | |
| Section 3, ticket status | `started` after the approval, `review` with the code pull request | `test/ticket-work.test.ts` | |
| Section 5, spec approval | Draft spec pull request, approval for the pushed commit, closed and linked once the code pull request exists | `test/spec-approval.test.ts` | The approving review (24) |
| Section 6, Story and OpenSpec | `story` tagged `ticket`, OpenSpec set up as its own commit, the CLI in the sandbox | `test/default-workflows.test.ts`, `test/workflow-source.test.ts`, `sandbox/` | Codex (26) |
| Section 7, worktree, sandbox and toolchain | One worktree, the OpenSpec CLI installed and its sites closed | `test/toolchain.test.ts`, `sandbox/` | |
| Section 9, what a pull request holds | The code pull request's text with the spec check and the link to the spec | `test/default-workflows.test.ts` | |
| Section 10, who is authorized (red team findings 3 to 5) | Only an approval from someone who can start work, for the pushed commit, starts the build | Escapes in `test/spec-approval.test.ts`: an approval label added by someone who cannot start work, an approving review of a colleague with write access, an approval for an earlier commit, a worktree that moved after the approval; each with its control | |
| Section 10, "vouches for the thread" | The spec and fix agents read only the vouched record | `test/ticket-work.test.ts`, `test/review-loop.test.ts` | |
| Section 10, "Host commands never trust the worktree" | The change's name and the files of the spec come from the factory's git, never from a file of the agent; `.wozka/in/spec.json` written without following a link | Escapes in `test/spec-approval.test.ts` and `test/ticket-work.test.ts`, each with its control | |
| Section 10, outgoing text | The spec pull request, its replies and its comments go through the outgoing rules and the secret scan | `test/host-steps.test.ts` | |
| Section 10, ways out of the sandbox | The sites for installing the OpenSpec CLI are closed before an agent runs | Escape in `sandbox/`, with its control | |
| Red team finding 2 (the worktree is the agent's) | Deleting the spec branch only when the factory created it | Escape in `test/ticket-close.test.ts`, with its control | |
| Section 13, items 2 and 8 | As chosen above, for `story` | As above | |

## Capabilities

### New Capabilities

- `spec-approval`: a story's spec pull request: its branch, opening it as a draft, the stage `spec-approval`, what a valid approval is, the `spec-fix` loop, closing it after the code pull request, and what its close or merge by a person does.

### Modified Capabilities

- `default-workflows`: the workflows `story`, `spec-fix` and `story-build`, their steps and commands, setting OpenSpec up, and what the code pull request holds for a story.
- `host-steps`: pushing to the spec branch; opening the spec pull request with the workflow it starts; the step `close-spec`; `commit --message`; `reply --spec`; the check whether OpenSpec is set up.
- `ticket-work`: the stage moves to `build` from `spec-approval` too; `.wozka/in/spec.json` for `story-build` and `spec-fix`; failures of `story` and `story-build` told on the issue; a comment starts again the workflow of the latest failed run.
- `ticket-dispatch`: which events start runs in `spec-approval`; the closes of a spec pull request.
- `ticket-close`: a merge of a spec pull request ends nothing; the end closes an open spec pull request and deletes the spec branch; a spec pull request closed in `spec-approval` starts the ticket over.
- `sandbox-toolchain`: the pinned OpenSpec CLI in every work sandbox.

## Impact

- **Code.** New: `src/spec/` (the spec pull request's records, valid approvals, `spec.json`, the notices). Changed:
  - `src/engine/built-in.ts`: three workflows and four commands.
  - `src/host-steps/host-steps.ts` and `src/cli/host-step.ts`: the spec push, the spec pull request, `close-spec`, `--message`, `reply --spec`, the OpenSpec check.
  - `src/dispatch/dispatch.ts`: the rows for `spec-approval`, retry by the latest failed run's workflow.
  - `src/close/close.ts`: spec pull requests and branches.
  - `src/work/input.ts` and `src/work/notices.ts`.
  - `src/sandbox/toolchain.ts` and `pins.json`: the OpenSpec CLI.
- **State store.** One new step: a table of a ticket's spec pull request (its thread, its branch, the last commit pushed to it, and the workflow its approval starts). A thread can be marked as a spec pull request.
- **Machine configuration.** None. `labels.approved` exists.
- **GitHub.** No new kind of call. A draft pull request from a second branch, closing a pull request and deleting a branch are all calls of pieces 9 and 16.
- **Archon.** None beyond the runs the engine starts. The three workflows pass the existing checks. Archon's `when` is tried with task 1.3.
- **Sandboxes.** A new recipe number, so existing sandboxes are made again: they get the OpenSpec CLI.
- **Dependencies.** The OpenSpec CLI as a pinned tool inside sandboxes, not a dependency of the factory's program.
- **Docs.** New `docs/stories.md` (the two runs, the spec pull request, approving, the spec branch). Changed:
  - `docs/workflows.md`: three workflows, `spec.json`, replacing them.
  - `docs/poller.md`: the rows for `spec-approval`.
  - `docs/review.md`: spec pull requests at the end and at a start over.
  - `docs/sandboxes.md`: the OpenSpec CLI, the new steps.
  - `docs/triage.md`: `story` can be chosen now.

  The decisions also go into the design docs, which are kept outside the public repo.
