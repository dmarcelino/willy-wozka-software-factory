# Proposal

## Why

Section 2 of `requirements.md` lets a developer write the spec themselves, for example with `/openspec-explore`, and hand it over. The handoff is a branch that holds an OpenSpec change. The factory skips the triage questions and the propose step, does a light check that the spec is complete enough, and runs the rest of the workflow. There is no approval step, since the developer wrote the spec. There are two routes, one from GitHub and one from the terminal. Today neither exists. A triggered pull request whose changes are all under `openspec/changes/` is left alone: its events stay new, and `wozka watch` says once that a developer's spec is not worked on yet.

This is piece 19 of `docs/factory/build-plan.md`: "A developer's own spec, by both routes". It also takes what earlier pieces left to it:

- piece 14: nothing skips triage yet, and a spec pull request is left alone like any pull request
- piece 17: commits a person pushes to the factory's spec branch, which the factory refuses to overwrite; and `story-build` can start without a spec run
- piece 18: a developer's spec, whose events are left new
- section 6: "A workflow can start at a later step, for example Story from 'apply' for a developer's own spec"
- section 7: a worktree that starts from a developer's own spec branch

## What Changes

- **A triggered spec pull request is a developer's spec.** A triggered pull request is a developer's spec when every file it changes is under `openspec/changes/`, or under `openspec/` when the base branch has no `openspec/` folder yet. It is not a pull request ticket of piece 18, and it is not triaged. The factory checks the spec. If the check passes, it starts `story-build` for the trigger, with no spec run and no approval.
- **The light check.** The factory makes the check on the host, from its own git, without a model:
  - The branch adds exactly one change folder under `openspec/changes/`, outside `archive/`, with a plain name.
  - The branch changes no other change.
  - The change holds `proposal.md` and `tasks.md`, and `tasks.md` has at least one open task (`- [ ]`).
  - Nothing in the change is a link or a submodule.
  - The change is at most 1 MB in all.

  If the check fails, the spec pull request gets one comment that lists what is missing, and nothing starts. A comment from someone who can start work checks the spec again, at the pull request's head as it is then.
- **The spec that is built is the commit that was vouched for.** The poller records the head commit of the pull request with the trigger, as it does for approvals. A check after a comment takes the head commit read at that check. The spec pull request gets one comment when the build starts. It names the change and the commit, and says three things:
  - later pushes to the spec branch are not taken
  - changes go through the code pull request
  - the spec pull request will be closed once the code pull request exists
- **The code goes on a branch of the factory's own.** The worktree starts a new branch, `wozka/<number>-<title>`, from the spec's commit. The factory pushes only that branch, and never pushes to the developer's spec branch. This also works when the spec pull request comes from a fork, since the code branch is in the repo. The code pull request holds the developer's spec commits, the code and the archived change. Its footer links the spec pull request (`Spec: #n`) without closing words. `close-spec` then closes the spec pull request without a merge, with a comment that links the code pull request, and leaves its branch. From there the review loop of piece 16 applies to the code pull request, as for any pull request the factory opened.
- **The terminal route has three commands.**
  - `wozka spec start <repo> <name>` records a ticket of its own, keyed `spec-<name>`. It creates the worktree on `wozka/spec-<name>` at the latest base branch, with its sandbox, and prints the folder. The developer writes the change there, on the host or in `wozka shell spec-<name>`.
  - `wozka spec hand-off <name>` does three things:
    1. It checks the worktree's `.git` file, as after an agent step.
    2. It commits the files under `openspec/` with a fixed message. It refuses, and commits nothing, when anything outside `openspec/` changed or a file is a link.
    3. It makes the light check on that commit and records a `handed-over` event, from which `wozka watch` starts `story-build`.

    After a failed build, the same command starts the build again.
  - `wozka spec drop <name>` ends such a ticket before its code pull request exists, and removes its worktree and sandbox. It refuses while a run is active, or once the code pull request is open.

  No spec pull request is opened on this route. The code pull request is the record, and the ticket's first thread.
