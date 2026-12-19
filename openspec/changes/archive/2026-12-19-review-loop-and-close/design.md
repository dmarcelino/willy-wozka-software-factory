# Design

## Context

See `proposal.md` for why, and the specs for what. What this design builds on:

| Part | What it does today |
|---|---|
| `src/dispatch/dispatch.ts` | Reads new events of tickets in `triage` and `questions`, and comments after failed work in `spec` and `build`. Starts at most one thing per ticket. A step that is no run (a close in triage, a notice) does not count against `parallel` |
| `src/poller/read.ts` | Reads the repo's issue events, its issue comments, and the reviews of each open pull request of a ticket. Records events. Takes the vouched record at the last trigger or comment event (`vouchFor`) |
| `src/poller/rules.ts` | `reviewDecision`: a submitted review counts when its author can start work or has write or admin rights. Nothing looks at whether a review is the factory's |
| `src/poller/thread.ts` | The vouched record: the issue's title and text, and the issue comments of every thread of the ticket. No reviews and no review comments |
| `src/state/comments.ts` | Announces a comment (counted by the circuit breaker), confirms its id, sets aside the events it caused. Ids have the form `comment-<id>` |
| `src/host-steps/host-steps.ts` | `commit`, `update`, `push`, `pull-request`, `comment`, `status`. `postText` is the one path every comment takes: outgoing rules, secret scan, the `approved` refusal, announce, post, confirm, and `firstPosted` for a repeated step |
| `src/work/input.ts`, `src/work/notices.ts` | `.wozka/in/ticket.json` before each run for work; the failure notice on the issue, for `spec` and `build` |
| `src/sandbox/ticket-sandbox.ts` | `endTicket` removes the work sandbox and then the worktree with its local branch; `endTriage` removes the triage sandbox and its copy. Both can be repeated |
| `src/engine/archon-engine.ts` | `cancel(ticket)` from any process; `start` with `prepare`, `covers` and `continues` |
| Archon | Keeps a project folder per worktree and per triage copy under `archon-home/workspaces/_local/`, with a link to that folder. No command removes one (docs/engine.md) |

## Goals / Non-Goals

**Goals:**

- One thin workflow, written natively, whose knowledge is in one command that a developer or a repo can replace.
- Whatever an agent wrote reaches GitHub only through a host step, and is checked against the factory's records, never against a file in the worktree.
- A close is safe to repeat at every point, and never removes what the factory did not make.

**Non-Goals:**

- The exact wording of the command and of the notices beyond what the specs require. It will be tuned on real reviews.
- Rewriting the pull request's description after a fix run.
- Reading review comments repo-wide as a feed of their own. Every review comment belongs to a review, and reviews are read already (decision 5).

## Decisions

### 1. Where the parts are

| File | What |
|---|---|
| `src/engine/built-in.ts` | `review-fix.yaml` and the command `review-fix.md` (decision 2) |
| `src/review/input.ts` | `.wozka/in/review.json` from the record (decision 4) |
| `src/review/notices.ts` | The fixed text of a failed fix run, posted once on the pull request (decision 9) |
| `src/close/close.ts` | The close stage (decision 10) |
| `src/engine/projects.ts` | Finding and removing Archon's project folders of a ticket (decision 11). Kept in `src/engine/`, where the knowledge of Archon is |
| `src/dispatch/dispatch.ts` | The table for `review`, closes first, cancelling an active run (decision 3) |
| `src/poller/read.ts`, `rules.ts`, `items.ts` | `ready_for_review`; own reviews and the unsure window for reviews; reviews named as their cause (decisions 6 and 8) |
| `src/poller/thread.ts` | Reviews and review comments in the record; the record taken at a review (decision 5) |
| `src/state/comments.ts`, `events.ts` | Review comment and review ids; the event kind `ready`; counting a step once (decisions 6, 7 and 8) |
| `src/github/api.ts` | `PATCH` and `DELETE`; four calls (decision 12) |
| `src/host-steps/host-steps.ts`, `src/cli/host-step.ts` | The step `reply` (decision 7) |
| `src/state/store.ts`, `worktrees.ts`, `src/worktree/worktrees.ts` | Whether the factory created the worktree's branch (decision 10) |

### 2. The workflow `review-fix`

