# Design

## Context

See `proposal.md` for why and for the decisions, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/pull/decide.ts` | `decidePull` checks in this order: closed, the factory's own (`ownedBy`), only a spec (`onlySpec`: every changed file under `openspec/changes/`, fetched once per head and base, D41), CI. A spec gives `{ result: 'spec' }` with no data |
| `src/dispatch/dispatch.ts` | `pullStep` says "a developer's spec is not worked on yet" once, and leaves the events new (D17). `specStep` holds the rows for `spec-approval`. `againStep` starts again the workflow of the latest failed run. The admission's callback moves a pull request ticket from `triage` to `spec` |
| `src/pull/tickets.ts` | `isPullTicket` is true for a ticket with a `pull_request_ticket` row, or whose own thread is a pull request. `pullWish` puts the worktree on the pull request's own branch and follows it |
| `src/spec/records.ts` | The `spec` table: repo, branch, `own_branch`, `pushed_commit`, `pushed_at`, change, thread, `then_workflow`, closed. `specBranchOf` |
| `src/spec/input.ts` | `spec.json`, which needs an open record with a pushed commit, a change and a thread |
| `src/spec/approval.ts` | `judgeApproval`: valid only for the spec pull request, the pushed commit, after `pushed_at`, with a `then` workflow. Also the spec notices |
| `src/worktree/push.ts` | `pushWorktree`, never by force; `changeOf` finds exactly one new change folder from the factory's git (private) |
| `src/worktree/worktrees.ts` | `Wanted {repo, title, base?, branch?, follow?, continuing?}`. A new branch starts from the base only; `assertFollows` ties `follow` to the branch |
| `src/host-steps/host-steps.ts` | `pull-request` finds or opens the pull request of the worktree's branch, with `linkTo` (throws for a key that is not a number); `close-spec`; `status` moves the items of the ticket's own pull request when its own thread is one (D38 of piece 18) |
| `src/close/close.ts` | `closeTicket` with `pull: true` for pull request tickets; `deleteSpecBranch` deletes only when `own_branch` |
| `src/work/input.ts` | `prepareWork` writes `ticket.json` and throws without a vouched record |
| `src/cli.ts`, `src/cli/command.ts` | The list of commands and `command()` with arguments, options, help and exit codes. `ticketNamed` in `src/sandbox/shell.ts` finds a ticket by key |
| `src/sandbox/ticket-sandbox.ts` | `openTicket` makes the worktree and the sandbox for a wish; `wozka shell` opens it |

## Goals / Non-Goals

**Goals:**

- A developer's spec becomes a ticket that is built by `story-build` as it stands. After the admission, its runs, retries, review loop and end use the rows a story already has, with as few new rows as possible.
- Every decision is made from the factory's own git and records, never from the text of the pull request or a file in the worktree: whether a pull request is a spec, whether the check passes, which commit is built, which commits of a person are taken.
- Nothing is ever pushed to a branch the developer owns, and the developer's spec branch is never deleted.

**Non-Goals:**

- Running the OpenSpec CLI on the host.
- Watching the spec branch after the build started.
- Linking an issue (see the proposal).
- The exact wording of the comments and the command texts beyond what the specs require.

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/spec/developer.ts` (new) | `isSpecChange` (which files make a spec), `checkSpec` (the light check, decision 4), `beginDeveloperSpecIn` (the record, decision 3) |
| `src/spec/take.ts` (new) | Taking a person's commits on the factory's spec branch (decision 9) |
| `src/cli/spec.ts` (new) | `wozka spec start|hand-off|drop` (decision 7) |
| `src/pull/decide.ts` | The `spec` result carries the check, the commit and the change |
| `src/dispatch/dispatch.ts` | The rows of a developer's spec (decision 2), the `handed-over` event, the ends (decision 10) |
| `src/pull/tickets.ts` | `isPullTicket` is false when the ticket has a developer's spec record |
| `src/worktree/worktrees.ts` | `Wanted.start`: a new own branch from a given commit (decision 5) |
| `src/worktree/push.ts` | `changeOf` moves to `src/spec/developer.ts` and is shared |
| `src/spec/records.ts`, `src/spec/input.ts`, `src/spec/approval.ts` | The new columns, `spec.json` without a pull request, the approval of a taken head |
| `src/host-steps/host-steps.ts`, `src/outgoing/text.ts` | The footer without closing words, `close-spec`, `status` for both routes (decision 6) |
| `src/close/close.ts` | The end of a developer's spec, and keeping a spec branch with commits of others (decision 10) |
| `src/work/input.ts`, `src/work/notices.ts` | No `ticket.json` for a terminal spec; the comments of decision 11 |
| `src/poller/read.ts` | The head commit with a trigger on a pull request (decision 2) |
| `src/engine/built-in.ts` | `THE_SPEC` and the texts of `story-apply` and `story-review` for a developer's spec and for no ticket (decision 8) |

