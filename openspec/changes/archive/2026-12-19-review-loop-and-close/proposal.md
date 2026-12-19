# Proposal

## Why

A `bugfix` or `trivial` run now ends with a pull request and the ticket in `review`, and there the factory stops listening. Reviews, comments, merges and closes of a routed ticket are recorded and then left new. Nothing removes the ticket's sandbox, worktree, branches or Archon's files at the end. Requirements section 3 continues a ticket's life with step 4: a submitted review starts a fix run, and the factory changes the code, pushes and replies to each comment. Step 6 follows: on merge or close the factory ends the ticket and removes its sandbox, worktree and branches.

This is piece 16 of `docs/factory/build-plan.md`: "Review loop and close stage". With pieces 14 and 15 it completes the first path from a ticket to a merged pull request. That is the first point at which the factory can be used on a real repo.

## What Changes

- **A fix run in `review`.** When a ticket is in `review`, a submitted review that counts, or a comment on its pull request or issue from someone who can start work, starts a run of a new workflow of the factory's, `review-fix`. Several waiting reviews and comments start one run. The run merges the latest base branch first, so a base branch that moved since the pull request was opened is brought in with each fix run, and an agent resolves a conflict as in piece 15. The agent then answers what was asked: it changes the code, runs the relevant tests, and writes a reply to each review comment. It may decline a comment, saying why in its reply. The factory commits, pushes and posts the replies.
- **The agent reads the review as vouched.** The vouched record of a ticket also holds the reviews of its pull requests and their review comments. A review that counts vouches for its own text and comments only. Reviews and review comments of people who cannot review or start work are held back, as comments are. The fix run gets them in `.wozka/in/review.json`, beside `ticket.json`.
- **A new host step, `reply`,** posts the agent's replies from `.wozka/out/replies.json`. Each one goes in the thread of a review comment of the ticket's open pull request that is in the vouched record, and one more comment on the pull request answers the reviews' texts and the plain comments. Every text goes through the rules for outgoing text and the secret scan, and is announced and recognised like any comment of the factory's. All the replies of one step count as one comment for the circuit breaker.
- **The factory's replies start nothing.** GitHub records a reply in a review comment's thread as a new review by the developer's account. The poller knows those reviews as the factory's own, by the id GitHub returns with each reply. Before the id is recorded, a review from the developer's account inside the unsure window around an open announcement is ignored, as comments are. Spike 2 saw one empty run per review round from exactly these replies.
- **A failed fix run is told once.** The pull request gets one comment that the changes for the review did not finish, and that a review or a comment from someone who can start work starts them again. Nothing is tried again by itself. The loop has no cap of its own on rounds: it stops at the merge or close, and the circuit breaker bounds it.
- **A draft marked ready** moves the ticket from `build` to `review`. The poller records GitHub's `ready_for_review` event of a ticket's pull request.
- **The close stage.** A merge of the ticket's pull request, or a close of the ticket's issue, ends the ticket. An active run of the ticket is cancelled first. When the issue was closed while the pull request is open, the factory closes the pull request, with one comment that says why, posted even when the ticket is paused. Then it deletes the ticket's branch on GitHub, but only a branch the factory created, and removes the sandboxes, the worktree with its local branch, and Archon's project folders of the ticket. The ticket is `ended`, and its new events are done. Each part can be repeated after a kill. A close is looked at before anything else of the ticket: a run that waits to be continued, a fix run, a failure notice.
- **A pull request closed without a merge starts the ticket over.** The code was not the solution, but the ticket is still wanted, so the ticket does not end. An active run is cancelled first. The factory posts one comment on the ticket's issue with a link to the closed pull request, saying that it was closed without a merge and that a comment asks the factory for a change. It deletes the branch it created on GitHub, and removes the sandboxes, the worktree with its local branch, and Archon's project folders, as at the end. The ticket moves to `questions`, so the next comment from someone who can start work is triaged again, and triage starts fresh from the base branch. Building on the closed pull request's work is left to a later change.

Decided by the maintainer on 19 December 2026, before this proposal was written:

| Question | Answer |
|---|---|
| What starts a fix run (section 13, item 7) | A submitted review that counts, or a comment on the pull request or the issue from someone who can start work. Several waiting ones start one run |
| May the factory decline a comment (section 13, item 7) | Yes. The agent answers every comment: what it changed, or why it did not |
| When the loop stops, and a failed fix run (section 13, items 2 and 7) | At the merge or close. No cap on rounds besides the circuit breaker. A failed fix run gets one comment, and the next review or comment from someone who can start work starts it again |
| The base branch moving after the pull request is open (section 13, item 3) | Only within fix runs: each one merges the latest base branch first, and an agent resolves a conflict. Nothing happens between fix runs |
| How replies are posted | In the thread of each review comment. The reviews they create are known as the factory's own. All replies of one step count as one comment for the circuit breaker |
| The issue is closed while the code pull request is open | The ticket ends. The factory closes the pull request with one comment, deletes its branch on GitHub, and removes the sandbox, the worktree and Archon's files |

Chosen in this proposal, and answered by the maintainer on 19 December 2026 with task 1.1:

| Question | Choice | Why | Maintainer |
|---|---|---|---|
| The steps of `review-fix` | `update`, the agent step `fix` (command `review-fix`), `commit`, `push`, `reply` | One agent step after the merge resolves a conflict, answers the review and runs the tests on the merged files (section 7). A second agent step would lose its conversation when the sandbox stops after the first | Confirmed |
| Which workflow a fix run uses | `review-fix` for every routed workflow, replaceable like any other. Not tagged `ticket`, so triage never chooses it | The loop is the same for `bugfix`, `trivial` and later `story` | Confirmed |
| A pull request closed without a merge | The ticket does not end. The factory comments on the issue with a link to the pull request and says that a comment asks for a change; it deletes the branch it created on GitHub and removes the sandboxes, the worktree and Archon's folders; the ticket moves to `questions`, and the next comment is triaged again, starting fresh | The maintainer: a closed pull request means the code is not the solution, not that the ticket is resolved. GitHub keeps the closed pull request's commits | Changed: was "ends the ticket and deletes its branch, like a merge" |
| Which branches are deleted on GitHub | Only the branch the factory created for the ticket, never a branch it started from (pieces 18 and 19) and never the base branch. A branch that is gone already, or that GitHub refuses to delete, is said in `wozka watch` and does not stop the end | A branch of someone else's pull request or spec is theirs | Confirmed |
| What stays after the end | The state store's rows and the ticket's folder with its vouched record | Section 13, item 5 (what is kept for observability) is open. Removing them would decide it | Confirmed |
| Archon's database rows of the ticket's runs | Kept. Only Archon's project folders of the ticket's worktree and triage copy are removed | No command of Archon's removes a project (docs/engine.md). Its rows are small, and `archon workflow cleanup` removes old runs | Confirmed |
| Approvals on a ticket in `review` | Done, starting nothing | A code pull request is approved by a person on GitHub, and merged by a person. Approvals are for the spec pull request (piece 17) | Confirmed |
| Comments written while a ticket is in `spec` or `build` and its run did not fail | Stay new. They start the first fix run once the ticket is in `review` | They were not in the work run's input, so the fix run answers them | Confirmed |
| The closing comment when the ticket is paused | Posted anyway, without counting, like the notice of a pause; so is the notice of a pull request closed without a merge | Ending a ticket is no loop. The maintainer chose the comment over a silent close | Changed: was "closed without the comment" |
| The pull request's description after a fix run | Left as it was | The replies and the commits say what changed. Rewriting the description is for later | Confirmed |

Not decided here, and not built:

| What | Where it is open |
|---|---|
| Stopping the factory from a ticket or pull request alone | Requirements, section 13, item 1 |
| What is kept per ticket for observability, and for how long | Section 13, item 5 |
| Every pull request listing who asked for what | Section 10, "Can review". Not built by piece 15 either |
| A ticket that is reopened after it ended | A ticket is triggered once (piece 10). Nothing changes |
| After a pull request closed without a merge, triage choosing to build on its work instead of starting fresh | A new change, chosen by the maintainer on 19 December 2026. Here triage always starts fresh |

Out of scope:

| What | Piece |
|---|---|
| The spec pull request: its approval, closing it without a merge, and deleting the spec branch. This piece deletes the branches the factory records for a ticket; piece 17 records the spec branch with them | 17 |
| Pull requests as tickets, and a developer's spec | 18, 19 |
| Jira's closes and transitions | 20 |
| Replies posted by a GitHub App | 24 |

### Requirements and findings covered