```yaml
name: review-fix
description: Answers a review or comments on the ticket's open pull request. The factory runs it, never triage.
nodes:
  - id: update
    bash: '"$WOZKA_BIN/wozka" host-step update'
  - id: fix
    depends_on: [update]
    provider: claude
    command: review-fix
  - id: commit
    depends_on: [fix]
    bash: '"$WOZKA_BIN/wozka" host-step commit --text .wozka/out/commit.md'
  - id: push
    depends_on: [commit]
    bash: '"$WOZKA_BIN/wozka" host-step push'
  - id: reply
    depends_on: [push]
    bash: '"$WOZKA_BIN/wozka" host-step reply --text .wozka/out/replies.json'
```

- **The merge comes first.** `update` merges the latest base branch and leaves a conflict for the agent, as in `bugfix`. The one agent step then resolves it, answers the review and runs the tests on the merged files (requirements section 7). The worktree has nothing uncommitted at the start of a run: a work run ends with a push, and the next run undoes a merge that waits.
- **Nothing to commit.** When the agent changed nothing, `commit` succeeds with `nothing`, as it does today. It refuses only a missing `commit.md` when there are changes. The command asks for `commit.md` only when the agent changed something.
- **No status step.** The ticket is in `review` already.
- **Not tagged `ticket`.** The dispatcher names it. A workflow of the developer's or of an approved repo with this name replaces it, through the run's folder as today. It passes `checkWorkflow`: each step depends on the one before.
- **Alternative: reuse `review-change` after a fix step.** Two agent steps, and the second would lose the first's conversation when the sandbox stops between them. It also writes a pull request text that the step `pull-request` would only throw away.

### 3. The dispatcher's table

New rows, in this order for each ticket. The first that applies wins:

| Ticket in | New events | Step |
|---|---|---|
| `spec`, `spec-approval`, `build`, `review` | a merge or an issue close | `close` (decision 10). Not a run, so it does not count against `parallel` |
| `build`, `review` | a close of its pull request without a merge | `over` (decision 13). Not a run either |
| `build` | `ready` | the stage moves to `review` in the transaction that marks the event done |
| `review` | approvals | done, nothing starts |
| `review` | reviews or comments | a run of `review-fix` for the newest, `covers` the others |
| `review` | none, and its latest run is a failed `review-fix` whose notice was not posted | the notice, tried again |

Then the rows that exist today: a run that waits is continued, and comments after failed work start it again. The close rows come before them, so a ticket whose issue was closed while its run waited ends instead (the finding of piece 14 in the build plan).

- **Reading.** `tickets()` adds the new events of tickets in `review`, and the merge, close and `ready` events of tickets in `spec`, `spec-approval` and `build`, through a new query in `src/state/events.ts`. The other events of `spec` and `build` stay out of the window of 1,000, as today. Comments waiting there are read once the ticket is in `review`.
- **An active run.** `pass()` also looks at the tickets that this dispatcher runs something for. When one has a new merge or close event, it calls `engine.cancel(ticket)` once and says so. The run ends as `cancelled`, gets no failure notice (`workStopped` is false for it), and the next pass finds the ticket free and closes it, or starts it over. A run recorded as running that no process holds is ended as left behind first, as today.
- **A failed fix run's events.** Reviews and comments recorded during a failed fix run are new, and start the next fix run at the next pass. That is no retry by itself: each is a new review or comment.

### 4. What a fix run's agent reads

`prepare` for `review-fix` writes `ticket.json` as for any run for work, and `review.json`:

```json
{
  "pullRequest": 34,
  "started": ["review-5001", "comment-7002"],
  "reviews": [{ "id": 5001, "author": "lee", "mark": "person", "state": "CHANGES_REQUESTED", "commit": "…", "text": "…" }],
  "reviewComments": [{ "id": 9001, "review": 5001, "inReplyTo": null, "path": "src/cart.ts", "line": 12, "author": "lee", "mark": "person", "text": "…" }],
  "comments": [{ "thread": 34, "id": 7002, "author": "ana", "mark": "person", "text": "…" }],
  "heldBack": 1,
  "notes": []
}
```

- Everything comes from the vouched record (decision 5). The ids in `started` are those of the events the run was started for and `covers`, so the agent knows what is new. Earlier rounds are there too, with the factory's replies marked `factory`, so the agent sees the conversation.
- Caps as for triage: a bot's text cut at 4,000 characters, the whole file at 200,000, dropping the oldest items first, but never one in `started`. What was cut is in `notes`.
- The factory never reads `review.json` back. Decision 7 takes the allowed ids from the record.