### 2. The decision in the dispatcher

`decidePull` keeps its order. The row "only a spec" becomes "a developer's spec":

1. The files changed between the merge base and the head are all under `openspec/changes/`, or all under `openspec/` when the base branch has no `openspec/` tree. This is found once per head commit and base, as D41 does now.
2. When they are, the dispatcher fetches the commit to build and runs `checkSpec` on it. The commit to build is:
   - for a trigger event, the commit recorded with it
   - for a comment, or a trigger recorded before this change without a commit, the head the dispatcher read

   If the head ref no longer leads to that commit, the dispatcher fetches the commit by its id. If GitHub no longer has it, the check fails with "the commit is no longer on GitHub", and a comment checks the current head. Task 1.1 tries fetching by id on the real GitHub.
3. The result is `{ result: 'spec', commit, ref, change?, problems }`.

What `pullStep` does with a `spec` result, for a ticket in `triage`:

- **Problems.** Post the check comment, claimed with the fingerprint of the event and the commit, as D20 claims its comments. Mark the asked events done, and keep the ticket in `triage`. A failed post leaves the events new and is said once.
- **No problems.** Return a `Step` of kind `developer-spec`. Its run is admitted for the event, covering the other asked events, with `story-build` as its workflow. In the admission's callback, in one transaction, the spec record is written (decision 3) and the ticket moves from `triage` to `spec`. The start comment is posted in `prepare`, before the agents run, claimed per event, so a continued run does not post it twice.

The poller records the head commit with a trigger on a pull request, from the same read that gives approvals their commit. It adds no new call.

A ticket with a developer's spec record is no pull request ticket. From `spec` on, `stepFor` sends it to the rows of an issue's ticket:

- `againStep` after a failure
- the review loop once the code pull request is open
- the close rows of decision 10

`specStep` is never reached, because the ticket never enters `spec-approval`.

Alternative: keeping it a pull request ticket with a flag. Not taken: most rows of a pull request ticket are wrong for it. Piece 18's code has eight that would have to be turned off:

- the worktree on the pull request's branch
- pushes to it
- `Closes #57`
- the instruction file swap
- `update` only on a conflict
- `readForRun` on a closed pull request
- reviews only from those who can start work
- the end on its own close

### 3. The record of a developer's spec

The `spec` table gets three columns in one store step:

- `by_developer`: 0 or 1
- `source_ref`: `refs/heads/<branch>`, `refs/pull/<n>/head` for a fork, or empty for a terminal spec
- `taken_at`: GitHub's time when the factory first read a commit it took (decision 9)

`thread` may be empty, for a terminal spec. The event kinds get `handed-over` and the vias get `terminal`; an older release refuses a store with them, as it does for every kind it does not know.

For a spec pull request, the record holds:

- `repo`
- `branch`: the pull request's head branch, and `own_branch = 0`
- `pushed_commit`: the commit built
- `change`
- `thread`: the pull request's number
- `then_workflow = story-build`
- `by_developer = 1`

For a terminal spec, the record holds the worktree's branch, `own_branch = 0`, the handoff's commit, the change, no thread, `story-build` and `by_developer = 1`. `own_branch` is 0 in both cases, so `deleteSpecBranch` never deletes either branch. For a terminal spec, the branch is the ticket's own, deleted as the ticket's branch (decision 10).

`spec.json` gets `by: "developer"`. Its `pullRequest` is left out when there is no thread.

### 4. The light check

`checkSpec(clone, base, commit)` works on the factory's clone only, with `git` through the fixed entry point. It never reads a worktree:

