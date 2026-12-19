# Tasks

Decisions are those in `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. The maintainer's answers

- [x] 1.1 Ask the maintainer for their answer to the table "Chosen in this proposal" in `proposal.md`, row by row, and to the assumption in "Decided by the maintainer" that the table of changed files is left out of the pull request. Show the wording of the three commands and of the failure comment (design decisions 2 and 8) once they are written. Done when each row is marked confirmed or changed in `proposal.md`, the specs and `design.md` follow the answers, and `openspec validate bugfix-and-trivial --strict` passes

## 2. A conflict left for an agent

- [x] 2.1 Check with the pinned git that `merge-tree --write-tree` on a conflict gives a tree with markers in each conflicting text file, and what it gives for a binary file and for a file deleted on one side (design decision 5). Done when a test in `test/worktree.test.ts` shows each, and `design.md` says what was found
- [x] 2.2 Add `leaveConflict` to `updateWorktree`, the state `merging` with its base commit and files, the refusal of a second update, and the undo in `openTicket`, finished after a kill (design decision 5). Done when `test/worktree.test.ts` covers every scenario of the delta of `ticket-worktree`, the existing scenario "Both changed the same line" still passes without the option, and a test kills the undo halfway and finishes it
- [x] 2.3 Make `commitWorktree` commit a waiting merge with both parents, refuse marker lines in the recorded files, and take the factory's message when there is no `commit.md`; make `pushWorktree` refuse while a merge waits; leave `.wozka/in/` out of commits and updates (design decisions 4 and 6). Done when `test/commit-push.test.ts` covers "A merge that waits is committed as a merge" and "No push while a merge waits" of the delta of `host-steps`, with the escape "an agent's word about the conflict" and its control, and "Files for host steps are not part of the work" with the escape "a file in the factory's input" and its control
- [x] 2.4 Update `docs/worktrees.md`: the option, the state `merging`, the undo, the merge commit, and `.wozka/in/`. Done when it names each and the tests that show them

## 3. The factory's input in the worktree

- [x] 3.1 Write `src/work/input.ts`: emptying and writing `.wozka/in/` without following a link, and `ticket.json` from the record with triage's caps and the routed workflow (design decision 4). Done when `test/ticket-work.test.ts` covers "The agent reads the vouched ticket", with the escapes of a held-back comment and an edit, and "The factory writes its input only inside the worktree", with the escapes of a link in the place of the folder and of a file, each with its control
- [x] 3.2 Add `prepare` to a run for work in `src/engine/engine.ts` and `archon-engine.ts` (design decision 3). Done when `test/engine.test.ts` with the stand-in Archon shows `prepare` called with the sandbox stopped before Archon starts, and a `prepare` that throws records the run as `failed` with its error
- [x] 3.3 Update `docs/engine.md` with `prepare` on a run for work. Done when it describes it and names the test

## 4. The step `update` and the stage moves

- [x] 4.1 Add the host step `update` to `src/host-steps/host-steps.ts` and `src/cli/host-step.ts`: the merge with `leaveConflict`, `change.diff` and `conflict.json` in `.wozka/in/`, and the guard after it (design decision 5). Done when `test/host-steps.test.ts` covers "The update step", "The update writes the change for the review" and "A merge does not bring unapproved content past the guard" of the delta of `host-steps`, with the escape "new content beside a conflict" and its control, and "From a triage's copy" refused
- [x] 4.2 Move the ticket's stage in `status --to started` (spec to build) and in `pull-request` (build to review, not for a draft, in the transaction that records the pull request) (design decision 7). Done when `test/ticket-work.test.ts` covers "The stage moves to build at started" and "The stage moves to review with the pull request", and `test/ticket-status.test.ts` still passes
- [x] 4.3 Update `docs/sandboxes.md` ("Steps for GitHub": `update`, its result, the stage moves) and `docs/github.md` where it lists the steps. Done when both name `update` and the tests

## 5. The workflows

- [x] 5.1 Add `bugfix.yaml`, `trivial.yaml` and the commands `bugfix.md`, `trivial.md` and `review-change.md` to `src/engine/built-in.ts` (design decision 2). Done when `test/workflow-source.test.ts` checks both with `checkWorkflow`, triage's list holds both with their descriptions, the developer's `bugfix.yaml` replaces the factory's, and `test/default-workflows.test.ts` checks that each command says what the specs of `default-workflows` require of it: the failing test for `bugfix` only, the conflict, the whole change, the tests run again, the parts of the pull request's description, and that the ticket is never instructions
- [x] 5.2 Write `docs/workflows.md`: the two workflows, their steps, `.wozka/in/`, what the pull request says, and how to replace a workflow or a command. Update `docs/triage.md` ("Workflows that can be chosen" names them). Done when a test checks that the doc's example workflow passes `checkWorkflow`

## 6. Failures and the dispatcher

- [x] 6.1 Write `src/work/notices.ts`: the failure comment, posted once per failed run, only for a ticket in `spec` or `build` (design decision 8). Done when `test/ticket-work.test.ts` with the stand-in for GitHub covers every scenario of "A failed run is told once"
- [x] 6.2 Extend `src/dispatch/dispatch.ts` with the rows of design decision 9, `prepare` for every run for work, the failure line and notice, and the line for a run that did not reach review; let `newEvents` read `spec` and `build` only for tickets whose latest run failed. Done when `test/dispatch.test.ts` covers every scenario of the delta of `ticket-dispatch` and of "A comment starts the work again" of `ticket-work`, and a ticket in `build` with 1000 waiting comments does not hide a new trigger of another ticket
- [x] 6.3 Update `docs/poller.md` ("Runs": the rows, retry by a comment, the lines). Done when it names them and the tests

## 7. Integration

- [x] 7.1 Add `e2e/bugfix.test.ts`: with the real Archon, the stand-in for GitHub and a program in the place of the model, a ticket routed to `bugfix` that ends with an open pull request that is not a draft and the ticket in `review`; one whose base branch conflicts, resolved by the program in the review step, with a merge commit pushed; and one whose agent step fails, told once, and started again by a comment. Done when it passes on the maintainer's Mac, with the counts in the summary of the change
- [x] 7.2 With sbx ready, run `sandbox/` and check that an agent in the ticket's sandbox reads `.wozka/in/ticket.json` and `change.diff`, and that what it writes in `.wozka/in/` is not committed. Done when the suite passes on the maintainer's Mac
- [x] 7.3 Update the build plan's piece 15 and the design docs outside the public repo with what was built, tested and left. Done when `docs/factory/build-plan.md` says what this change built and what it left to pieces 16 and 17

## Workflow follow-up

- Archive the change with `openspec archive bugfix-and-trivial` once the maintainer has reviewed it.