### 5. Reviews in the vouched record

`takeRecord` also reads, for each pull request thread of the ticket, `GET /pulls/{n}/reviews` and `GET /pulls/{n}/comments` (review comments, each with `pull_request_review_id` and `in_reply_to_id`). That is two calls more per pull request, only when a record is taken.

- **Marks.** A review or review comment the state store knows as the factory's own is `factory`; one by a bot is `bot`; a review the poller ignored as possibly the factory's is `unsure` (decision 8). A review comment takes the mark of its review.
- **What is vouched.** A review is vouched when the poller recorded an event for it (`review-<id>`) or its author can start work. The poller has decided already who may review, with the rights GitHub gave, and the record does not ask GitHub again. Its review comments are vouched with it. Every other submitted review, and its comments, is held back with its id, author and time. A pending review is left out.
- **The cut-off.** The record keeps the time of the latest action of someone who can start work (`vouchedAt`) apart from the action it was taken for. Comments of others are held back after `vouchedAt`, as today. A review event by a colleague who cannot start work takes a new record that adds that review and its comments, and moves `vouchedAt` nowhere. A trigger or comment event of someone who can start work moves it to its time.
- **When.** `vouchFor` takes the record again at the last trigger, comment or review event that is not set aside. The action's kind gains `review`.
- **Format.** `version` stays 1. `reviews`, `reviewComments` and `vouchedAt` are optional fields, as `labels` were. A record without them has no reviews, and `vouchedAt` is then the action's time.

### 6. The factory's replies are its own

- **Ids.** GitHub numbers review comments apart from issue comments, so the own ids get their own forms: `review-comment-<id>` and `review-<id>`. The checks of `own_comment` and of `event.comment_id` accept the three forms. The column is text, so no store step is needed.
- **Confirming.** GitHub's answer to a reply holds the reply's `id` and its `pull_request_review_id`. The step confirms both ids for the one announcement, in one transaction. That sets aside any event either caused.
- **Reviews name their cause.** The poller records a review event with `comment` set to `review-<id>`. A review event that the poller recorded before the step confirmed the review's id is then set aside by the same rule as a comment's.
- **The poller skips own reviews.** `readReviews` asks `isOwnComment` for `review-<id>` before the rights, and records no event for one it knows.
- **Seen with the real GitHub (task 1.2, 19 December 2026).** A reply posted with `POST /pulls/{n}/comments/{id}/replies` makes a new review by the replying account, in the state `COMMENTED`, and the answer names it in `pull_request_review_id`. The reply has `in_reply_to_id` set to the comment it answers. `test/github-contract.ts`, "a reply in a review comment's thread", passes against GitHub and the stand-in.
- **Alternative: a marker in the reply text.** Dropped with the signed marker (requirements section 5): anyone with write access could post it.

### 7. The step `reply`

`replies.json` is read with `readAgentFile` (no link, no pipe, only in `.wozka/out/`), parsed as JSON, and checked: an object with `replies`, an array of `{ "to": <positive integer>, "text": <string> }`, and `answer`, a string or absent. Any other key or type refuses the step. The texts are data. No part of them becomes an argument, an address or a path.

1. Find the ticket's open pull request, from the branch and base of the factory's records, as `postComment` does. None: fail.
2. Read the vouched record. The allowed ids are the review comments of that pull request that are vouched and not the factory's own. An id that is not allowed refuses the whole step before anything is posted.
3. Clean every text with `Outgoing.comment`, scan it for secrets, and refuse `approved`, all before posting anything. One refusal posts nothing.
4. Count the step once: a notice of kind `replies` with the fingerprint of the file's content, claimed in the transaction that counts one comment against the limits. A repeated step has the same file, because the file is removed only on success, so it finds the notice and does not count again. A refusal by the circuit breaker posts nothing and pauses the ticket, as for any comment.
5. Post each reply through `postText` with announcements that do not count again. That is the mode the notice of a pause uses today, given a name of its own. `firstPosted` looks for a repeated reply in `GET /pulls/{n}/comments` by fingerprint, author, time and `in_reply_to_id`, and confirms both ids when it finds one.
6. Post the answer, when there is one, as one comment on the pull request, the same way.
7. Remove the file. Print the posted ids, and the review comments in `started` that got no reply.