- It finds the change with the shared `changeOf`: folders directly under `openspec/changes/`, `archive` excluded, present at the commit and not at the merge base. There must be exactly one, with a plain name (`isChangeName`). For a terminal spec, all the folders are named when there are several.
- It refuses changes to any other folder under `openspec/changes/`, `archive/` included, between the merge base and the commit.
- It reads `git ls-tree -r -l` of the change. A mode `120000` (link) or `160000` (submodule) fails, and so do sizes over 1 MB in all.
- It needs `proposal.md` and `tasks.md` as plain files at the top of the change. `tasks.md` is read from git, capped by the same 1 MB, and needs a line that matches `^\s*[-*] \[ \]`.

The problems come back as a list of fixed texts, each with names from git, which the comment shows in code spans. A name that is not plain is never shown as it is: the comment says "a folder whose name is not plain".

Alternative: `openspec validate --strict` in the ticket's sandbox before the build. Not taken: on GitHub it needs a sandbox and a run before anything is decided, and the proposal wants an answer at once. The apply agent has the CLI and the command asks it to validate first (decision 8).

### 5. The worktree

`Wanted.start = { ref, commit }` makes a new own branch, `newBranch(key, title)`:

1. The clone fetches `ref`, or the commit itself when the ref no longer holds it.
2. It runs `git worktree add --lock -b <branch> <path> <commit>`.

`own_branch = 1`. It cannot be combined with `branch` or `follow`. Later runs do not follow anything: the code branch is the factory's.

For a spec pull request, the key is the pull request's number and the title is its title at that moment, so the branch is `wozka/57-export-orders`. `newBranch`'s refusal of an unknown `wozka/57-*` branch applies as for any ticket.

For a terminal spec, the key is `spec-<name>` and the title is empty, so the branch is `wozka/spec-<name>`, started from the base branch as any ticket's.

### 6. The host steps

- **`push`** pushes the worktree's recorded branch, which for a developer's spec is the factory's own. The fork refusal reads `pull_request_ticket`, which a developer's spec does not have. A second check refuses a push to the record's `branch` when `by_developer`, so no caller can push the spec branch.
- **`pull-request`** for a developer's spec:
  - `openPullRequest(branch, base)` finds by the factory's own branch, so it cannot find the spec pull request.
  - As a second guard, a pull request whose number is the record's thread is never recorded as the code pull request.
  - The footer is the mark and `Spec: #n` when there is a thread. `linkTo` is not called, since the ticket is no issue.
- **`close-spec`** works as for a story, with the spec pull request being the ticket's own thread: it comments, closes, and marks the record closed. It never deletes. For a terminal spec it answers `nothing`, since there is no thread.
- **`status`**:
  - A spec pull request is the ticket's own thread, so D38 of piece 18 already moves its items.
  - For a terminal spec, the step answers `no-issue` and sends nothing.
  - `--to review` moves a developer's spec from `build` to `review`, as for a pull request ticket.
- **Notices.** `postOnIssue` posts on the ticket's own thread, which is the spec pull request, until the code pull request exists. The review notices already use the newest pull request thread. For a terminal spec, a notice with no thread is said in `wozka watch` only.

### 7. The terminal commands

`wozka spec <action> …` is one command with an action argument, so `wozka help spec` lists the three. Each finds the factory with `factoryIn` and opens the store, as `resume` does.

**`start <repo> <name>`:**

1. It refuses a repo that is not in the machine configuration, and a `<name>` that is not plain or longer than 40 characters.
2. It refuses when the ticket `spec-<name>` exists in the repo, ended or not ("a ticket is recorded once"; the message says to pick another name).
3. It records the ticket in stage `spec`, then calls `openTicket` with the wish `{repo, title: '', secrets}`, which makes the worktree and the sandbox, and stops the sandbox.
4. When `openTicket` fails, the worktree and the sandbox are removed and the ticket is ended, and the error is shown.
5. It prints the folder, and with `--json` the ticket, the branch and the folder.

**`hand-off <name>`:**

1. It refuses while a run of the ticket is active, and once a code pull request is recorded.
2. It checks the `.git` file with the check used after an agent step, and refuses on any difference. It never restores it.
3. It lists changes with `git status --porcelain=v2 -z --untracked-files=all` through the entry point. Every path must be under `openspec/`, and an `lstat` of each must give a plain file or a deletion.
4. When anything is to commit, it commits with the message "Hand over the developer's spec", as the machine configuration's author. Without an author it refuses, as a host commit does.
5. On the first handoff it runs `checkSpec` against the base, writes the record and records the event `handed-over-<time>` in one transaction. On a handoff after a failed run, with a record already there, it records only the event. The record's commit becomes the new commit, when one was made.
6. It says whether `wozka watch` is running, from the factory's lock.

