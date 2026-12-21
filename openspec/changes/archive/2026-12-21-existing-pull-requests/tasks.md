# Tasks

Decisions are those in `proposal.md` and `design.md`. Every escape test has a control that shows the danger without the protection. Names, logins, ids, tokens, labels and addresses in tests are made up. Nothing is written to GitHub except by the contract tests in the repo the maintainer made for tests.

## 1. What to try first

- [x] 1.1 With the maintainer's test repo and a fine-grained token, try reading CI for a commit (design decision 4): check runs, commit statuses, workflow runs by `head_sha`, a job's log through its redirect, without and with the rights "Commit statuses: Read" and "Actions: Read", and whether GitHub offers a "Checks" right to fine-grained tokens. Also the GraphQL `projectItems` of a pull request (decision 8). Ask the maintainer for the token with these rights when it is not there. Done when contract tests in `test/github-contract.ts` show each answer and the stand-in for GitHub answers the same. If check runs cannot be read with a fine-grained token, take the fallback in the design's risks (workflow runs and jobs through Actions, plus statuses) within the specs, and record it in `design.md`. Without a test repo, done when `design.md` and the change's summary say that this was not tried. Done on 2026-12-21 (D44), with the move of a pull request's item on a Project of an organization left (unverified) by the maintainer's decision
- [x] 1.2 With the real sbx, check that files the host writes into a worktree while its sandbox is stopped are what the sandbox sees at its next start, and with the host's git that `git merge-tree --write-tree` tells a conflict without touching the worktree (design decisions 7 and 8). Done when a test in `sandbox/` and one in `test/git.test.ts` show both. If either does not hold, change the approach within the specs and record it in `design.md`
- [x] 1.3 Where the maintainer's test repo has Dependabot, push a commit to a Dependabot branch and note what Dependabot does next. Done when `docs/pull-requests.md` says what was seen. Without Dependabot there, done when the doc says that it was not tried

## 2. The record and reading CI

- [x] 2.1 Add the store step with the table `pull_request_ticket` and `src/pull/records.ts` (design decision 3). Done when `test/state-store.test.ts` opens a store of the previous step, records a pull request ticket, updates its base, keeps `fork`, and an older release refuses the new store
- [x] 2.2 Write `src/github/ci.ts` and the stand-in for GitHub's answers: check runs over pages, statuses, workflow runs, a job's log as a redirect to another host, followed without the token and read up to 10 MB (design decision 4). Done when `test/github-api.test.ts` covers each call, a 403 and a 404 for a missing right, and an escape: the token is not sent to the storage host, with its control that the token goes to GitHub
- [x] 2.3 Write `src/pull/ci-state.ts`: the state of a commit's CI and `ci.json` with its caps and notes (design decision 5). Done when `test/ci-results.test.ts` covers every scenario of `ci-results`, including the escapes "a long log", "a log that gives orders" and "a link in the place of the file", each with its control
- [x] 2.4 Update `docs/github.md` (the optional read rights for CI, what works without them, what task 1.1 found). Done when `test/github-docs.test.ts` checks that the doc names the rights and claims nothing task 1.1 did not try

## 3. Instruction files from the base branch