- **Alternative: one Markdown file per reply.** It needs a naming rule that ties files to ids, and a list of files to check. JSON holds both in one file of data.
- **Alternative: each reply counted.** The maintainer chose once per step: a review with ten comments would otherwise pause the ticket at the default limits. The run limits still bound how often the step runs.

### 8. `ready_for_review` and the unsure window for reviews

- **The event.** The poller's `threadEventOf` maps the issue event `ready_for_review` of a pull request thread to a new kind, `ready`, with `via` `ready` and the key `ready-<event id>`. `convert_to_draft` maps to nothing. Seen with the real GitHub (task 1.2): marking a draft ready and converting it back gives the issue events `ready_for_review` and `convert_to_draft`, in the pull request's list and in the repo's list, which names the pull request (`test/github-contract.ts`, "a draft marked ready and converted back").
- **The window.** `reviewDecision` gets the thread's open announcements. A review by the developer's account that is not known as the factory's own, submitted from 1 minute before to 5 minutes after one, is ignored and said on standard error. This is the rule `mayBeOwn` applies to comments, by the review's `submitted_at`.

### 9. A failed fix run

`tellWorkFailed` gets a second case. For a run of `review-fix` that failed or reached its time limit, while the ticket is in `review`, it posts `REVIEW_FIX_FAILED_COMMENT` on the ticket's recorded open pull request, once per run, under the existing notice kind `work-failed` with the run's fingerprint. `failedWorkRuns` also returns such runs, so a notice that could not be posted is tried again at each pass. The text is fixed and holds nothing of the run's reason: "The changes asked for in the review did not finish. A review or a comment from someone who can start work starts them again."

A run of another workflow that fails while the ticket is in `review` keeps today's rule: no comment, only the line in `wozka watch`.

### 10. The close stage

`closeTicket(options, ticket, events)` in `src/close/close.ts`, in this order, each part safe to repeat:

1. **Read what is needed first.** The worktree record (repo, branch, base, folder, whether the factory created the branch), the ticket's pull request threads, and the folders of its worktree and triage copy. The later parts remove what these records describe.
2. **Close an open pull request** when an issue close is among the events and the recorded pull request is open on GitHub (`GET /pulls/{n}`): post the closing comment through `postText`, announced as not counted, so that neither a pause nor the limits refuse it (the maintainer's answer to task 1.1). Then `PATCH /pulls/{n}` with `state: closed`. One that is closed already is fine.
3. **Delete the branch on GitHub** when the factory created it: `DELETE /git/refs/heads/<branch>`. A `422` or `404` means it was gone, and is said. Another refusal means it stays, and is said with GitHub's reason. Neither stops the end. No answer throws, and the next pass repeats the close. The branch name comes from the factory's record, never from GitHub or a file. A branch that is the base branch, or that the factory did not create, is never sent.
4. **Remove on the machine:** `endTicket` (work sandbox, then worktree and local branch) and `endTriage`. Then Archon's project folders (decision 11).
5. **End**, in one transaction: the stage moves to `ended` from whichever of the four stages it is in, and every new event of the ticket is done.

- **Whether the factory created the branch.** A store step adds `worktree.own_branch`, an integer that is 1 for every row recorded before it, since every worktree so far was made from the base branch. `ensureWorktree` records 0 when `wanted.branch` names an existing branch (pieces 18 and 19). The close deletes only a branch with 1.
- **Order.** GitHub comes before the machine. Deleting the remote branch needs the worktree record, which the removal forgets. A kill after the remote deletion finds the branch gone the next time, and says so.
- **A shell or another step on the ticket.** `endTicket` waits for its lock as today. When it cannot get it, the close throws, is said once, and is tried at the next pass.
- **Kept:** the state store's rows, the ticket's folder with its record, and Archon's database rows (proposal).

### 11. Archon's project folders

Archon makes a project folder at the first run in a folder, and keeps a row for it in its database. Found with the pinned Archon (task 1.3, `e2e/engine.test.ts`, "Archon's project folders"):

- **A ticket's worktree** is a project of kind `repo`: `workspaces/_local/<folder name>/`, here `_local/12`, with a link `source` to the worktree, and `logs/`, `artifacts/`, `state/`, `worktrees/` and `workflow-source/`.
- **A triage copy**, run with `--folder` as the engine runs it, is a project of kind `folder`: `workspaces/_folder/<folder name>/`, without any link. Every copy's folder is named `code`, so Archon numbers the next ones `code-2`, `code-3` (`candidateName` in `project-registration-identity.ts`). A name tells nothing.
- `archon project list --json` gives each project's `kind`, `key` (`_local/12`, `_folder/code`) and `default_cwd`, its folder.

So the factory does not read links or names. `Engine.forget(folders)` (`src/engine/projects.ts`) asks `archon project list --json` for the projects whose `default_cwd` is the ticket's worktree or triage copy, takes only keys of one plain part below `_local/` or `_folder/`, checks that `workspaces/` and that folder are real folders, and removes each project folder with `deleteFolder`, which removes a link as a link and follows none. Nothing outside `workspaces/_local/` and `workspaces/_folder/` is touched. Archon keeps its rows: a later run in the same folder, as after a start over, makes the folder again. The stand-in Archon (`test/stand-in-archon.sh`) makes the same folders and answers `project list`.

- **Alternative: compute the folder's name from the worktree's.** Shorter, but it breaks silently when Archon names projects differently, and could then remove another ticket's folder. For triage copies it cannot work: they all have the same name.
- **Alternative: the link inside.** The first plan. A triage copy's project has none.

### 12. GitHub's calls

| Call | For | Right |
|---|---|---|
| `GET /repos/{repo}/pulls/{n}/comments` | The record's review comments; a repeated `reply` | Pull requests: read |
| `POST /repos/{repo}/pulls/{n}/comments/{id}/replies` | A reply | Pull requests: write |
| `PATCH /repos/{repo}/pulls/{n}` with `state: closed` | Closing the pull request | Pull requests: write |
| `DELETE /repos/{repo}/git/refs/heads/{branch}` | Deleting the ticket's branch | Contents: write |

Seen with the real GitHub (task 1.2): `PATCH /pulls/{n}` with `state: closed` on a closed pull request answers 200 with `state: closed`; deleting a branch answers 204, and a branch that is not there `422` with the message "Reference does not exist" (`test/github-contract.ts`, "PATCH /pulls and DELETE /git/refs"). The factory takes 404, and 422 with that message, as gone, and any other refusal as a branch that stays, with GitHub's reason. **Not tried:** a protected branch. The test repo belongs to a free personal account, and GitHub offers neither rulesets nor branch protection on its private repos (it answered 403). Whatever GitHub answers for one, the branch is said to stay, unless the answer is 404 or that message.

`call` learns `PATCH` and `DELETE`. The branch name comes from the worktree record, which git's `check-ref-format` checked when the worktree was made. It is percent-encoded part by part, and a name with `..` or an empty part is refused before the call. The stand-in for GitHub learns these four, makes a review for each reply as decision 6 expects (to be corrected by task 1.2), records `ready_for_review` events, and can delete merged branches by itself.

### 13. A pull request closed without a merge

The maintainer's answer to task 1.1: a closed pull request means the code is not the solution, not that the ticket is resolved. `startOver(options, ticket, events)` in `src/close/close.ts` shares the parts of decision 10, in this order, each safe to repeat:

1. **Read what is needed first**, as for the end.
2. **Tell the issue**: post `PULL_REQUEST_CLOSED_COMMENT` on the ticket's issue through `postText`, announced as not counted, once per close event (notice kind `pull-request-closed` with the event's fingerprint). The text is fixed, with the link to the pull request from the factory's record: "Pull request <link> was closed without a merge, so its branch, worktree and sandbox were removed. Comment here to ask the factory for a change: it triages the ticket again."
3. **Delete the branch on GitHub** and **remove on the machine**, as parts 3 and 4 of decision 10.
4. **Move the ticket to `questions`**, in one transaction with the close event and the ticket's new events recorded before it marked done. A comment recorded after the close stays new and is triaged at the next pass.

- **Why `questions`.** Its comments start triage already (piece 10), and the comment of step 2 asks for one. The status on the developer's Projects only moves forward, so it stays where it is.
- **Triage starts fresh.** The next run for work makes a new worktree from the base branch, with the same branch name, which was deleted on GitHub. Building on the closed pull request's commits (GitHub keeps them as `refs/pull/<n>/head`) is left to a new change, as the maintainer chose.
- **Only in `build` and `review`.** A pull request of a ticket in `spec` or `spec-approval` is the spec pull request of piece 17, which decides its close. Such an event stays new.

## Risks / Trade-offs