**`drop <name>`:** refuses while a run is active or a code pull request is recorded. Otherwise it ends the ticket with the end of decision 10. It deletes the branch on GitHub only if a failed run pushed it.

The `handed-over` event's thread is the ticket's key. No GitHub thread has a key that is not a number, so it cannot clash. No thread row is made for it.

### 8. The texts of the commands

`THE_SPEC` gets three sentences:

- when `spec.json` says `by: "developer"`, the developer wrote the spec, and the factory approved nothing
- when `ticket.json` is missing, the spec is the whole request
- the apply step runs `openspec validate --strict` on the change first, and stops with the reason when it fails, changing nothing

`story-review` checks against the spec alone when there is no ticket. The steps of `story-build` do not change.

### 9. A person's commits on the factory's spec branch

`takeSpecCommits` runs, for a ticket in `spec-approval` and with no run active, before `specStep` judges an approval or starts `spec-fix`:

1. It fetches the spec branch. When the head is the record's `pushed_commit`, nothing happens.
2. When `pushed_commit` is an ancestor of the head, and `git diff --name-only` between them names only paths under `openspec/changes/<change>/`, it looks at those paths. If `ls-tree` shows no link or submodule among them, then, with the sandbox stopped, it does three things:
   - it checks the worktree's branch is at `pushed_commit`
   - it fast-forwards the worktree to the head
   - it records `pushed_commit = head` and `taken_at = GitHub's time of that read` (the `Date` of the answer)
3. Otherwise it takes nothing and posts one comment per head commit that says why: rewritten, or which files. Approvals and comments for the ticket are done and start nothing until the head changes. The comment says how to go on: push the branch back to the commit, or close the spec pull request to start over.

`judgeApproval` keeps its rule, comparing with `taken_at` when the last commit was taken and with `pushed_at` when it was pushed. An approval read after a push, but given on GitHub before the factory saw that commit, is stale. This is the safe side, and it gets the comment that asks for the current version to be approved.

The rows of `spec-fix` stop the same way. Otherwise `spec-fix` would start and fail at its push.

### 10. The end

`closingStep` gets the rows of a developer's spec, ahead of the others:

| Event | No code pull request recorded | Code pull request recorded |
|---|---|---|
| Merge or close of the spec pull request (its own thread) | End | Done |
| Merge of the code pull request | — | End |
| Close of the code pull request without a merge | — | End, no start over |

For a terminal spec, only the code pull request's rows apply.

`closeTicket(…, { developer: true })` does the following:

- ends from any stage from `triage` on
- cancels an active run first, as now
- deletes the factory's own branch with `deleteBranch`
- never deletes the spec's branch (`own_branch = 0`)
- closes no pull request and posts nothing

`wozka watch` says what was removed. When the code pull request was closed without a merge, it also says that the spec stays in the closed pull requests.

The factory's spec branch of a story is deleted at the end or at a start over only when GitHub's head of it is the record's `pushed_commit`. `deleteSpecBranch` reads the ref first. When the ref differs, it says "holds commits the factory did not take" and leaves it.

### 11. The comments

All of them go through the outgoing rules. Each is claimed with a fingerprint before posting, as the other notices are:

- **The check.** "This spec cannot be built yet", the list of problems, and that a comment checks again.
- **The start.** The change, the short commit, that later pushes are not taken, that changes go through the code pull request, and that this pull request will be closed then.
- **The failure.** As for `story-build`, on the spec pull request.
- **Not taken.** For a person's commits on the factory's spec branch.

## Risks / Trade-offs