| Source | What this change implements | Tests | Not covered |
|---|---|---|---|
| Build plan, piece 16 | The review loop and the close stage | All of the below | A real model; the real GitHub |
| Requirements, section 3, step 4 | A review starts a fix run that changes the code, pushes and replies to each comment | `test/review-loop.test.ts`; `e2e/review.test.ts` with the real Archon and a script in the place of the model | |
| Section 3, step 6 | A merge or an issue close ends the ticket and removes its sandbox, worktree and branches; a pull request closed without a merge removes them and starts the ticket over | `test/ticket-close.test.ts`; `e2e/review.test.ts` | The spec branch (17); building on a closed pull request's work (a new change) |
| Section 5, "Who posts the factory's comments", the four safeguards | Replies are announced, recognised by id and fingerprint, and the reviews they create start nothing | Escapes in `test/own-comments.test.ts` | |
| Section 7, brought up to date, tests run again | Each fix run merges the latest base branch before its agent | `test/review-loop.test.ts` | |
| Section 10, "Can review" | A review from someone with write access starts a fix run and reaches the agent | `test/vouched-thread.test.ts` | |
| Section 10, "vouches for the thread" | Reviews and review comments of others are held back from the agent | Escape in `test/vouched-thread.test.ts`, with its control | |
| Section 10, "Host commands never trust the worktree" | `replies.json` is data: a reply only to a review comment of the record, and nothing behind a link | Escapes in `test/host-steps.test.ts`, each with its control | |
| Section 10, outgoing text | Replies and the closing comment go through the outgoing rules and the secret scan | `test/host-steps.test.ts` | |
| Red team finding 2 (the worktree is the agent's) | Archon's project folders are removed without following a link | Escape in `test/ticket-close.test.ts`, with its control | |
| Red team findings 3 to 5 (who is authorized) | Who can start a fix run, and whose text reaches the agent | `test/dispatch.test.ts`, `test/vouched-thread.test.ts` | |
| Section 13, items 2, 3 and 7 | As decided above | As above | Item 2 for `story` (17) |

## Capabilities

### New Capabilities

- `review-loop`: a ticket in `review`: what starts a fix run, the workflow `review-fix`, what its agent reads and writes, the replies, a failed fix run, and a draft marked ready.
- `ticket-close`: the end of a ticket on a merge or a close of its issue, and the start over on a close of its pull request without a merge: cancelling its run, closing its pull request, deleting its branch on GitHub, and removing its sandboxes, worktree and Archon's project folders.

### Modified Capabilities

- `ticket-dispatch`: which events start runs, now also in `review`, and closes before anything else of a ticket; a pull request closed without a merge starts the ticket over.
- `github-events`: the `ready_for_review` event; reviews name themselves as their cause; the factory's replies and the reviews they create start nothing; the unsure window covers reviews.
- `vouched-thread`: the record holds reviews and review comments, and is taken again at a review that counts.
- `host-steps`: the step `reply`.
- `circuit-breaker`: the replies of one step count as one comment; the comments of the close stage are posted even when the ticket is paused, and do not count.

## Impact

- **Code.** New: `src/review/` (the fix run's input, its failure notice), `src/close/` (the close stage). Changed: `src/dispatch/dispatch.ts` (the table for `review`, closes first, cancelling an active run), `src/poller/read.ts`, `rules.ts`, `items.ts` and `thread.ts` (reviews in the record, own reviews, `ready_for_review`), `src/state/events.ts` (the kind `ready`, review ids as causes), `src/state/comments.ts` (review comment ids, counting a step once), `src/github/api.ts` (four calls), `src/host-steps/host-steps.ts` and `src/cli/host-step.ts` (`reply`), `src/engine/built-in.ts` (the workflow `review-fix` and its command), `src/work/notices.ts` (the failure notice in `review`).
- **State store.** One new step: whether the factory created a worktree's branch, true for every worktree recorded so far. Also a new event kind, `ready`, which an older release refuses to read, and the ids of review comments and reviews in `own_comment` and `event.comment_id`.
- **Machine configuration.** None.
- **GitHub.** New calls: the review comments of a pull request, a reply to a review comment, closing a pull request, and deleting a branch. All need only the rights the token carries already: pull requests and contents, write. The stand-in for GitHub learns them.
- **Archon.** None beyond the runs the engine starts. `review-fix` passes the existing checks. The factory deletes Archon's project folders of a ticket that ended.
- **Dependencies.** None.
- **Docs.** New `docs/review.md` (the loop and the close). Changed: `docs/poller.md` (the table for `review`, closes, own reviews), `docs/workflows.md` (`review-fix`, replacing it), `docs/github.md` (the new calls, `reply`), `docs/sandboxes.md` (the step `reply`), `docs/engine.md` (Archon's folders are removed at the end), `docs/state.md` (the event kind). The decisions also go into the design docs, which are kept outside the public repo.