- [GitHub stops making a review per reply, or names it differently] → The contract test shows it. The own-review recognition then stays as a guard that costs nothing.
- [A genuine review of the developer's, within 5 minutes after the factory's replies, is ignored] → It is said on standard error. A comment starts the fix run. This is the accepted risk of the unsure window for comments.
- [A pull request closed without a merge loses commits others pushed to its branch] → GitHub's pull request page restores a deleted branch, and the commits stay in the closed pull request. `docs/review.md` says so.
- [A fix run replies to comments meant for other people] → Only reviews that count and comments of people who can start work start fix runs. The agent may answer that a comment needs a person.
- [Counting a step once lets one fix run post many replies] → The replies answer review comments that people wrote, and only allowed ids are accepted. The run limits bound the steps.
- [Ending a ticket while the developer looks at its worktree in an editor] → The worktree is removed. Unpushed work is lost, as requirements section 3 step 6 says. The developer gets no warning.
- [An older release opens a store with the event kind `ready`] → It refuses to read that event, as for any kind it does not know, and names it. Updates go forward only.

## Migration Plan

- One store step (`worktree.own_branch`). An older release refuses the store after it, as for every step.
- Tickets in `review` when the release is installed: their reviews and comments recorded since the pull request opened are new. The first pass starts one fix run for all of them. `docs/review.md` tells the developer to look at such tickets before updating.
- Records taken by an older release have no reviews. The next review or comment takes a new one.
- Rollback: the previous release's binary with a copy of the store made before the update, as for any update (docs/state.md).

## Open Questions

- The exact texts of the closing comment and of the fix run's notice. They will be tuned with the maintainer; the specs fix only what they say.

## Decisions during implementation