- [The commit built is the head when the poller read it after the trigger, not when the label was added] → It is the same known gap as an issue's text. The start comment names the commit, so the developer sees what is built and can close the pull request.
- [A force push between the trigger and the decision can make the commit unreachable] → The check fails with that reason, and a comment checks the current head. Task 1.1 tries fetching a commit by id.
- [The developer writes in the factory's worktree on the host with their own tools] → They act for themselves, as in any folder. `hand-off` takes only plain files under `openspec/`, checks the `.git` file, and runs nothing from the worktree. `docs/stories.md` recommends `wozka shell`.
- [A name of a terminal spec can never be used again in that repo] → The error says so and asks for another name. Removing old rows is section 13, item 5.
- [The `spec-fix` agent reads a person's commits taken on the spec branch] → Only someone with write access can push there, and only a comment of someone who can start work starts the run. Only an approval of exactly that head, after the factory saw it, builds it.
- [The apply agent sees the instruction files of the base the spec branch started from] → They are the base branch's, of an older commit. `update` merges the latest base before the review.
- [A spec pull request triggered before the update] → Its trigger has no commit. The head read at the decision is taken, and the start comment names it.

## Migration Plan

One store step: the three columns of the `spec` table, and the event kind `handed-over` with the via `terminal`. An older release refuses the new store, as with every earlier step, so going back is not supported. A spec pull request triggered before the update, whose events are still new (D17), is decided at the first pass after it, with the head read then.

## Decisions during implementation

Recorded by the unattended run that started on 2026-12-21. Each entry can be undone on its own with "revert Dn".

**D1. The spec is decided at the commit that is built, not at the head.** Decision 2 says the commit built is the one vouched for, but does not say at which commit the dispatcher decides that a pull request is a spec and checks it. `decidePull` now takes the commit to build (the trigger's recorded commit, or for a comment the head read at that pass) and runs `isSpecCommit` and `checkSpec` on that commit; the memory of decisions is keyed by head, commit and base. Rejected: deciding at the head and building another commit, which could build a commit that never passed the check. Source: decision 2 and the proposal's "vouched commit"; it matters when someone pushes after the trigger (Rare). Undo: "revert D1" decides and checks at the head again.

**D2. A trigger commit that GitHub no longer has is not built.** When `Clone.fetchCommit` cannot get the trigger's commit, the check runs on the head, and the problem "The commit `…` that the trigger was for is no longer on GitHub. A comment checks the pull request as it is now." is added, so the pull request gets the check comment and nothing starts. A comment of someone who can start work then builds the head of that moment. Rejected: building the head at once, which would build a commit nobody vouched for. Source: decision 2 and task 1.1; Rare (task 1.1 found that GitHub still serves a force-pushed commit by its id, so only a commit GitHub dropped reaches this). Undo: "revert D2" removes the extra problem and builds the head.

**D3. A spec from the terminal gets a vouched record with no issue.** The review loop reads reviews and comments from the ticket's vouched record, and the poller compared times from the ticket's start on this machine. A terminal ticket has no issue, so `takeRecord` failed on its key and `threadSince` used the machine's time of the ticket. Now `takeRecord` builds a record for a `spec-<name>` ticket from its code pull requests only, with an empty title and text and a note that says so, and `threadSince` starts such a thread at the time the factory recorded it, which is GitHub's time. Rejected: skipping the record for terminal tickets, which left `review-fix` without its input, and a test-only clock change, which would hide the same fault on a machine whose clock is ahead of GitHub. Source: task 6.4 and the spec's review loop for a terminal spec; Always for a terminal spec in review. Undo: "revert D3" makes `review-fix` of a terminal spec fail.

**D4. A pull request trigger reads the pull request in place of its issue.** Task 4.1 needs the head commit with the trigger and no extra call. For an event that GitHub's list marks as a pull request, the poller now reads `GET /pulls/<n>` (the call approvals use) instead of `GET /issues/<n>`, and takes the issue's id from the event; the contract test shows that labels, assignees, author and state are the same. One existing assertion in `test/pull-request-tickets.test.ts`, "parallel 1 and a run that holds it", changed from "no read of the pull request while it waits" to "exactly one read, in the trigger pass", because the head is now read then. Rejected: keeping the issue read and adding `headOfPull`, one more call per trigger. Source: task 4.1; Always for a pull request trigger. Undo: "revert D4" records no commit with a trigger.

**D5. A spec from the terminal also checks that the branch changed nothing outside `openspec/`.** `hand-off` runs `checkSpec`, and on the first handoff it also refuses when any file between the merge base and the commit is outside `openspec/`. This catches a commit made by hand in the worktree, which `checkSpec` alone would let through because it looks only at the change folders. The check is not run again after a failed build, when the branch holds the build's code commits. Rejected: relying on the file list of the uncommitted changes only. Source: the spec's "only files under `openspec/` are taken"; Rare (a commit made by hand). Undo: "revert D5" drops the extra check.

**D6. When the build stops for a spec that does not validate.** Decision 8 says the steps of `story-build` do not change, and no agent step can fail itself. So `story-apply` is told to change nothing and write nothing in `.wozka/out/` when `openspec validate` fails, and `story-review` does the same; the run then fails at `pull-request` because `pull-request.md` is missing. You will notice that `update` and `push` ran before that, and that `wozka watch` names the missing file, with the validation output only in the agent's last message. Rejected: a new host step or a marker file, which changes the steps. Source: decision 8; Rare (a spec that passed the light check but does not validate). Undo: "revert D6" removes the "Validate first" texts.

**D7. A spec's push rules.** For a spec pull request, `push` refuses when the worktree is on the record's branch or not on a branch of the factory's own, before it connects, and again in `pushWorktree`; `push --spec` is refused for any developer's spec. A terminal spec is exempt from the first rule, because its record's branch is the ticket's own branch, which must be pushed. Rejected: one rule for both routes, which would refuse every terminal push. Source: decisions 3 and 6; Not today (nothing puts the worktree on the developer's branch). Undo: "revert D7" removes the extra refusals.

**D8. The commit fetched for a spec is kept by a ref only until the worktree holds it.** `Clone.fetchCommit` keeps the commit under `refs/wozka/commits/<sha>`; once `git worktree add` has made the factory's branch at it, that ref is deleted. Rejected: keeping the ref, which only builds up in the clone. Source: decision 5; Always for a spec pull request. Undo: "revert D8" keeps the refs.

**D9. A handoff while the build is not stopped starts nothing.** A `handed-over` event starts `story-build` when it is the first, or after a run that failed, reached its time limit or was refused; while a run is active or waits, it is done with the line "a handoff while its build is not stopped started nothing". Rejected: keeping it new until the run ends, which would start a second build of the same commit. Source: decision 2's rows; Rare. Undo: "revert D9" leaves such events new.

**D10. The start comment is posted for the first build only, and its failure does not stop the build.** `tellSpecStart` is called before the first `story-build` of a spec pull request (none recorded for another event), claimed per event. When GitHub refuses it, `wozka watch` says so once and the build goes on. Rejected: failing the run, which would block a build on a comment. Source: decision 11; Rare. Undo: "revert D10" posts it before every build.

**D11. The names and keys of a terminal spec.** The ticket key is `spec-<name>`, with a name of letters, digits, `-`, `_` and `.`, starting with a letter or digit, at most 40 characters (`TERMINAL_KEY` in `src/state/events.ts`, the same limit as `wozka spec`). Its events have keys `handed-over-<epoch ms>` (one more ms on a collision), the ticket's key as their thread, via `terminal`, and carry the commit handed over. A name is taken whatever its upper and lower case, also when its ticket ended, and a failed `start` uses the name up. Rejected: reusing ended names, which would mix records and branches. Source: decision 7; Always for the terminal route. Undo: "revert D11" accepts other names and cases.

**D12. `hand-off` needs the sandbox idle and stops it.** It takes the sandbox locks with `tryIdle`, so it refuses with the usual text while a shell, step or run holds the sandbox, stops the sandbox, and lets go only after the commit and the record. A run counts as active when its latest record is `running` or the active lock is held; a stale `running` record also blocks. `drop` refuses while a shell is open instead of closing it. Rejected: committing while the sandbox runs. Source: decision 7 and the shell's rules; Common. Undo: "revert D12" commits without the locks.

**D13. Hard links are refused in a handoff.** Every changed name must be a plain file with one link, and every parent a folder; a link, a hard link, or a link in a parent's place is refused. Rejected: checking only for symbolic links. Source: the spec's "only plain files" and how `git-file.ts` treats a second name; Rare. Undo: "revert D13" lets hard links through.

**D14. Whether `wozka watch` runs is told, not required.** `hand-off` records the event whether or not `wozka watch` runs, and says which: a brief try of the watch lock decides. Rejected: refusing when the watch does not run, which would make a handoff depend on timing. Source: decision 7; Common. Undo: "revert D14" drops the line.

**D15. `drop` deletes the branch on GitHub only when it was pushed.** The branch counts as pushed when the factory's clone has a remote-tracking ref for it, which `Clone.push` writes. Archon is called only when the ticket had a run. Rejected: asking GitHub every time, which costs a call and a token for a spec never pushed. Source: decision 10; Common. Undo: "revert D15" always asks GitHub.

**D16. A person's commits are taken only at a pass with events.** The take runs before an approval, review, comment or trigger of a ticket in `spec-approval`, with no run active or waiting and no close in the same batch. So after a push, the first approval is what makes the factory read the head; it was given before that read, is answered with the comment that the current version needs approving, and has to be given again. `taken_at` is GitHub's time just after the fetch, which can only be later than the read. Rejected: reading every spec branch at every pass, one `ls-remote` per ticket per pass. Source: decision 9 ("the safe side"); Common after a person's push. Undo: "revert D16" is not one step: it needs a read at every pass.

**D17. What a person's commits may change, and how a refusal is told.** The net diff from the factory's last commit to the head must stay in `openspec/changes/<change>/`, with no link or submodule; the paths are compared case-sensitively, and a later commit that undoes an outside change makes the head takeable. A rewritten branch, an outside file or a link is told once per head on the spec pull request, showing at most 10 plain names and counting the rest; approvals, reviews, comments and triggers are then done. A worktree that is not at the factory's last commit (a push that failed) is only said in `wozka watch`. Rejected: refusing every person's commit. Source: decision 9; Rare. Undo: "revert D17" refuses all of them.

**D18. A spec branch is kept when its head is not the factory's.** At an end or a start over, `deleteSpecBranch` reads the branch with the clone's `ls-remote`, and keeps it when its head is not the commit the factory pushed or took, also when no commit was recorded. There is a short window between the read and the delete in which a push would be lost, because GitHub cannot delete a ref only at a given commit. Rejected: a REST read, which needs a new API method and has the same window. Source: decision 10; Rare. Undo: "revert D18" deletes the branch whatever its head.

**D19. The status of a terminal spec is `no-issue`.** `status` answers `no-issue` with no call for a `spec-<name>` ticket, and the factory's own stage still moves; a developer's spec pull request is moved as a pull request on Projects, never the issue it may close. Rejected: `not-an-issue`, which says something else. Source: decision 6; Always for the terminal route. Undo: "revert D19" sends the Projects call for a terminal ticket.

**D20. The code pull request follows the workflow's draft setting, and always links the spec.** `pull-request` does not force ready for review: the built-in `story-build` opens one ready, a developer's own workflow may ask for a draft. `Spec: #n` is written for a developer's spec pull request also when its record is closed, and no closing words. Rejected: forcing ready, which overrides a repo's workflow. Source: decision 6; Always. Undo: "revert D20" forces ready.

**D21. Smaller choices.** The size cap is 1 MiB (1,048,576 bytes) for "1 MB". The notice kinds are `spec-check` (one per event and commit), `spec-start` (one per event) and `not-taken` (one per head). `isPullTicket` is false for a ticket whose spec record is a developer's, so no pull request ticket is recorded. The end of a developer's spec marks its spec record closed. `start` in `ensureWorktree` is refused together with a branch or follow, ignored for an existing worktree, and fetched before names and LFS are checked. `prepareWork` decides "no `ticket.json`" from the key, which adds an import cycle `work/input` → `spec/developer` → `spec/input` → `work/input`, used only inside functions. Source: decisions 3 to 7; Always. Undo: "revert D21" names one of them.

**D22. Task 1.1's answers.** GitHub serves a commit by its id after its branch moved on, after a force push, and after the branch was deleted (also with protocol version 0); a commit never pushed fails with `not our ref`. How long GitHub keeps such a commit before its garbage collection was not tried. The contract tests fetch with the branch ref, not `refs/pull/<n>/head`, because the stand-in keeps the latter only for forks. Source: the maintainer's test repo; this records results, nothing to undo.

**D23. `wozka spec hand-off` commits outside `withWork`, and the rule test names it.** A rule test (`test/ticket-sandbox.test.ts`, "nothing else in the factory calls the functions for worktrees") allows `commitWorktree` only in the host steps, inside `withWork`. `hand-off` commits in `src/cli/spec.ts` while it holds the sandbox's locks with `tryIdle`, with the sandbox stopped and its `.git` file checked. That differs from `withWork` on purpose: it refuses when a shell is open instead of closing it, and it refuses a changed `.git` file without putting it back. The rule test now names `cli/spec.ts`, and checks that the commit there sits between taking the locks and giving them back. Rejected: calling `withWork`, which would close the developer's shell and restore the `.git` file before refusing; moving the commit into `host-steps.ts` only to satisfy the rule. Source: decision 7 and the shell's rules; Always for a handoff with changes. Undo: "revert D23" puts the rule back as it was, and `hand-off` then needs another way to commit.

**D24. A spec branch may have any name GitHub allows.** The code review found that the record of a developer's spec accepted a source branch only of letters, digits, `.`, `/`, `-` and `_`, while the pull request code (`isBranchName`) accepts any name git allows, such as `ana/orders+export`. Such a spec passed the light check, and its build then failed after its run was admitted, so the run stayed "running" and the ticket stuck. The record now checks the branch with `isBranchName`. Rejected: refusing such branches before the build, because GitHub allows them and nothing else in the factory refuses them. Rare: a branch name with a character outside that set. Test: `test/developer-spec.test.ts`, "Any branch name of GitHub". To undo: "revert D24".

**D25. Only a commit that the server refuses is "no longer on GitHub".** The code review found that every error of the fetch of the trigger's commit was taken as a commit gone (D2): git answers a lost connection with the same exit code, and a stop of `wozka watch` also ended there. The factory then posted a wrong check comment and dropped the trigger. Now `Clone.fetchCommit` throws `CommitGone` only when the fetch by id fails and the server still answers (`git ls-remote` of the ref), and the check of the spec pull request catches only that error; any other error leaves the trigger for the next pass. Rejected: reading git's error text, because GitHub's wording is not under test. Rare: a network failure or a stop in that moment, after a push that followed the trigger. Tests: `test/developer-spec.test.ts`, "A network failure is no commit gone", and `test/worktree.test.ts`, "the connection is lost while the commit is fetched by its id". To undo: "revert D25".

**D26. `hand-off` names only the files a commit takes.** The code review found that `hand-off` added git's raw status to the list of the commit (`changesIn`). That put back files that git shows as changed but whose content is the commit's, such as a file committed with CRLF under a `text` attribute, and refused them as outside `openspec/`. The list is now that of the commit alone, and the parser of the raw status is gone. Rejected: none; the other list took nothing more that a commit takes. Rare: a repo with such a file that something touched. Test: `test/spec-cli.test.ts`, "a file that only looks changed is not named, and not committed". To undo: "revert D26".

**D27. A handoff after a failed build commits only `openspec/`, and leaves the build's other files.** The code review found that a build that failed part way left its code outside `openspec/` in the worktree, so the handoff that `wozka watch` tells refused it. The spec's scenario "Handed over again after a failed build" says that the files under `openspec/` changed since are committed. So with an open record, `hand-off` commits only those (a new option `under` of `commitWorktree`), still refuses a link there, and names at most 10 of the files that stay for the next build, as a restart on GitHub keeps them in the same worktree. The first handoff still refuses any file outside `openspec/`. Rejected: removing the build's files, which throws away work and is not what a restart on GitHub does; telling the developer to clean the worktree, which makes the told command fail. Common, after a build that fails during `apply`. Test: `test/spec-cli.test.ts`, "handed over again after a build that failed part way". To undo: "revert D27".

**D28. A handoff after a failed build checks the spec again, without an open task (your answer B, 22 December 2026).** The code review found that a second `hand-off` recorded the new commit with no light check, so a second change, a file over the cap or a missing `proposal.md` got built; the spec's scenario said "the check is not made again". You chose to check again. Now the second handoff runs `checkSpec` on the commit, with no open task required because a build that ran part way may have ticked every task, and requires the same change as the record. Its code outside `openspec/`, which the build may have committed, is not refused. A failed check keeps the commit and records nothing, as on the first handoff. The spec's scenario "Handed over again after a failed build" was changed to say so, and the scenario "Escape: a spec the first check refuses, handed over again" was added. Rare: a spec changed in such a way after a failed build. Tests: `test/spec-cli.test.ts`, "handed over again after a failed build" and its escape. To undo: "revert D28", which also restores the spec's scenario.