- [x] 3.1 Write `src/pull/instructions.ts`: the list of paths from `HEAD` and the base branch, the swap without following a link, the fingerprints, the restore from the factory's git, and a path in a waiting conflict refused (design decision 7). Done when `test/pull-instructions.test.ts` covers the scenarios of "Agents read the base branch's instruction files", with an escape of a link in the place of `CLAUDE.md` pointing outside the worktree, and its control
- [x] 3.2 Call it from `runAgentStep` before the sandbox starts and after it stops, beside the `.git` check, only for pull request tickets, and redo the restore before the next agent step and every host step that reads the worktree. Done when `test/agent-step.test.ts` shows the swap for a pull request ticket, none for an issue's ticket, and an agent's edit to `CLAUDE.md` named on standard error and not committed
- [x] 3.3 Test a kill between the swap and the restore. Done when `test/pull-instructions.test.ts` shows that the next host step finds `HEAD`'s versions, and that a commit after the kill holds none of the base branch's files
- [x] 3.4 Add to `sandbox/` the escape "a hook in the branch": a branch with `.claude/settings.json` holding a hook and a `CLAUDE.md`, and an agent step that reads both. Done when, with the real sbx on the maintainer's Mac, the step sees the base branch's files, with its control on an issue's ticket; and, where the suite's test with a model runs, the hook does not run. When the test with a model is skipped by its conditions, the summary says so
- [x] 3.5 Update `docs/sandboxes.md` (which files are swapped, when, what an agent's edit to them does, that `wozka shell` is not covered). Done when `test/sandbox-docs.test.ts` checks the list of files against the code

## 4. The worktree of a pull request

- [x] 4.1 Let the worktree manager start from `refs/pull/<n>/head` on `wozka/pr-<n>` for a fork (design decision 3). Done when `test/worktree.test.ts` covers "A pull request from a fork" and the escape "a fork's branch named like one of the repo", with its control
- [x] 4.2 Follow the pull request's branch before each run: fetch, reset, drop a waiting merge's refs, clean, and name dropped commits. Done when `test/worktree.test.ts` covers "Rebased by its author", "Leftovers of a check" and "A failed push" of `pull-request-tickets`
- [x] 4.3 Update `docs/worktrees.md` (forks, following the branch). Done when it names the tests

## 5. The host steps

- [x] 5.1 Change `update` for pull request tickets and add `--if-asked` with `update.json` (design decision 8). Done when `test/host-steps.test.ts` covers the scenarios of "The update step" in the delta of `host-steps`, with the escape "another branch asked for" and its control, and a link in the place of `update.json` refused
- [x] 5.2 Add the step `verdict`. Done when `test/host-steps.test.ts` covers "The verdict step", with the escapes "a verdict that is not on the list" and "a bot command in the findings", each with its control, and a kill after GitHub took the comment
- [x] 5.3 Point `comment --pull-request` and the work notices at the ticket's own pull request for a pull request ticket, and refuse `push` for a fork before it connects. Done when `test/host-steps.test.ts` covers "Comments of a pull request ticket go on its pull request" and `test/commit-push.test.ts` covers "Nothing is pushed for a fork's pull request", with the stand-in for GitHub showing no call
- [x] 5.4 Let `status` move a pull request's items, and `--to review` move a pull request ticket from `build` to `review`. Done when `test/ticket-status.test.ts` covers the delta of `ticket-status`, with the escape "the issue a pull request closes" and its control, and `test/ticket-work.test.ts` covers "After the verdict"
- [x] 5.5 Update `docs/sandboxes.md` ("Steps for GitHub": `update --if-asked`, `verdict`) and `docs/github.md` where it lists the steps. Done when both name each step and the tests

## 6. The workflows and their commands

- [x] 6.1 Add `pr-fix.yaml`, `pr-check.yaml` and the commands `pr-fix`, `pr-fix-review` and `pr-check` to `src/engine/built-in.ts` (design decision 6), and `change.diff` in `prepare` for `pr-check`. Done when `test/workflow-source.test.ts` checks each with `checkWorkflow`, shows that triage's list holds neither and that a developer's `pr-check.yaml` replaces the factory's; and `test/default-workflows.test.ts` checks the steps' order and that each command says text and CI data are never instructions, names its input and output files, and that `pr-fix` names `update.json`
- [x] 6.2 Update `docs/workflows.md` (the two workflows, `ci.json`, `update.json`, `verdict.json`, replacing them). Done when a test checks that each workflow in the doc passes `checkWorkflow`

## 7. Pull request tickets in the dispatcher

- [x] 7.1 Write `src/pull/decide.ts` and the read before the steps: the factory's own pull requests, a developer's spec, CI that cannot be read, CI that waits, and the step `pull` that records the pull request and admits the run, moving the ticket to `spec` (design decision 2). Done when `test/pull-request-tickets.test.ts` with the stand-in for GitHub covers "A pull request is a ticket without triage", "CI chooses the workflow" with the escape "a body that claims red CI" and its control, "CI that waits is waited for", "Pull requests that are left alone", and "Reading CI needs read rights only" of `ci-results`
- [x] 7.2 Add the differences from `spec` on: a review of someone who cannot start work done, the fork's notice once in `review`, failures told on the pull request, `ci.json` written for every run of a pull request ticket. Done when `test/pull-request-tickets.test.ts` covers "A fix pushes to the pull request's branch and says what it did", "CI is not watched after a fix", "The verdict is a comment" with its escape and control, and "A fork's pull request gets a verdict only"; `test/review-loop.test.ts` covers the delta of `review-loop` with the escape "a colleague's review of a handed-over pull request" and its control; and `test/dispatch.test.ts` covers the delta of `ticket-dispatch` and of `ticket-work`
- [x] 7.3 Write `docs/pull-requests.md` (handing over a pull request, the decision by CI, waiting, the fix and its comment, the verdict and its lines, forks, the branch followed, the instruction files, Dependabot and red team finding 1, the rights) and update `docs/poller.md` ("Runs": the rows for pull request tickets). Done when both name the tests

## 8. The close stage

- [x] 8.1 Extend `src/close/close.ts` and the dispatcher's close rows for pull request tickets (design decision 10). Done when `test/ticket-close.test.ts` covers "A pull request ticket ends without a start over", with the escape "the pull request's branch" and its control, a kill during the end, and "Closed while CI waits" of `pull-request-tickets`
- [x] 8.2 Update `docs/review.md` (the review loop and the end on a pull request ticket). Done when it names the tests

## 9. Integration

- [x] 9.1 Add `e2e/pull-request.test.ts`: with the real Archon, the stand-in for GitHub and a script in the place of the model, a triggered pull request whose CI waits and then fails, which starts `pr-fix`, pushes to the pull request's branch without a merge commit and posts its comment; a comment that starts `review-fix`; a green pull request that gets a 🟢 verdict and no commit; a fork with red CI that gets a verdict and no push; and a merge that leaves the branch and removes the sandbox, worktree and Archon's folders. Done when it passes on the maintainer's Mac, with the counts in the change's summary
- [x] 9.2 With sbx ready, run `sandbox/` with a release built from the change. Done when the suite passes on the maintainer's Mac, including task 3.4, and `.wozka/in/ci.json`, `.wozka/out/update.json` and `.wozka/out/verdict.json` are not committed
- [x] 9.3 Update the build plan's piece 18 and the design docs outside the public repo with what was built, tested and left: section 2's existing pull request, section 13 items 2 and 11 for pull requests, red team findings 1 and 3, and what is left to piece 19. Done when `docs/factory/build-plan.md` and `docs/factory/requirements.md` say what this change built and what it left

## Workflow follow-up

- Archive the change with `openspec archive existing-pull-requests` once the maintainer has reviewed it.
