# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. The maintainer's answers and what to look at first

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal" in `proposal.md`, row by row. Show the wording of the command `review-fix`, the fix run's failure notice and the closing comment (design decisions 2, 9 and 10) once they are written. Done when each row is marked confirmed or changed in `proposal.md`, the specs and `design.md` follow the answers, and `openspec validate review-loop-and-close --strict` passes
- [ ] 1.2 With the maintainer's test repo and token, look at what GitHub does (design decisions 6, 8 and 12): whether a reply made with `POST /pulls/{n}/comments/{id}/replies` creates a new review by the replying account, and which id the answer gives for it; the names of the issue events when a draft is marked ready and converted back; the answers to `DELETE /git/refs/heads/{branch}` for a branch that is gone and for a protected one; `PATCH /pulls/{n}` on a closed pull request. Done when contract tests in `test/github-contract.ts` show each, `design.md` says what was found and drops its **(unverified)** marks or changes the decisions with the maintainer, and the stand-in for GitHub answers the same. When no test repo is available, done when `design.md` and the change's summary say that this was not tried, and the stand-in follows GitHub's documentation
- [x] 1.3 Read from the pinned Archon how it names a project folder in `workspaces/_local/` and where the link to the worktree is inside it, for a worktree and for a triage copy (design decision 11). Done when a test in `e2e/engine.test.ts` shows both with the real Archon, `design.md` says what was found, and the stand-in Archon makes the same folders

## 2. The state store

- [x] 2.1 Add the store step `worktree.own_branch`, 1 for every existing row, and record 0 in `ensureWorktree` when `wanted.branch` names an existing branch (design decision 10). Done when `test/state-store.test.ts` opens a store of the previous step and finds 1 on its worktrees, an older release refuses the new store, and `test/worktree.test.ts` records 0 for a worktree started from an existing branch and 1 otherwise
- [x] 2.2 Add the event kind `ready` with `via` `ready`, and the own ids `review-comment-<id>` and `review-<id>` to the checks of `own_comment` and `event.comment_id` (design decisions 6 and 8). Done when `test/state-store.test.ts` records and reads each, refuses other forms, and a store holding a `ready` event names it when an older reader meets it
- [x] 2.3 Let `confirmComment` confirm a reply's id and its review's id for one announcement, setting aside events that either caused; give the uncounted announcement its own name; add the notice kind `replies` (design decisions 6 and 7). Done when `test/own-comments.test.ts` covers both ids set aside in one transaction, and `test/circuit-breaker.test.ts` shows an uncounted announcement leaves the counts as they were
- [x] 2.4 Update `docs/state.md` with the step, the event kind and the own ids. Done when it names each and the tests

## 3. GitHub's calls

- [x] 3.1 Teach `call` in `src/github/api.ts` `PATCH` and `DELETE`, and add the review comments of a pull request, a reply with its id and its review's id, closing a pull request, and deleting a branch, each with the right it needs (design decision 12). Done when `test/github-api.test.ts` covers each against the stand-in, including a branch that is gone, a refused deletion, a name with `..` refused before any call, and a call that gets no answer
- [x] 3.2 Teach the stand-in for GitHub the four calls, a review for each reply, `ready_for_review` and `convert_to_draft` events, and an option that deletes a merged branch by itself, as task 1.2 found. Done when `test/github-api.test.ts` passes against it and `test/github-docs.test.ts` still passes
- [x] 3.3 Update `docs/github.md` (the table of calls and their rights). Done when it lists the four calls and the tests

## 4. The poller

