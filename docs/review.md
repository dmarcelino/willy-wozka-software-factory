# The review loop and the end of a ticket

Once a ticket's pull request is open and ready for review, the ticket is in `review`. From there the factory answers reviews, and ends the ticket when its work is done or given up. The rows that start each part are in [poller.md](poller.md#runs); the code is in `src/review/`, `src/close/close.ts` and `src/dispatch/dispatch.ts`. A story's spec pull request and spec branch have their own rows here ([stories.md](stories.md)). The tests are in `test/dispatch-review-and-stories.test.ts` ("the review loop and the close"), `test/dispatch-stories.test.ts` ("a story"), `test/dispatch-events.test.ts` ("a pull request ticket"), `test/review-loop.test.ts`, `test/ticket-close.test.ts`, `test/ticket-close-story.test.ts`, `test/pull-request-tickets.test.ts` and, with the real Archon, `e2e/engine.test.ts` ("Archon's project folders").

## The review loop

A review that counts, a review comment, or a comment on the issue or the pull request from someone who can start work, starts a run of `review-fix` in the ticket's worktree ([workflows.md](workflows.md#the-fix-run)). Its agent merges the latest base branch, answers each comment, by changing the code or by saying why not, runs the tests, and the steps push and reply. The ticket stays in `review`: you merge, or ask again.

