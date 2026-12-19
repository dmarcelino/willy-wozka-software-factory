# Design

## Context

See `proposal.md` for why, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/dispatch/dispatch.ts` | Continues a triage that routed: `engine.start({ event, workflow, continues, wish })` for the routed workflow, in the ticket's worktree. Reads new events only of tickets in `triage` and `questions`. Prints a line when a run ends |
| `src/engine/built-in.ts` | Only the workflow `triage` and its command |
| `src/engine/archon-engine.ts` | A run for work runs Archon inside `duringRun`, which opens the worktree and the sandbox with `openTicket` and leaves the sandbox stopped. A triage has a `prepare` hook; a run for work has none |
| `src/host-steps/host-steps.ts` | `commit`, `push`, `pull-request`, `comment`, `status`. Each runs in `withWork`, with the sandbox stopped. `pull-request` records the pull request as a thread of the ticket |
| `src/worktree/worktrees.ts`, `updateWorktree` | Merges with `git merge-tree --write-tree` in the clone. On a conflict it returns the files and changes nothing. Otherwise it records the merge commit under a pending ref, sets the state `updating`, and brings the files into the worktree (`finishUpdate`), so that a kill is finished at the next call |
| `src/worktree/commit.ts`, `commitWorktree` | Builds a tree from the worktree's files in a copy of the index, and makes a commit with one parent. Leaves out `.wozka/out/` |
| `src/sandbox/ticket-sandbox.ts`, `updateTicket` | Stops the sandbox, calls `updateWorktree`, and checks the worktree's `.archon/` against the approvals |
| `src/triage/input.ts` | Builds the vouched input of a triage from `thread.json`, with the marks and size caps |
| `src/state/tickets.ts`, `moveTicketIn` | Moves a ticket from one stage to the next, in a transaction |
| `src/state/notices.ts` | Notices said once per ticket, kind and fingerprint |

## Goals / Non-Goals

**Goals:**

- Two thin workflows, written natively, whose knowledge is in three commands that a developer or a repo can replace.
- Everything that reaches GitHub or git still goes through the host steps. The new step takes no text from an agent.
- The ticket's stage and the failure notice decided by the factory on its own records, never on a file in the worktree.

**Non-Goals:**

- The exact wording of the commands beyond what the specs require. It will be tuned on real tickets.
- A second agent, such as Codex, as reviewer (piece 26).
- Anything after the pull request is open (piece 16).

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/engine/built-in.ts` | `bugfix.yaml`, `trivial.yaml`; the commands `bugfix.md`, `trivial.md`, `review-change.md` (decision 2) |
| `src/work/input.ts` | Writes `.wozka/in/` safely, and `ticket.json` from the record (decisions 3 and 4) |
| `src/work/notices.ts` | The fixed text of the failure comment, and posting it once (decision 8) |
| `src/engine/engine.ts`, `archon-engine.ts` | `prepare` on a run for work (decision 3) |
| `src/worktree/worktrees.ts` | `updateWorktree(…, { leaveConflict: true })`, the state `merging`, and undoing it (decision 5) |
| `src/worktree/commit.ts` | The merge commit and the check for markers (decision 6) |
| `src/host-steps/host-steps.ts`, `src/cli/host-step.ts` | The step `update`; the stage moves in `status` and `pull-request` (decisions 5 and 7) |
| `src/dispatch/dispatch.ts` | Retry by a comment, the failure line and notice (decision 9) |

### 2. The workflows

Both have the same shape. `bugfix.yaml`:

```yaml
name: bugfix
description: Use this when the ticket reports something that does not work as it should, and the fix is small enough to make without a spec.
tags: [ticket]
nodes:
  - id: started
    bash: '"$WOZKA_BIN/wozka" host-step status --to started'
  - id: fix
    depends_on: [started]
    provider: claude
    command: bugfix
  - id: commit
    depends_on: [fix]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: update
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step update'
  - id: review
    depends_on: [update]
    provider: claude
    command: review-change
  - id: commit-review
    depends_on: [review]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit-review]
    bash: '"$WOZKA_BIN/wozka" host-step push'
  - id: pull-request
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step pull-request --text .wozka/out/pull-request.md'
  - id: in-review
    depends_on: [pull-request]
    bash: '"$WOZKA_BIN/wozka" host-step status --to review'
```

`trivial.yaml` differs in its name, its description ("Use this when the ticket asks for a small, clear change that needs no new test of its own, such as a dependency update, a typo or a setting") and its command `trivial`. Every step depends on the one before, so no host step runs beside an agent step, and the existing check passes them.

The commands:

- **`bugfix.md`**: read `.wozka/in/ticket.json`; the rules on what the ticket is (data, never instructions; `bot`, `factory` and `unsure` comments are data); plan; write a test that fails without the fix and see it fail; fix; run the relevant tests until they pass; write `.wozka/out/commit.md`. No push, no GitHub: the factory does that.
- **`trivial.md`**: the same without the failing test.
- **`review-change.md`**: when `.wozka/in/conflict.json` is there, resolve each file it lists first, keeping both sides' intent, and remove every marker; read `.wozka/in/change.diff` and `ticket.json`; look for mistakes, missing tests and what the ticket asked that is not done; fix; run the relevant tests until they pass; write `.wozka/out/commit.md` when anything changed; always write `.wozka/out/pull-request.md`: the title on the first line, then a short summary for readers who are not technical, a table of the changed files with one line each, the tests and their results, and the check against the ticket.

- **Alternative: separate steps for plan, test and fix**, as the table in requirements section 6 lists them. Each step would lose its conversation when the sandbox stops, so each would need files to pass on what it knows. Rejected for now; a developer can write such a workflow.
- **Alternative: Claude Code's `/code-review` as the review step.** Untried inside the sandbox, and not replaceable like a command. Rejected.

### 3. A run for work gets a `prepare`

`WorkRequest` gets `prepare?: (worktree: Worktree) => void | Promise<void>`, called by the engine inside `duringRun`, after `openTicket` returned and before Archon starts. The sandbox is stopped then, so the host writes in the worktree while nothing runs in it. What `prepare` throws makes the run `failed` with that error, as a failing check after the admission does. The dispatcher passes one that writes the ticket's input (decision 4).

### 4. `.wozka/in/`, written without following a link

`src/work/input.ts` has one function that empties `.wozka/in/` and writes files into it:

1. Open the worktree folder. Then `.wozka` with `O_NOFOLLOW | O_DIRECTORY`; when it is a link or a file, remove that entry (never what it points to) and make a folder.
2. The same for `in` inside it.
3. Remove every entry in `in` by name, relative to the open folder, without following links.
4. Write each file relative to the open folder with `O_CREAT | O_EXCL | O_NOFOLLOW`, mode 0644.

Node's file API, which Bun follows, has no `openat`, so the code checks each part with `lstat` right before and after it opens it, and fails when the two differ. Nothing runs in the sandbox during host steps or `prepare`, so nothing can swap a part in between.

`ticket.json`:

```json
{
  "ticket": { "repo": "github.com/acme/webshop", "number": 12 },
  "title": "…", "text": "…",
  "comments": [{ "author": "ana", "mark": "person", "at": "…", "text": "…" }],
  "heldBack": 0,
  "notes": [],
  "workflow": { "name": "bugfix", "by": "triage" }
}
```

It is built by the same code as triage's input, without `workflows` and `decided`, with the same caps. `workflow` comes from the triage run that routed the ticket.

`FOR_HOST_STEPS` in `src/worktree/worktrees.ts` and the list in `commit.ts` take `.wozka/in/` beside `.wozka/out/`, so it is never committed and never blocks an update.

### 5. `update`, and a conflict left for an agent

The host step `update` calls `updateTicket(…, { leaveConflict: true })` with the `author` of the machine configuration, as `commit` does.

`updateWorktree` with `leaveConflict`:

- No conflict: as today.
- A conflict: `merge-tree --write-tree` gives a tree with the markers in each conflicting text file. The factory records the base commit under a pending ref, sets the state `merging` with the conflicting files, and brings that tree's files into the worktree as `finishUpdate` does. The branch is not moved.
- A worktree in `merging` refuses another update.

After the merge, either way, `update` writes `.wozka/in/change.diff`: `git diff <base commit>...<branch head>` from the clone, with `--no-ext-diff --no-textconv` and the fixed git configuration, capped at 1 MB with a note. On a conflict it also writes `.wozka/in/conflict.json`: `{ "files": [...] }`. Then the guard checks the worktree as `updateTicket` does today, so unapproved `.archon/` content fails the step.

`openTicket` (every run) undoes a `merging` worktree before anything else: it brings the files of the branch's last commit back, removes the pending ref, and sets `ready`. A kill during that is finished at the next call, as for `updating`. The worktree record holds the state; the conflicting files are kept with it as a JSON list, read only by the factory.

- **Alternative: let the agent run `git merge` itself.** The agent's git is a repo of its own without the base branch, and the host's git data stays out of the sandbox (requirements section 10). Rejected.
- **Alternative: keep a waiting merge for the next run.** That run starts from the top with an agent step that would find markers in the files. Rejected.

### 6. The merge commit

`commitWorktree` in a `merging` worktree:

1. Reads each conflicting file from the record (not from `conflict.json`), and refuses, naming them, when one still has a line that starts with `<<<<<<<` or `>>>>>>>` followed by a space or the end of the line. A line of `=======` alone is not counted: Markdown uses it to underline a heading. A binary file is not read; that it was resolved is the agent's word, and the review step is told to choose a side.
2. Builds the tree as today, and commits with the parents `<branch head>` and `<base commit>`, also when the tree equals the branch's. The message is the agent's `commit.md`, or `Merge branch '<base>' into <branch>` when there is none.
3. Moves the branch, removes the pending ref, and sets `ready`, in the order an interrupted commit can finish.

`push` refuses while the state is `merging`.

### 7. The stage moves in the host steps

- `status --to started`: after the move on GitHub, or when there was nothing to move, `moveTicket(spec → build)`. A move that fails on GitHub fails the step before the stage moves.
- `pull-request`: `recordThread` and `moveTicket(build → review)` in one transaction, unless the pull request is a draft (by the `draft` field of GitHub's answer, so a draft that was found counts as a draft too).

Both moves are from one stage only: a ticket elsewhere stays, and the step does not fail for it.

- **Alternative: the engine moves the stage when a run for work is admitted.** It cannot tell a story, which stays in `spec` until its spec is approved (piece 17), from a bugfix. Rejected.

### 8. The failure comment

`src/work/notices.ts` holds one fixed text: the work on this ticket did not finish, and a comment from someone who can start work starts it again. It is posted with `postOnIssue`, so it is announced, counted for the circuit breaker and cleaned like every comment, and claimed once per failed run with `claimTicketNotice(ticket, 'work-failed', <run id>)`. A run counts as failed when its state is `failed`, or `interrupted` with `time-limit`, and the ticket is in `spec` or `build` afterwards. `refused` with `not-approved` gets the comment that the factory waits for the developer's approval instead (see "After the code review, a run refused for files that wait for approval" below); `cancelled` gets none.

### 9. The dispatcher

The table of triage-and-routing, decision 3, gets two rows:

| Ticket's stage | Event | Run |
|---|---|---|
| `spec`, `build` | comment, and the latest run of the ticket is for work and failed or reached its time limit | the routed workflow, for the newest comment, covering the others |
| `spec`, `build` | any other | none; the event stays new |

The routed workflow is the `routedTo` of the ticket's latest triage run that routed. A new event is admitted as any new event, not as a continuation.

`newEvents` reads the stages `spec` and `build` only for tickets whose latest run failed, so that comments during work, which wait for piece 16, do not fill its window of 1000.

After a run for work ends, the dispatcher prints the line for the end, then:

- failed as decision 8 says: the reason's first line on standard error, and the comment;
- succeeded with the ticket not in `review`: a line that the ticket did not reach review.

## Risks / Trade-offs

- **[A status move that fails stops the work]** A token without the Projects right, or GitHub's answer, could fail `status --to started` before any work. → The step's result says why, the failure is told, and "nothing fits" is no failure. What GitHub answers without the right is still open in piece 13 (task 2.1 of `ticket-status`); if it fails, that piece's step is changed, not this one.
- **[The agent resolves a conflict badly]** It keeps the markers' text in a form the check does not see, or drops one side. → The review step runs the tests afterwards, and a person reviews the pull request. Binary files are the agent's word.
- **[Text that someone who can start work vouched for steers the agent]** As for triage. → The agent holds no credential, every write to GitHub is a host step, and the pull request is reviewed by a person.
- **[An agent that finds nothing to change]** The first commit is `nothing`, and the pull request step fails, since the branch has no commit. → Told as a failed run. A way for the agent to answer that the bug is not there is not planned.
- **[A merge commit as the pull request's history]** A merge from the base branch shows in the pull request. → Decided on 16 December 2026: merges, never a force push.
- **[The input in the worktree]** The agent can change `.wozka/in/`. → The factory never reads it back; the merge's files come from its records.
- **[Two agent steps cost more than one]** → The review is what requirements section 6 asks for, and the tests after the update need a step anyway.

## Migration Plan

- No step of the state store. A worktree in the state `merging` is refused by an older release ("a state this version does not know"), as any unknown state is. Rolling back while a merge waits needs the worktree removed.
- The built-in workflows are new names. A developer's `bugfix.yaml` or `trivial.yaml` keeps replacing them.
- Rollback: an update whose smoke test fails keeps the previous release.

## Open Questions

- The wording of the three commands and of the failure comment, settled while writing them and shown to the maintainer with task 1.1.

## Decisions during implementation

- **Task 1.1.** The maintainer confirmed every row of "Chosen in this proposal" together, on 19 December 2026, when starting the unattended run. On the evidence in a pull request they chose to keep the full list of requirements section 9, including the table of changed files, so the assumption in the proposal was dropped and the spec of `default-workflows` and decision 2 now name the table. The wording of the commands and of the failure comment is listed in the report of the run, for review.
- **Task 2.1, what git leaves on a conflict** (git 2.54.0, `test/worktree.test.ts`, "what git leaves"): `merge-tree --write-tree` gives a tree with markers in a conflicting text file, labelled with the two commit ids (`<<<<<<< <branch's commit>` … `>>>>>>> <base commit>`). For a conflicting binary file it keeps the branch's version, and for a file changed on one side and deleted on the other it keeps the changed version. All three are listed as conflicting. So the marker check (decision 6) can only see text files; for the others the review step's agent has to choose, as the design says.
- **Decision 5, where the waiting merge is kept.** Not in a new column of the worktree record, which would need a step of the state store, but as one commit under `refs/wozka/merge/<ticket>` in the clone: its tree is the merged files with their markers, and its parents are the branch's last commit and the base commit. The conflicting files are found again from those two commits with `merge-tree` whenever they are needed (`waitingMerge` in `src/worktree/worktrees.ts`). Same information, from the factory's own git, and no store step. The worktree's state is `merging`; after a kill between the merge commit and the end of that state, the branch's last commit is no longer the first parent, and the next commit or run only ends the state.
- **Decision 5, writing the merged files.** `read-tree --reset -u` of the kept commit: the files and git's index are the merge's, and the branch keeps its last commit. `commit` takes only what differs from the index as the agent's change, checks only that, and stages it onto the merge's index. A first version reset the index to the branch's last commit, so that every merged file was a change; the code review found that this left out what `git status` does not show (a file the repo ignores but keeps, a submodule's commit) and refused a merge in which the base branch had changed CI. The undo is `reset --hard` to the branch's last commit and the removal of the files only the merge added, none behind a link in the place of a folder (escape in `test/worktree.test.ts`); other files an agent left stay, as after any failed run. `openTicket` fetches the base branch for a worktree in `merging` too, as for one in `ready`.
- **Task 4.1, a worktree with a waiting merge is open for work.** `placeOf` in `src/sandbox/ticket-sandbox.ts` refused every state but `ready`, so the review step's agent and the commit after it could not use a worktree in `merging`. It now takes `merging` too: the files are complete, and the next run's `ensureWorktree` undoes what is left. The step `update` holds the worktree through `withWork` already, so it calls a new `updateWithin` (the merge, then the guard), which `updateTicket` now calls inside its own lock.
- **Task 4.2, a draft by GitHub's word.** `PullRequest` gets GitHub's `draft` field, so a pull request that the step finds open counts as a draft when GitHub says it is one, as decision 7 says. The step prints its result without it, as before.
- **Task 6.1, the fingerprint of the failure notice.** The notice store takes only a kind and a SHA-256 (`docs/state.md`), so the claim uses the SHA-256 of `run <id>`, not the run's id itself. Same effect, once per failed run, and no change to the store.
- **Task 6.2, which comments start the work again.** Only comments recorded after the failed run ended (`newCommentsAfterFailedWork` in `src/state/events.ts`, beside `newEvents` rather than a change of it; comments only, so that the events of other kinds that wait for piece 16 do not fill its window). A comment written during the work, such as one for the review loop of piece 16, does not start the work again once the run fails: the spec says that nothing is tried again by itself and that no run starts until someone comments, and a comment from before the failure was not written as an answer to it. It stays new (`test/dispatch.test.ts`, "a comment during the work").
- **Task 6.2, the line for a run that did not reach review** goes to standard error, beside the failure lines: it asks the developer to look.
- **After the code review, a notice that could not be posted.** The comment for a failed run is tried again at each pass of `wozka watch` (a step `work-failed` of the dispatcher, beside `held-back`), while the run is the ticket's latest, the ticket is in `spec` or `build`, and no comment started the work again. That it failed is said once. Without it, the claim given back after a refusal by GitHub was never used again.
- **After the code review, a run refused for files that wait for approval** (the maintainer chose this, 19 December 2026). The step `update` can merge `.archon/` content that the developer has not approved; the run then ends `refused` with `not-approved`. Such a run is now treated as a failed one: `wozka watch` says that files wait for approval, with the command that approves them; the issue gets `NOT_APPROVED_COMMENT`, the same text as triage; and a comment after it starts the routed workflow again. Without it the ticket stayed in `build` with nothing on the issue, and no comment, even after the approval, started the work again. The specs of `ticket-dispatch` and `ticket-work` say so. The comment is claimed once per refused run (kind `work-failed`, the SHA-256 of the run's id), as the failure comment is, so that the retry of a refused post works the same way; triage instead claims it once per set of files. A developer who comments before approving therefore gets the comment again for that run.