- **Task 1.1, the maintainer's answers (19 December 2026).** Eight rows of the proposal's table confirmed. Two changed: a pull request closed without a merge starts the ticket over instead of ending it (decision 13, with the branch on GitHub deleted too and triage starting fresh; building on the closed work is a new change), and the closing comment of an issue closed on a paused ticket is posted anyway, without counting (decision 10). The notice of decision 13 follows the same rule, as the same kind of comment of the close stage.
- **Task 1.3, Archon's folders (19 December 2026).** Decision 11 planned to find a project by the link inside it. The real Archon gives a triage copy's project no link, and names every copy `code`. Decision 11 now asks Archon's own list of projects instead, and the engine got the method `forget` for it, so the close stage needs no knowledge of Archon.
- **Task 1.2, GitHub looked at (19 December 2026).** Three contract tests ran against the maintainer's test repo and pass: replies make reviews (decision 6), the names of the draft events (decision 8), closing a closed pull request and deleting a branch that is gone (decision 12). A protected branch could not be tried there (decision 12). `deleteBranch` was written so that only GitHub's "Reference does not exist" or a 404 counts as gone, so an unknown answer for a protected branch leaves it said as staying.
- **Task 5.1, what a colleague's review vouches for.** Decision 5 takes a record at a review that counts. A colleague with write access who cannot start work would otherwise vouch, by reviewing, for every comment of others before the review. The record keeps `vouchedAt`, the time of the latest action of someone who can start work, apart from its action: a colleague's review vouches for its own text and comments only, and comments of others after `vouchedAt` stay held back. A review that does not count, and its comments, are held back whenever they were written. Why: section 10's rule that only someone who can start work vouches for text of others; reviews are the narrower right.
- **Task 6.1, which comments are `unanswered`.** Decision 7 says the step prints the review comments in `started` that got no reply. The store does not keep which events a run covered, and the step must not read `review.json` back (decision 4). The step names instead the review comments of the pull request in the record whose thread still waits for an answer: its latest comment is someone else's, and the step posted nothing there. That includes those of the run, and an older thread left open.
- **Task 6.1, a repeat posts nothing twice.** Decision 7 relies on `firstPosted` for replies posted without their ids recorded. A reply whose ids were recorded before the kill is found differently: a repeated step (its `replies` notice exists) reads the pull request's review comments and comments once, and does not post a reply or answer that is known as the factory's in the same thread with the same text. The same file in a later run would also find the earlier one's replies; posting those again would say nothing new.
- **Task 8.2, Archon's folders before the machine.** Decision 10 removes Archon's project folders after the sandboxes and the worktree. The close removes them first: the folders they belong to come from the worktree and triage records, which the removal forgets, so a kill after the removal would otherwise leave Archon's folders behind for good. Nothing runs in them during the close.
- **Task 8.2, a refused comment of the close.** A closing comment or a start-over notice that GitHub refuses, as on a locked issue, is said in `wozka watch` and the close goes on, so that a permanent refusal cannot hold the ticket forever. No answer still throws, and the next pass repeats the close. A comment that closes a pull request is said once per pull request (notice kind `closing-pull-request`), so a kill between the comment and the `PATCH` posts no second one.
- **Task 8.2, the texts.** The closing comment is "This pull request is closed because its issue was closed. The factory stopped its work on the ticket." The rules for outgoing text write the link of the start-over notice as a Markdown link, as every link.
- **Task 7.3, where its tests are.** The scenarios of "A failed fix run is told once" need the dispatcher, so they are in `test/dispatch.test.ts` ("a failed fix run", "a fix run's notice that GitHub refused"), beside those of task 9.1, and not in `test/review-loop.test.ts`, which holds the fix agent's input.
- **Task 9.1, a review read with the merge.** The poller reads reviews only of pull requests it has as open, so a review submitted just before a merge that the same pass reads is not recorded at all. The scenario "A review and a merge in one pass" is tested with both events recorded, as a poller that read the review first records them.
- **Task 9.1, an ended ticket with a run that waits.** Until now only tickets in `triage` or `questions` could end, and the dispatcher would continue a run of a ticket that ended at work. It now starts nothing for an ended ticket.
- **Task 9.1, runs cover reviews.** `admitRun` marked only covered comment events done. A fix run covers reviews too, so they are done, or set aside when the factory's own, the same way.
- **Task 10.1, a triage copy's Archon folder.** The suite with the real Archon found that a merge left `workspaces/_folder/code`: triage removes its copy when it routes the ticket, long before the end, and did not tell Archon. Triage now forgets the copy's project first, when it routes and when an issue is closed in `questions`, and the engine forgets the project of a copy that a triage replaced for a newer base commit. Without this the requirement "no Archon folder of the ticket is left" would not hold.
- **Task 10.1, the factory of the end-to-end suites.** `e2e/bugfix.test.ts` and `e2e/review.test.ts` share the factory in `e2e/bugfix-factory.ts`, moved there unchanged.
- **Task 10.1, a merge commit's message.** When the agent of a fix run writes `commit.md` and a merge waits, the merge commit takes the agent's message, as the step `commit` does for the review step of bugfix. The test checks two parents and that message, not git's default one.
- **Task 10.2, the smoke test's comment id.** Since this change the state store refuses a comment id that is not of GitHub's form (`comment-<n>`, `review-comment-<n>`, `review-<n>`), also when a comment is confirmed. The release's smoke test confirmed a comment with a random hex key, so an install failed its "state store" check. The smoke test now uses an id of that form; the check stays.
- **After the code review of 19 December 2026.** Eight findings, each fixed with a test:
  - Closes without a merge and drafts marked ready count only for the ticket's latest pull request. Those of an earlier one are done once the ticket is in `build` or `review`, and never start a ticket over or move it. A trigger again in `review` is done, starting nothing.
  - `review.json` holds only the reviews and review comments of the latest pull request, and the command says that only review comments marked `person` or `bot` get a reply; one marked `unsure` is answered in `answer`. The step `reply` keeps its rule.
  - The step `reply` counts once per run and content of its file, not once per content: a later round's answer with the same text is posted.
  - A continued fix run is told again what started it: its event and the reviews and comments done after the previous fix run's event, since the store does not link covered events to their run.
  - Triage's removal of Archon's folder of its copy says a failure and goes on, so the sandbox and copy still go, and a triage on a newer base commit does not fail for it.
  - A review comment that GitHub gives without a review id is left out of the record instead of making the record unreadable.
  - A close comment is given up only for 403, 404, 410 and 422; a token GitHub does not take (401) or cannot be read throws, and the notice is not claimed, so the next try posts it.
  - A pull request closed without a merge: the branch is deleted first, and the comment says what became of it ("Its branch stays on GitHub." when GitHub kept it or the factory did not make it). When GitHub kept the factory's branch, the next run's worktree refuses with "has a branch already … Delete or rename it", which `wozka watch` says: the factory does not pick another branch name. The maintainer chose this over a new branch name with a suffix (19 December 2026): it needs a rule that protects `wozka/*` branches, and the message says what to do.