- **One run for several.** All that waited starts one run, for the newest; the agent reads all of them in `.wozka/in/review.json`, from the [vouched record](poller.md#the-vouched-thread). A review or a comment written during a fix run waits for the next one.
- **Who counts.** A review counts when its author can start work, as for an approval. A review of someone else starts nothing, and its text is not shown to the agent, only that something is held back (`test/review-loop.test.ts`, "escape: a review comment of someone with read access is not in it"). Approvals start nothing.
- **Replies.** Each answer to a review comment goes into that comment's thread, and one answer on the pull request says what was done. A `reply` step counts once for the [circuit breaker](poller.md#the-circuit-breaker), however many replies it posts ([github.md](github.md#replies-to-review-comments)).
- **Several pull requests.** A ticket of a superproject has one per changed repo. One run answers what waits on all of them, and each reply goes to its own ([superprojects.md](superprojects.md#reviews-and-comments-in-the-submodules-repos)).
- **No cap on rounds.** You decide when it is good enough. The run limits of the circuit breaker stop a loop: more runs in an hour than the limit pause the ticket (`test/dispatch-review-and-stories.test.ts`, "no cap on rounds").
- **A draft.** A pull request opened as a draft keeps the ticket in `build`. Marking it ready moves the ticket to `review`, with no run. Converting it back to a draft changes nothing: the ticket stays in `review`.
- **A failed fix run** is said in `wozka watch`, and the pull request gets one comment that a review or a comment starts it again. Nothing is tried again by itself.
- **Comments during the work.** A comment written while the ticket was in `spec` or `build` waits, and the first fix run answers it once the pull request is open.

## The end of a ticket

For a ticket with several pull requests, each merge and close is settled on its own until none is open: [superprojects.md](superprojects.md#when-a-pull-request-is-merged-or-closed). What follows is about a ticket with one repo.

A merge of the ticket's code pull request, or a close of its issue, ends the ticket, in any stage from `spec` to `review`. A merge of a story's spec pull request ends nothing: in `spec-approval` the spec still waits for an approval, and later it is done and changes nothing. It comes before anything else: a fix run that is running is cancelled, with no failure notice, and a run that waited is not continued. `wozka watch` says what happened and what was removed.

| What happened | On GitHub | Here |
|---|---|---|
| The pull request was merged | The branch is deleted | The sandbox, the worktree with its local branch, and Archon's folders of the ticket are removed |
| The issue was closed, with the pull request open | The pull request gets a comment that the factory stopped its work on the ticket, and is closed without a merge. Then the branch is deleted | The same |
| The issue was closed, before any pull request | The branch, if one was pushed, is deleted | The same |
| The issue was closed while a story's spec waits | The spec pull request gets the comment that the factory stopped its work, and is closed without a merge. Then the spec branch is deleted. That the ticket's own branch, never pushed, is gone is not said | The same |
| Any end, with a spec pull request still open, as when `close-spec` failed during the build | The spec pull request gets one comment, "This spec pull request is closed because the ticket ended.", and is closed without a merge, before the branches are deleted | The same |

- **Only the factory's own branches are deleted.** The worktree record says whether the factory created the branch; one it did not, such as a branch you named, stays on GitHub, and `wozka watch` says so (`test/ticket-close.test.ts`, "escape: a branch the factory did not create is not deleted"). Nor is the base branch ever deleted.
- **The spec branch** of a story is deleted after the ticket's branch, by the name in the spec record, with the same rules: only when the factory's first push made it. A spec branch GitHub had before that push stays (`test/ticket-close-story.test.ts`, "escape: a spec branch the factory did not push stays on GitHub").
- **A branch GitHub keeps.** When GitHub refuses the deletion, as for a protected branch, the ticket ends anyway, the branch stays, and `wozka watch` says GitHub's reason. A branch GitHub deleted already, as when the repo deletes merged branches by itself, is said to be gone.
- **The closing comments** are posted also when the ticket is paused, and do not count (`test/circuit-breaker.test.ts`, "the comments of the close stage"). Each is posted once, also when the end is repeated after a kill (`test/ticket-close-story.test.ts`, "killed after the comment on the spec pull request and before its close").
- **It can be repeated.** Each part is done again only when it is not done yet, so the next pass after a kill or a refusal finishes it. The ticket ends only after all of it: a branch that GitHub did not answer for leaves the ticket where it is, and the next pass tries again (`test/ticket-close.test.ts`, "the end can be repeated").
- **Unpushed work is lost.** The worktree is removed with what was not pushed, also when you have it open in an editor.

## A pull request closed without a merge

Closing the ticket's code pull request without a merge, with its issue still open, means the change is not the solution, not that the ticket is done. Closing a story's spec pull request without a merge while it waits for an approval rejects the spec, and is treated the same way. The ticket starts over:

1. The issue gets one comment: the pull request, with its link, was closed without a merge, its branch, worktree and sandbox were removed (or, when GitHub kept the branch or the factory did not make it, that the branch stays), and a comment asks the factory for a change. A ticket in Jira gets it on its issue there, and when its project has several repos, the repo is chosen again by the next triage (`test/jira-close.test.ts`, "a pull request closed without a merge").
2. The branch, and a story's spec branch, are deleted on GitHub, if the factory made them, and the sandbox, the worktree and Archon's folders are removed, as at the end. The comment of a rejected spec links the spec pull request, and says what became of the spec branch. The spec record is kept, marked closed: the next spec push replaces it.
3. The ticket is in `questions`. Your next comment is triaged again, with the whole conversation, and the work starts from the latest base branch, on a branch of the same name.

The comment is posted also when the ticket is paused, and does not count (`test/ticket-close.test.ts`, "a pull request closed without a merge starts the ticket over", and for a story `test/ticket-close-story.test.ts`, "the spec rejected" and "built on a story whose code is rejected").

The factory's own close of a spec pull request, by `close-spec` after the code pull request opened, starts nothing: read in `build` or `review`, it is done, and so is a late approval of that spec pull request.

When GitHub kept the factory's branch, as for a protected branch, the next run cannot make its worktree: `wozka watch` says the branch exists already, and the ticket waits until you delete or rename the branch on GitHub. The factory does not pick another branch name.

### Restoring a deleted branch

The commits stay in the closed pull request. To have the branch back, open the closed pull request on GitHub and choose "Restore branch". Do that before the factory starts the ticket over with a branch of the same name, or rename the restored one. The factory does not build on a branch it deleted: a new change starts from the base branch.

## A pull request ticket

A pull request that you handed to the factory, such as one from Dependabot, is a ticket of its own ([pull-requests.md](pull-requests.md)). After its check or its fix it is in `review`, and the review loop applies, with these differences:

- **Only those who can start work steer it.** A review or a comment from you, or from someone on the project's list, starts `review-fix` on the pull request's branch, or from [the fix that waits beside it](pull-requests.md#a-fix-beside-the-branch). A review of a colleague with write access who is not on the list starts nothing, and is done: it is meant for the pull request's author, not the factory (`test/review-loop.test.ts`, "escape: a colleague's review of a handed-over pull request", with its control on the factory's own pull request in the same test).
- **The base branch is merged only when the work needs it.** The fix run's `update` merges the latest base branch only when the factory's own trial merge finds a conflict. A branch that is only behind keeps its history (`test/review-loop.test.ts`, "a pull request behind its base").
- **A fork gets a comment, not a run.** The factory cannot push to a fork. A review or a comment on a fork's pull request in `review` gets one comment that says so, and starts nothing (`test/pull-request-tickets.test.ts`, "a fork's pull request asked for a change").
- **A failed run** is told on the pull request itself, which is the ticket's issue (`test/pull-request-tickets.test.ts`, "a run of review-fix that failed is told on the pull request itself, once").

**The end.** A merge of the pull request, or a close without a merge, ends a pull request ticket in any stage from `triage` to `review`, also while the factory waits for its CI. There is no start over: the pull request was its only thread. Nothing is posted or closed on GitHub, and the branch is its author's, and stays. Only the factory's own [fix branch](pull-requests.md#a-fix-beside-the-branch) is deleted, while it is at the commit the factory pushed last. The sandbox, the worktree with its local branch, and Archon's folders are removed, as at any end (`test/ticket-close-story.test.ts`, "a pull request ticket ends without a start over": "closed after a verdict", the escape "the pull request's branch stays on GitHub after its merge" with its control, "merged during a pr-fix run", "closed while CI waits", "killed during the end", and five tests of the fix branch, with the escape "commits of others on the fix branch").

## A developer's spec

A spec you wrote yourself ([stories.md](stories.md#a-spec-you-wrote-yourself)) ends without a start over. There is no issue to start over on.

| What happened | On GitHub | Here |
|---|---|---|
| The spec pull request was merged or closed, before the code pull request exists | Nothing is posted or closed | An active run is cancelled; the sandbox, the worktree with its local branch, and Archon's folders are removed, and the ticket ends |
| The code pull request was merged | The factory's branch, `wozka/57-export-orders`, is deleted | The same |
| The code pull request was closed without a merge | The factory's branch is deleted. Nothing is posted | The same. `wozka watch` says that the spec stays in the closed pull requests |
| The spec pull request was closed by `close-spec`, or got a comment, once the code pull request exists | Nothing | Nothing: the events are done |

- **Your spec branch is never deleted.** It is yours: the factory never pushes to it, and it stays at the end (`test/ticket-close-story.test.ts`, "a developer's spec ends without a start over": "escape: the developer's spec branch" is in "code pull request merged", with the factory's branch deleted as its control).
- **The end can be repeated**, as any end ("killed during the end, after the worktree was removed").
- The other tests: "the spec pull request closed during the build", "code pull request closed without a merge", "the spec pull request's events after the code".

## A spec branch with commits of others

The factory deletes a story's spec branch at the end or at a start over only while the branch's head on GitHub is a commit that the factory pushed, or one of a person's that it took ([stories.md](stories.md)). When someone pushed commits there that the factory did not take, the branch stays, and `wozka watch` says that it holds commits the factory did not take (`test/ticket-close-story.test.ts`, "a spec branch with commits of others is kept": the escape with its control, "the same at a start over", and "a taken commit").

## What is kept

- In the state store: the ticket, its runs, events, comments and notices, and the ended ticket's stage, `ended`. Nothing of the store is deleted.
- In the ticket's folder: the vouched record.
- In Archon's database: the rows of the ticket's runs. `archon workflow cleanup` removes those of old runs ([engine.md](engine.md#what-archon-keeps)).

(`test/ticket-close.test.ts`, "kept: the runs and events in the state store, and the vouched record in the ticket's folder".)

## Tickets in review when you update

A release with the review loop treats the reviews and comments recorded since a pull request opened as new. For each ticket that is in `review` when you install it, the first pass starts one fix run for all of them. Before you update, look at those tickets: merge or close what is done, so that the factory does not answer reviews that were settled by hand. Records taken by an older release have no reviews; the next review or comment takes a new one.

Every worktree recorded before this release counts as having a branch the factory made: until then the factory made each branch from the base branch.