- **How a developer's spec ends.**
  - Before the code pull request exists, a merge or a close of the spec pull request ends the ticket and cancels an active run.
  - After that, the spec pull request's events start nothing.
  - A merge of the code pull request ends the ticket, as for every ticket. So does a close without a merge, since there is no issue to start over on.
  - The factory deletes its own code branch and never the developer's spec branch.
- **Status and failures.**
  - The status moves on the spec pull request's Projects, at `started` and at `review`, as for a pull request that is a ticket. A ticket from the terminal has no Project item, and the step says so without failing.
  - A failed `story-build` of a GitHub spec gets one comment on the spec pull request. One from the terminal is said in `wozka watch`.
- **A person's commits on the factory's spec branch are taken.** In `spec-approval`, a spec-fix run or an approval looks at the spec branch first. When the branch on GitHub moved ahead of the commit the factory last pushed, and every added commit changes only files inside the change's folder, the factory takes those commits into the worktree and records the new head. Then:
  - an approval of that head from someone who can start work starts the build
  - `spec-fix` revises on top of those commits

  The factory takes nothing in two cases: a branch that was rewritten, or commits that change anything else. Then the spec pull request gets one comment that says why, and no approval of that head counts. The close stage deletes the factory's spec branch only while its head is a commit that the factory pushed or took. Otherwise it leaves the branch and says so.

Decided before this proposal, in `requirements.md` and the build plan:

| What | Where |
|---|---|
| The handoff is a branch with an OpenSpec change; triage questions and the propose step are skipped; a light check; no approval step | Requirements, section 2 |
| From GitHub: a draft pull request with only the spec, triggered; a separate pull request for the code; the spec pull request closed without merging | Requirements, section 2 |
| From the terminal: one command creates the worktree in the factory's own space, a second hands it over | Requirements, section 2 |
| No ticket is needed; the pull request is the record | Requirements, section 2 |
| A workflow can start at a later step | Requirements, section 6; `story-build` is its own workflow since piece 17 |
| The worktree starts from a developer's own spec branch | Requirements, section 7 |
| Worktree and sandbox are created together when spec writing starts | Requirements, section 7 |
| An authorized person's trigger or comment vouches for the thread as it stands | Requirements, section 10; red team finding 3 |
| Host commands never trust the worktree | Requirements, section 10; red team finding 2 |
| One comment per failed run, the reason in `wozka watch`, no automatic retry | Requirements, section 13, item 2, for every workflow so far |

The proposal was asked for with `-y`, so no questions were put to the maintainer. These are decisions of the proposal, and the apply run takes them as written:

| Decision | Why |
|---|---|
| The terminal route's commands (`spec start`, `spec hand-off`, `spec drop`) are built here; the MCP server's versions stay in piece 21 | The build plan gives piece 19 both routes, and section 2 defines the terminal route by its two commands. Piece 21 lists "start and hand off a spec" for the MCP server and the remaining commands. `drop` is needed so that a spec that is never handed over can be removed |
| A developer's spec is recognised by its files alone, not by being a draft | A spec pull request that is not a draft would otherwise have no way on. Piece 18's rule was by files too |
| `openspec/` files outside `openspec/changes/` count only when the base branch has no `openspec/` | A repo without OpenSpec needs its setup in the same branch. On a repo with OpenSpec, a change to `openspec/config.yaml` or `openspec/specs/` changes the agents' instructions and the accepted specs; such a pull request stays a pull request ticket of piece 18 |
| The light check is structural, on the host, with no model and without the OpenSpec CLI | It is "light", gives an answer at once, and decides from the factory's own git. The CLI is pinned only inside sandboxes, and running it on the host would read the branch's `openspec/config.yaml` and schemas. The apply agent still has the CLI |
| The spec is the commit recorded with the trigger, or read at a check after a comment; later pushes are not taken | A trigger vouches for the thread as it stands (section 10). This has the same known gap as an issue's text: the commit is GitHub's head when the poller read it. The comment that names the commit makes it visible |
| No spec pull request on the terminal route | The developer wrote the spec and there is no approval. A spec pull request would hold nothing to decide. The code pull request holds the spec commits |
| A terminal ticket is keyed `spec-<name>` in its repo, with the branch `wozka/spec-<name>` | It needs a key that no issue or pull request number can take. The name is the developer's choice and the same plain-name rule as a change applies |
| The worktree and the sandbox are made at `spec start` | Section 7: both are created together when spec writing starts. `wozka shell` then gives the developer a safe place to run tools |
| A failed check on GitHub keeps the ticket in `triage`, and a comment checks again | As piece 18 does when CI cannot be read: no new stage, and the developer works only on GitHub |
| The ticket's agent input: `ticket.json` from the spec pull request's vouched record on GitHub; none from the terminal, and the commands say that then the spec is the whole request | The agents read only vouched text. A terminal handoff has no thread |
| A developer's spec ticket is not a pull request ticket: no swap of instruction files, and the update merges the base branch as for a story | The branch changes only `openspec/`, so its instruction files are the base branch's. The code is the factory's work, as in any story |
| A close without a merge of the code pull request ends the ticket | There is no issue to start over on, as for piece 18's pull request tickets |
| Status on the spec pull request's Projects, at both moments | It is the item the developer put on the board, and the ticket's own thread |
| Failures: one comment on the spec pull request before the code pull request exists, as for every workflow (section 13, item 2); on the terminal route, `wozka watch` and the next `hand-off` | It follows the rule decided for every workflow so far. A terminal ticket has no thread on GitHub before its code pull request |
| A person's commits on the factory's spec branch are taken only as a fast-forward that touches only the change's folder | The spec pull request must hold only the spec. Someone who can push to the repo has write access, and only an approval from someone who can start work, of exactly that commit, starts the build |
| The change is capped at 1 MB | The agents read it whole. This is the same kind of cap as the other inputs |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Linking an existing issue to a developer's spec, so that the code pull request closes it | Requirements, section 2: "An existing ticket can always be linked". Neither route reads an issue. Said in `docs/stories.md` |
| A project that requires tickets, where the factory creates one | Piece 20 |
| Starting and handing off a spec through the MCP server | Piece 21 |
| A spec branch rewritten by a person (a force push) | The factory takes nothing and says so; how to go on is left to the developer (close the spec pull request, start over) |
| Every pull request listing who asked for what | Section 10, "Can review". Not built by pieces 15 to 18 either |

Out of scope:

| What | Piece |
|---|---|
| Jira, and a Jira ticket for a developer's spec | 20 |
| The MCP server | 21 |
| The approving review as an approval | 24 |
| A review by a second agent (Codex) in `story-build` | 26 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 19 | Both routes, the light check, `story-build` without a spec run | All of the below | A real model |
| Requirements, section 2, a spec the developer wrote | The spec pull request route and the terminal route | `test/developer-spec.test.ts`, `e2e/developer-spec.test.ts` | Linking an issue |
| Section 6, a workflow started at a later step | `story-build` started for a developer's spec | `test/dispatch.test.ts` | |
| Section 7, worktree from a developer's spec branch; worktree and sandbox together | A new branch from the spec's commit; both made at `spec start` | `test/worktree.test.ts`, `test/spec-cli.test.ts` | |
| Section 9, only the ticket's branch is pushed | The factory's code branch only; never the spec branch, never a fork | Escape in `test/commit-push.test.ts`: a fork's spec pull request whose head branch is named like a branch of the repo; control | |
| Section 10, who is authorized (red team findings 3 to 5) | Only a trigger or a comment of someone who can start work checks or starts a spec | Escapes in `test/developer-spec.test.ts`: a comment of someone who cannot start work after a failed check; control | |
| Section 10, a trigger vouches for the thread as it stands (red team finding 3) | The commit recorded with the trigger is built; later pushes are not | Escape in `test/developer-spec.test.ts`: a commit pushed after the trigger; control | The poller's read after the trigger (known gap) |
| Section 10, host commands never trust the worktree (red team finding 2) | The check from the factory's git; `hand-off` takes only `openspec/` files, no links, the `.git` file checked | Escapes in `test/developer-spec.test.ts` and `test/spec-cli.test.ts`: a link in the change, a submodule, a file outside `openspec/`, a changed `.git` file, a change named with a path; each with its control | |
| Section 10, outgoing text | The check, start and failure comments | `test/host-steps.test.ts` | |
| Section 10, who may change the spec after approval (piece 17's leftover) | A person's commits taken only as a fast-forward inside the change; an approval only of the taken head | Escapes in `test/spec-approval.test.ts`: a commit outside the change folder, a rewritten branch; each with its control | |
| Red team finding 2, branches | The developer's spec branch never deleted; the factory's spec branch kept when it holds commits the factory did not take | Escapes in `test/ticket-close.test.ts`; control | |
| Section 13, item 2 | One comment per failed run of a developer's spec | `test/ticket-work.test.ts` | |

## Capabilities

### New Capabilities

- `developer-spec`: a spec the developer wrote, handed over by either route. It covers what counts as one, the light check, which commit is built, the comments, the terminal commands, and how such a ticket ends.

### Modified Capabilities

- `pull-request-tickets`: a pull request whose changes are a spec is no longer left alone; it is a developer's spec.
- `ticket-dispatch`: the rows for a developer's spec, and the `handed-over` event.
- `ticket-worktree`: a new branch of the factory's own, started from the commit of a developer's spec.
- `default-workflows`: `story-build` builds a developer's spec, and what its agent steps are told when there is no ticket.
- `host-steps`: the code pull request of a developer's spec; `close-spec` for it; the push of a fork's spec to the factory's own branch.
- `spec-approval`: a person's commits on the factory's spec branch, taken or refused; an approval of the taken head.
- `ticket-close`: how a developer's spec ends; the factory's spec branch kept when it holds commits the factory did not take.
- `ticket-status`: a developer's spec moves its spec pull request; a terminal spec has nothing to move.
- `ticket-work`: failures of a developer's spec; `spec.json` and `ticket.json` for it.

## Impact

- **Code.** New: `src/spec/developer.ts` (recognising a spec, the light check, the record) and `src/cli/spec.ts` (the three commands). Changed:
  - `src/pull/decide.ts` and `src/dispatch/dispatch.ts`: a spec pull request becomes a developer's spec ticket; the `handed-over` event; the ends.
  - `src/pull/tickets.ts`: `isPullTicket` is false for a developer's spec.
  - `src/worktree/worktrees.ts`: a new own branch from a given commit.
  - `src/spec/records.ts`, `src/spec/input.ts`: the record of a developer's spec; `spec.json` without a spec pull request.
  - `src/spec/approval.ts`, `src/worktree/push.ts`: taking a person's commits.
  - `src/host-steps/host-steps.ts`, `src/outgoing/text.ts`: the code pull request's footer, `close-spec`, the status.
  - `src/close/close.ts`: the ends, and keeping a spec branch with commits of others.
  - `src/work/input.ts`, `src/work/notices.ts`: no `ticket.json` from the terminal; the check, start and failure comments.
  - `src/poller/read.ts`: the head commit with a trigger on a pull request.
  - `src/engine/built-in.ts`: the texts of `story-apply` and `story-review` for a spec without a ticket.
  - `src/cli.ts`: the command `spec`.
- **State store.** One store step:
  - the spec record gets who wrote the spec (the factory or the developer) and the ref its commit was fetched from
  - the spec record's thread may be empty for a terminal ticket
  - the event kind `handed-over` is new
- **Machine configuration.** None.
- **GitHub.** No new kind of call. Reading a pull request's head with its trigger, opening a pull request, closing one and deleting a branch exist.
- **Archon.** None beyond the runs the engine starts. No workflow changes its steps.
- **Sandboxes.** None. `spec start` makes a ticket's sandbox as the engine does.
- **Docs.** Changed:
  - `docs/stories.md`: a developer's spec by both routes, the check, a person's commits on the spec branch.
  - `docs/pull-requests.md`: spec pull requests are no longer left alone.
  - `docs/poller.md`: the rows.
  - `docs/workflows.md`: `story-build` for a developer's spec.
  - `docs/worktrees.md`: the branch from a spec's commit.
  - `docs/review.md`: the ends.

  The build plan's piece 19 and section 2 of `requirements.md` get what was built.