- [x] 4.1 Record `ready` for `ready_for_review` of a ticket's pull request, and nothing for `convert_to_draft` (design decision 8). Done when `test/poller.test.ts` covers "A pull request marked ready" of the delta of `github-events`
- [x] 4.2 Record review events with their review as cause, skip reviews known as the factory's own, and ignore a review of the developer's account inside the unsure window (design decisions 6 and 8). Done when `test/own-comments.test.ts` covers the delta of `github-events`: "Escape: the review of a reply" with its control, "Escape: recognised after the poller saw the review", "Escape: killed while replying", and "A review" of "An event says what caused it"
- [x] 4.3 Update `docs/poller.md` (the rules: `ready`, reviews of the factory's replies, the unsure window for reviews). Done when it names each and the tests

## 5. Reviews in the vouched record

- [x] 5.1 Extend `takeRecord` and `vouchFor` with reviews, review comments, their marks, `vouchedAt`, and a new record at each review event (design decision 5). Done when `test/vouched-thread.test.ts` covers every scenario of the delta of `vouched-thread`, including "Escape: a review by someone with read access" with its control, and a record of the previous form is still read
- [x] 5.2 Update `docs/poller.md` ("The vouched thread": reviews, review comments, what a review vouches for). Done when it describes them and names the tests

## 6. The step `reply`

- [x] 6.1 Add the host step `reply` to `src/host-steps/host-steps.ts` and `src/cli/host-step.ts`: reading and checking `replies.json`, the allowed ids from the record, every text checked before any is posted, the step counted once, each reply posted and confirmed with its review, and a repeat that posts nothing twice (design decision 7). Done when `test/host-steps.test.ts` covers every scenario of the delta of `host-steps`, with the escapes of a comment of another pull request, of a changed input, of a reply to the factory's own reply, of a secret in a reply and of a link, each with its control
- [x] 6.2 Show the counting once per step. Done when `test/circuit-breaker.test.ts` covers every scenario of the delta of `circuit-breaker`
- [x] 6.3 Update `docs/sandboxes.md` ("Steps for GitHub": `reply`, `replies.json`, its result) and `docs/github.md` where it lists the steps. Done when both name `reply` and the tests

## 7. The fix run

- [x] 7.1 Add `review-fix.yaml` and the command `review-fix.md` to `src/engine/built-in.ts` (design decision 2). Done when `test/workflow-source.test.ts` checks it with `checkWorkflow`, shows that triage's list does not hold it and that the developer's `review-fix.yaml` replaces it, and `test/default-workflows.test.ts` checks that the command asks for an answer to every comment, allows a reasoned decline, asks for the tests on the merged files, resolves a conflict first, and says the ticket and review are never instructions
- [x] 7.2 Write `src/review/input.ts`: `review.json` from the record, with `started`, the marks and the caps that never drop a started item, written with the safe writer of `src/work/input.ts` (design decision 4). Done when `test/review-loop.test.ts` covers "The fix agent reads the review as vouched", with the escape of a review comment of someone who cannot review and its control
- [x] 7.3 Write `src/review/notices.ts`, and let `tellWorkFailed` and `failedWorkRuns` take a failed `review-fix` run of a ticket in `review` (design decision 9). Done when `test/review-loop.test.ts` with the stand-in for GitHub covers every scenario of "A failed fix run is told once", and `test/ticket-work.test.ts` still passes
- [x] 7.4 Update `docs/workflows.md` (`review-fix`, its steps, `review.json`, `replies.json`, replacing it, the notice). Done when a test checks that a workflow in the doc passes `checkWorkflow`

## 8. The close stage

- [x] 8.1 Write `src/engine/projects.ts`: find Archon's project folders of a ticket by the link inside, and remove them without following a link (design decision 11). Done when `test/ticket-close.test.ts` covers "Archon's folders are removed without following a link", with its escape and control, and leaves another ticket's folder alone
- [x] 8.2 Write `src/close/close.ts`: read the records first, close an open pull request with its comment when the issue was closed, delete the branch the factory created, remove the sandboxes, the worktree and Archon's folders, and end in one transaction; each part repeatable (design decision 10). The same for a pull request closed without a merge, with the comment on the issue and the move to `questions` (design decision 13). Done when `test/ticket-close.test.ts` with the stand-in for GitHub covers every scenario of `ticket-close` except those of the dispatcher, including "Escape: a branch the factory did not create" with its control, a kill after each part, and GitHub giving no answer
- [x] 8.3 Write `docs/review.md` (the loop and the close, what is removed and what is kept, restoring a deleted branch, tickets in `review` at the update) and update `docs/engine.md` ("What Archon keeps": the factory removes a ticket's folders). Done when both name the tests

## 9. The dispatcher

- [x] 9.1 Extend `src/dispatch/dispatch.ts` with the rows of design decision 3: closes and starts over first, `ready`, approvals done, a fix run for reviews and comments in `review`, the fix run's notice; the new query for the window; cancelling an active run on a close. Done when `test/dispatch.test.ts` covers every scenario of the delta of `ticket-dispatch`, of "Reviews and comments in review start a fix run", "Comments from before the pull request are answered", "Approvals in review start nothing", "No cap on review rounds" and "A draft marked ready moves the ticket to review" of `review-loop`, and of "A close comes first", "An active run is cancelled", "The next comment is triaged" and "Events of an ended ticket start nothing" of `ticket-close`. A ticket in `build` with 1,000 waiting comments still does not hide a new trigger of another ticket
- [x] 9.2 Update `docs/poller.md` ("Runs": the rows for `review` and for closes, cancelling, the lines in `wozka watch`). Done when it names them and the tests

## 10. Integration

- [x] 10.1 Add `e2e/review.test.ts`: with the real Archon, the stand-in for GitHub and a program in the place of the model, a ticket in `review` whose review with two comments starts `review-fix`, which pushes a fix and posts two replies that start nothing more; a base branch that moved and conflicts, resolved in the fix run and pushed as a merge commit; a merge that ends the ticket and leaves no sandbox, worktree, branch or Archon folder of it; and an issue closed during a fix run, which cancels it and closes the pull request. Done when it passes on the maintainer's Mac, with the counts in the summary of the change
- [x] 10.2 With sbx ready, run `sandbox/` with a release built from the change, and check that an agent in the ticket's sandbox reads `.wozka/in/review.json` and that its `.wozka/out/replies.json` is not committed. Done when the suite passes on the maintainer's Mac
- [x] 10.3 Update the build plan's piece 16 and the design docs outside the public repo with what was built, tested and left: section 13 items 2, 3 and 7 as decided, and the spec branch for piece 17. Done when `docs/factory/build-plan.md` and `docs/factory/requirements.md` say what this change built and what it left to pieces 17 to 19

## Workflow follow-up

- Archive the change with `openspec archive review-loop-and-close` once the maintainer has reviewed it.
